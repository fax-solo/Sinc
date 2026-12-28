/**
 * Unified Artist Hub & Discovery Metadata Service.
 *
 * Orchestrates multi-provider aggregation (Deezer, iTunes, MusicBrainz,
 * Audius, Last.fm) and local library integration:
 * - Aggregates verified artist identity and external profile links (including Spotify).
 * - Collects real, verifiable statistics with explicit provider attribution in a
 *   normalized, source-aware metric list. Metrics are never relabeled across
 *   providers (Deezer fans are not monthly listeners).
 * - Categorizes full discography (Albums, Singles & EPs, Compilations).
 * - Surfaces similar artists and artist-associated playlists (remote and local).
 * - Caches aggregated profiles for offline viewing with request deduplication.
 */
import type {
  ArtistDetail,
  ArtistDiscography,
  ArtistStatistics,
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
  ExternalLinks,
} from '@sinc/shared';
import { buildArtistMetrics, normalizeText } from '@sinc/shared';
import { audius, isAudiusId, stripAudiusPrefix } from '../providers/audius';
import { deezer, isDeezerId, stripDeezerPrefix } from '../providers/deezer';
import { itunes, stripItunesPrefix } from '../providers/itunes';
import { musicBrainz } from '../providers/musicbrainz';
import { lastFm } from '../providers/lastfm';
import { areSameArtist, deduplicateArtists } from './artistIdentity';
import { storage } from '../../utils/storage';
import { MAX_PAGES, savePage } from './pageCache';
import { useLibraryStore } from '../library/libraryStore';

export interface ArtistDetailOptions {
  /** Skip both the in-memory and persisted cache. */
  forceRefresh?: boolean;
  /** Cancels the caller's wait; the shared upstream request still completes and caches. */
  signal?: AbortSignal;
  /**
   * The page as soon as the catalog has answered. MusicBrainz, Last.fm and
   * Audius add to it later and can take many seconds.
   */
  onEarly?: (detail: ArtistDetail) => void;
}

interface CacheEntry {
  at: number;
  data: ArtistDetail;
}

const MEMORY_TTL_MS = 5 * 60 * 1000; // 5 minutes
const PERSISTED_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CACHE_PREFIX = 'hub:artist_hub_v3:';

const cache = new Map<string, CacheEntry>();
interface Pending {
  whole: Promise<ArtistDetail>;
  early?: ArtistDetail;
  waiting: Set<(detail: ArtistDetail) => void>;
}

const inFlight = new Map<string, Pending>();

function cacheKeyFor(id: string): string {
  return `${CACHE_PREFIX}${id}`;
}

function readMemory(key: string, allowStale = false): ArtistDetail | null {
  const mem = cache.get(key);
  if (!mem) return null;
  if (allowStale || Date.now() - mem.at < MEMORY_TTL_MS) return mem.data;
  return null;
}

function readPersisted(key: string, allowStale = false): ArtistDetail | null {
  const raw = storage.getString(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CacheEntry;
    if (!parsed?.data) return null;
    if (!allowStale && Date.now() - parsed.at >= PERSISTED_TTL_MS) return null;
    cache.set(key, parsed);
    return parsed.data;
  } catch {
    return null;
  }
}

/** Cached profile without any network access (instant first paint). */
export function peekArtistDetail(id: string): ArtistDetail | null {
  const key = cacheKeyFor(id);
  return readMemory(key, true) ?? readPersisted(key, true);
}

function writeCache(key: string, data: ArtistDetail): void {
  const entry: CacheEntry = { at: Date.now(), data };
  cache.set(key, entry);
  try {
    savePage(CACHE_PREFIX, key.slice(CACHE_PREFIX.length), entry, MAX_PAGES);
  } catch {
    // Persistence is best-effort; the in-memory cache still works.
  }
}

function abortError(): Error {
  const error = new Error('Artist request cancelled');
  error.name = 'AbortError';
  return error;
}

/** Rejects the caller on abort while the shared request keeps running and caching. */
function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

const unreachable = () =>
  new Error('Could not load this artist. Check your connection and try again.');

async function aggregateArtistDetail(
  id: string,
  fallbackName: string | undefined,
  onEarly: (detail: ArtistDetail) => void
): Promise<ArtistDetail> {
  let deezerId: string | null = isDeezerId(id) ? stripDeezerPrefix(id) : null;
  const itunesId: string | null = id.startsWith('itunes:') ? stripItunesPrefix(id) : null;
  const audiusId: string | null = isAudiusId(id) ? stripAudiusPrefix(id) : null;
  let artistName: string = fallbackName ?? '';

  let baseArtist: CanonicalArtist | null = null;
  let itunesTracks: CanonicalTrack[] = [];
  let itunesAlbums: CanonicalAlbum[] = [];

  // 1. Resolve iTunes baseline if the id is an iTunes id.
  if (itunesId) {
    try {
      const itunesResult = await itunes.lookupArtist(itunesId);
      if (itunesResult) {
        baseArtist = itunesResult.artist;
        artistName = itunesResult.artist.name;
        itunesTracks = itunesResult.topTracks;
        itunesAlbums = itunesResult.albums;
      }
    } catch {
      // A failed provider must not break the rest of the hub.
    }
  }

  // 2. If no Deezer ID, try to find one by artist name.
  if (!deezerId && artistName) {
    try {
      const searchMatches = await deezer.searchArtists(artistName, 5);
      const match = searchMatches.find((cand) =>
        areSameArtist(
          { name: cand.name, providerIds: cand.providerIds, genres: cand.genres },
          {
            name: artistName,
            providerIds: baseArtist?.providerIds ?? {},
            genres: baseArtist?.genres,
          }
        )
      );
      if (match) deezerId = stripDeezerPrefix(match.id);
    } catch {
      // continue
    }
  }

  // 3. Fetch Deezer detail if available.
  let deezerDetail: Awaited<ReturnType<typeof deezer.lookupArtistDetailed>> = null;
  if (deezerId) {
    try {
      deezerDetail = await deezer.lookupArtistDetailed(deezerId);
      if (deezerDetail && !artistName) artistName = deezerDetail.artist.name;
    } catch {
      deezerDetail = null;
    }
  }

  // Offline: the saved page stays, without waiting for the slow sources as well.
  if (!deezerDetail && !baseArtist && peekArtistDetail(id)) throw unreachable();

  const effectiveName = artistName || fallbackName || 'Unknown Artist';

  // 4. MusicBrainz identity (MBID, country, genres, links) in parallel with Last.fm.
  const mbPromise = (async () => {
    try {
      const searchMb = await musicBrainz.searchArtist(effectiveName, 3);
      const match = searchMb.find((cand) =>
        areSameArtist(
          { name: cand.name, providerIds: {}, aliases: cand.aliases, genres: cand.genres },
          { name: effectiveName, providerIds: { ...(deezerId ? { deezer: deezerId } : {}) } }
        )
      );
      if (!match) return null;
      return await musicBrainz.lookupArtist(match.id);
    } catch {
      return null;
    }
  })();

  // 5. Last.fm all-time listeners/plays (optional free API key).
  const lastFmPromise = lastFm.getArtistInfo(effectiveName).catch(() => null);

  // 6. Audius followers/track count when the artist has an Audius presence.
  const audiusPromise = (async () => {
    try {
      if (audiusId) {
        const profile = await audius
          .searchArtistProfiles(effectiveName, 5)
          .then((profiles) => profiles.find((p) => p.artist.providerIds.audius === audiusId));
        if (profile) return profile;
      }
      if (!effectiveName) return null;
      const profiles = await audius.searchArtistProfiles(effectiveName, 5);
      return (
        profiles.find((profile) =>
          areSameArtist(
            {
              name: profile.artist.name,
              providerIds: profile.artist.providerIds,
              genres: profile.artist.genres,
            },
            {
              name: effectiveName,
              providerIds: {
                ...(deezerId ? { deezer: deezerId } : {}),
                ...(itunesId ? { itunes: itunesId } : {}),
              },
            }
          )
        ) ?? null
      );
    } catch {
      return null;
    }
  })();

  type Answer<T> = Awaited<T> | null;
  const assemble = (
    mbResult: Answer<typeof mbPromise>,
    lastFmResult: Answer<typeof lastFmPromise>,
    audiusProfile: Answer<typeof audiusPromise>
  ): ArtistDetail => {
    // 7. Build merged CanonicalArtist, preserving every provider id.
    const canonicalArtist: CanonicalArtist = {
      id: deezerDetail ? deezerDetail.artist.id : baseArtist ? baseArtist.id : id,
      name: effectiveName,
      artworkUrl:
        deezerDetail?.artist.artworkUrl ??
        baseArtist?.artworkUrl ??
        audiusProfile?.artist.artworkUrl,
      providerIds: {
        ...(deezerId ? { deezer: deezerId } : {}),
        ...(itunesId ? { itunes: itunesId } : {}),
        ...(mbResult?.id ? { musicbrainz: mbResult.id } : {}),
        ...(audiusProfile?.artist.providerIds ?? {}),
        ...(baseArtist?.providerIds ?? {}),
      },
      genres: Array.from(
        new Set([
          ...(deezerDetail?.artist.genres ?? []),
          ...(baseArtist?.genres ?? []),
          ...(mbResult?.genres ?? []),
          ...(lastFmResult?.tags ?? []),
        ])
      ).slice(0, 5),
    };

    // 8. External links (including the MusicBrainz-verified Spotify profile).
    const externalLinks: ExternalLinks = {
      ...(deezerDetail?.link ? { deezer: deezerDetail.link } : {}),
      ...(mbResult?.externalLinks ?? {}),
      ...(lastFmResult?.url ? { lastfm: lastFmResult.url } : {}),
    };

    // 9. Statistics with explicit source attribution.
    const sourceProviders: string[] = [];
    if (deezerDetail) sourceProviders.push('Deezer');
    if (itunesId || itunesTracks.length > 0) sourceProviders.push('iTunes');
    if (mbResult) sourceProviders.push('MusicBrainz');
    if (audiusProfile) sourceProviders.push('Audius');
    if (lastFmResult) sourceProviders.push('Last.fm');

    const totalAlbumsCount =
      (deezerDetail?.discography.albums.length ?? 0) +
        (deezerDetail?.discography.singles.length ?? 0) +
        (deezerDetail?.discography.eps.length ?? 0) +
        (deezerDetail?.discography.compilations.length ?? 0) ||
      itunesAlbums.length ||
      undefined;

    const fetchedAt = new Date().toISOString();
    const metrics = buildArtistMetrics({
      deezerFans: deezerDetail?.fans,
      deezerArtistId: deezerId ?? undefined,
      lastFmListeners: lastFmResult?.listeners,
      lastFmPlayCount: lastFmResult?.playCount,
      audiusFollowers: audiusProfile?.followers,
      audiusArtistId: audiusProfile?.artist.providerIds.audius,
      fetchedAt,
    });

    const statistics: ArtistStatistics = {
      metrics,
      deezerFans: deezerDetail?.fans,
      lastFmListeners: lastFmResult?.listeners,
      lastFmPlayCount: lastFmResult?.playCount,
      audiusFollowers: audiusProfile?.followers,
      albumCount: totalAlbumsCount,
      trackCount: deezerDetail?.topTracks.length || itunesTracks.length || undefined,
      sourceProviders,
    };

    // 10. Categorized discography.
    let discography: ArtistDiscography;
    if (deezerDetail) {
      discography = deezerDetail.discography;
    } else {
      const albums: CanonicalAlbum[] = [];
      const singles: CanonicalAlbum[] = [];
      const eps: CanonicalAlbum[] = [];
      const compilations: CanonicalAlbum[] = [];

      for (const alb of itunesAlbums) {
        if (alb.type === 'single') singles.push(alb);
        else if (alb.type === 'ep') eps.push(alb);
        else if (alb.type === 'compilation') compilations.push(alb);
        else albums.push(alb);
      }

      discography = { albums, singles, eps, compilations };
    }

    // 11. Top tracks.
    const topTracks =
      deezerDetail?.topTracks && deezerDetail.topTracks.length > 0
        ? deezerDetail.topTracks
        : itunesTracks;

    // 12. Similar artists (deduplicated, never blindly merged by name alone).
    // Last.fm's community similarity fills in when Deezer has no related list;
    // synthetic ids still resolve by name in the artist hub.
    const lastFmRelated: CanonicalArtist[] = (lastFmResult?.similarArtists ?? [])
      .map((name): CanonicalArtist => ({
        id: `lastfm:${encodeURIComponent(name.trim().toLowerCase())}`,
        name: name.trim(),
        providerIds: {},
        genres: [],
      }))
      .filter((artist) => artist.name.length > 0);
    const relatedArtists = deduplicateArtists([
      ...(deezerDetail?.relatedArtists ?? []),
      ...lastFmRelated,
    ]).slice(0, 20);

    // 13. Playlists: Deezer editorial playlists featuring the artist plus the
    // user's own playlists that contain the artist. Neither is claimed to be
    // "official" unless the provider says so.
    const providerPlaylists = deezerDetail?.playlists ?? [];
    const localPlaylists = useLibraryStore
      .getState()
      .playlists.filter((p) =>
        p.tracks.some(
          (t) =>
            t.artists.some((a) => normalizeText(a.name) === normalizeText(effectiveName)) ||
            (baseArtist?.id && t.artists.some((a) => a.id === baseArtist?.id))
        )
      )
      .map((p): CanonicalPlaylist => ({
        id: `local:${p.id}`,
        name: p.name,
        description: p.description ?? 'In your library',
        artworkUrl: p.coverArtworkUrl ?? p.tracks.find((t) => t.artworkUrl)?.artworkUrl,
        owner: { id: 'local', name: 'Your library' },
        isCollaborative: false,
        trackCount: p.tracks.length,
        providerIds: { local: p.id },
        createdAt: '',
        updatedAt: '',
      }));

    return {
      artist: canonicalArtist,
      biography: lastFmResult?.bioSummary || mbResult?.disambiguation,
      country: mbResult?.country,
      lifeSpan: mbResult?.lifeSpan,
      isVerified: Boolean(deezerDetail || mbResult),
      statistics,
      externalLinks,
      topTracks,
      discography,
      relatedArtists,
      playlists: [...localPlaylists, ...providerPlaylists],
    };
  };

  if (deezerDetail || baseArtist) onEarly(assemble(null, null, null));
  const answers = await Promise.all([mbPromise, lastFmPromise, audiusPromise]);
  const detail = assemble(...answers);
  const isEmpty = !deezerDetail && !baseArtist && !answers.some(Boolean);
  if (isEmpty && detail.playlists.length === 0) throw unreachable();
  return detail;
}

export const artistHubService = {
  /** Cached profile for instant first paint; never triggers a network call. */
  peekArtistDetail,

  /**
   * Fetches the complete Artist Hub profile, coalescing concurrent requests for
   * the same artist into one upstream aggregation.
   */
  async getArtistDetail(
    id: string,
    fallbackName?: string,
    options?: ArtistDetailOptions
  ): Promise<ArtistDetail> {
    const key = cacheKeyFor(id);
    if (!options?.forceRefresh) {
      const cached = readMemory(key) ?? readPersisted(key);
      if (cached) return cached;
    }

    const { onEarly, signal } = options ?? {};
    let pending = inFlight.get(key);
    if (!pending) {
      const waiting: Pending['waiting'] = new Set();
      const started: Pending = {
        waiting,
        whole: aggregateArtistDetail(id, fallbackName, (early) => {
          started.early = early;
          waiting.forEach((show) => show(early));
        })
          .then((detail) => {
            writeCache(key, detail);
            return detail;
          })
          .finally(() => {
            if (inFlight.get(key) === started) inFlight.delete(key);
          }),
      };
      inFlight.set(key, started);
      pending = started;
    }
    const { early, waiting, whole } = pending;
    const show = (detail: ArtistDetail) => {
      if (!signal?.aborted) onEarly?.(detail);
    };
    if (early) show(early);
    else waiting.add(show);
    // The shared request is never tied to one caller's signal: an aborted
    // caller stops waiting, while the result still lands in the cache.
    return withAbort(whole, signal);
  },
};

/** Clears in-memory artist cache and in-flight requests (tests). */
export function resetArtistHubState(): void {
  cache.clear();
  inFlight.clear();
}
