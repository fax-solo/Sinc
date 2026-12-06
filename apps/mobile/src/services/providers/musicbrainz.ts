/**
 * MusicBrainz API (WS/2) client.
 *
 * Metadata and identity only: MusicBrainz never supplies playback.
 *
 * Compliance:
 * - never more than one request per second (shared queue);
 * - a meaningful User-Agent;
 * - cached, deduplicated requests;
 * - HTTP 503/429 retried with exponential backoff and jitter.
 *
 * Enrichment is deliberately explicit (`enrichTrack`) rather than part of text
 * search: MusicBrainz is not called on every keystroke.
 */
import type { CanonicalTrack, ExternalLinks } from '@sinc/shared';
import { normalizeText } from '@sinc/shared';
import { getProviderCache, setProviderCache, PROVIDER_CACHE_TTL_MS } from './cache';
import { ProviderError, providerFetchJson } from './http';
import { createRateLimiter } from './rateLimit';

const BASE_URL = 'https://musicbrainz.org/ws/2';
const USER_AGENT = 'Sinc/0.4.2 ( https://github.com/fax-solo/Sinc )';
const MAX_ATTEMPTS = 3;

const limiter = createRateLimiter({ minIntervalMs: 1050 });

export interface MusicBrainzArtist {
  id: string;
  name: string;
  sortName?: string;
  type?: string;
  country?: string;
  area?: { name?: string };
  disambiguation?: string;
  lifeSpan?: { begin?: string; end?: string; ended?: boolean };
  genres?: string[];
  aliases?: string[];
  externalLinks: ExternalLinks;
}

export interface MusicBrainzReleaseGroup {
  id: string;
  title: string;
  primaryType?: string;
  secondaryTypes?: string[];
  firstReleaseDate?: string;
}

export interface MusicBrainzRelease {
  id: string;
  title: string;
  status?: string;
  date?: string;
  country?: string;
  trackCount?: number;
  artistName: string;
  releaseGroupId?: string;
  releaseGroupTitle?: string;
}

export interface MusicBrainzRecording {
  id: string;
  title: string;
  lengthMs?: number;
  disambiguation?: string;
  video: boolean;
  isrcs: string[];
  artistName: string;
  artists: Array<{ id?: string; name: string }>;
  firstReleaseDate?: string;
  releases: MusicBrainzRelease[];
}

interface MbArtistCredit {
  name?: string;
  joinphrase?: string;
  artist?: {
    id?: string;
    name?: string;
    'sort-name'?: string;
    type?: string;
    country?: string;
    area?: { name?: string };
    disambiguation?: string;
    'life-span'?: { begin?: string; end?: string; ended?: boolean };
    tags?: Array<{ name?: string; count?: number }>;
    genres?: Array<{ name?: string }>;
    aliases?: Array<{ name?: string }>;
  };
}

interface MbReleaseRow {
  id?: string;
  title?: string;
  status?: string;
  date?: string;
  country?: string;
  'track-count'?: number;
  'artist-credit'?: MbArtistCredit[];
  'release-group'?: {
    id?: string;
    title?: string;
    'primary-type'?: string;
    'secondary-types'?: string[];
    'first-release-date'?: string;
  };
}

interface MbRecordingRow {
  id?: string;
  title?: string;
  length?: number;
  disambiguation?: string;
  video?: boolean | null;
  isrcs?: string[];
  'artist-credit'?: MbArtistCredit[];
  'first-release-date'?: string;
  releases?: MbReleaseRow[];
}

interface MbArtistRow {
  id?: string;
  name?: string;
  'sort-name'?: string;
  type?: string;
  country?: string;
  area?: { name?: string };
  disambiguation?: string;
  'life-span'?: { begin?: string; end?: string; ended?: boolean };
  tags?: Array<{ name?: string; count?: number }>;
  genres?: Array<{ name?: string }>;
  aliases?: Array<{ name?: string }>;
  relations?: Array<{ type?: string; url?: { resource?: string } }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function creditName(credits: MbArtistCredit[] | undefined): string {
  if (!Array.isArray(credits)) return '';
  return credits
    .map((credit) => `${credit.name ?? credit.artist?.name ?? ''}${credit.joinphrase ?? ''}`)
    .join('')
    .trim();
}

function creditArtists(
  credits: MbArtistCredit[] | undefined
): Array<{ id?: string; name: string }> {
  if (!Array.isArray(credits)) return [];
  return credits
    .map((credit) => ({
      id: credit.artist?.id,
      name: credit.name ?? credit.artist?.name ?? '',
    }))
    .filter((artist) => artist.name.length > 0);
}

function parseExternalLinks(
  relations?: Array<{ type?: string; url?: { resource?: string } }>
): ExternalLinks {
  const links: ExternalLinks = {};
  if (!Array.isArray(relations)) return links;
  for (const rel of relations) {
    const resource = rel.url?.resource;
    if (!resource || typeof resource !== 'string') continue;
    const lowerType = (rel.type ?? '').toLowerCase();
    const lowerUrl = resource.toLowerCase();
    if (lowerType === 'spotify' || lowerUrl.includes('open.spotify.com/artist/')) {
      links.spotify = resource;
    } else if (lowerType === 'deezer' || lowerUrl.includes('deezer.com/artist/')) {
      links.deezer = resource;
    } else if (lowerType === 'wikidata' || lowerUrl.includes('wikidata.org/wiki/')) {
      links.wikidata = resource;
    } else if (lowerType === 'discogs' || lowerUrl.includes('discogs.com/artist/')) {
      links.discogs = resource;
    } else if (lowerType === 'last.fm' || lowerUrl.includes('last.fm/music/')) {
      links.lastfm = resource;
    } else if (lowerType === 'official homepage' && !links.homepage) {
      links.homepage = resource;
    }
  }
  return links;
}

function toArtist(row: MbArtistRow): MusicBrainzArtist {
  const combinedGenres = [
    ...(row.genres ?? []).map((genre) => genre.name),
    ...(row.tags ?? []).map((tag) => tag.name),
  ].filter((name): name is string => Boolean(name));
  const links = parseExternalLinks(row.relations);
  if (row.id) links.musicbrainz = `https://musicbrainz.org/artist/${row.id}`;
  return {
    id: row.id ?? '',
    name: row.name ?? 'Unknown Artist',
    sortName: row['sort-name'],
    type: row.type,
    country: row.country ?? row.area?.name,
    area: row.area,
    disambiguation: row.disambiguation,
    lifeSpan: row['life-span'],
    genres: Array.from(new Set(combinedGenres)),
    aliases: (row.aliases ?? [])
      .map((alias) => alias.name)
      .filter((name): name is string => Boolean(name)),
    externalLinks: links,
  };
}

function toRelease(row: MbReleaseRow): MusicBrainzRelease {
  return {
    id: row.id ?? '',
    title: row.title ?? 'Unknown Release',
    status: row.status,
    date: row.date,
    country: row.country,
    trackCount: row['track-count'],
    artistName: creditName(row['artist-credit']),
    releaseGroupId: row['release-group']?.id,
    releaseGroupTitle: row['release-group']?.title,
  };
}

function toRecording(row: MbRecordingRow): MusicBrainzRecording {
  const releases = (row.releases ?? []).map(toRelease);
  return {
    id: row.id ?? '',
    title: row.title ?? 'Unknown Recording',
    lengthMs: typeof row.length === 'number' ? row.length : undefined,
    disambiguation: row.disambiguation,
    video: row.video === true,
    isrcs: Array.isArray(row.isrcs) ? row.isrcs.filter(Boolean) : [],
    artistName: creditName(row['artist-credit']),
    artists: creditArtists(row['artist-credit']),
    firstReleaseDate: row['first-release-date'] ?? releases.find((release) => release.date)?.date,
    releases,
  };
}

const inFlight = new Map<string, Promise<unknown>>();

async function fetchWithRetry<T>(url: string, attempt = 0): Promise<T> {
  try {
    return await limiter.schedule(() =>
      providerFetchJson<T>(
        url,
        { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } },
        8000
      )
    );
  } catch (error) {
    const err =
      error instanceof ProviderError
        ? error
        : new ProviderError('MusicBrainz request failed', 0, 'network');
    const retryable =
      err.status === 503 || err.status === 429 || err.kind === 'timeout' || err.kind === 'network';
    if (!retryable || attempt + 1 >= MAX_ATTEMPTS) throw err;
    const backoff = Math.min(8000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
    await sleep(backoff);
    return fetchWithRetry<T>(url, attempt + 1);
  }
}

function mbRequest<T>(path: string): Promise<T> {
  const cached = getProviderCache<T>('musicbrainz', path);
  if (cached) return Promise.resolve(cached.data);
  const existing = inFlight.get(path) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fetchWithRetry<T>(`${BASE_URL}${path}`)
    .then((data) => {
      setProviderCache('musicbrainz', path, data, PROVIDER_CACHE_TTL_MS.musicbrainz, 80);
      return data;
    })
    .finally(() => {
      if (inFlight.get(path) === promise) inFlight.delete(path);
    });
  inFlight.set(path, promise);
  return promise;
}

function escapeLucene(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export const musicBrainz = {
  /** Search artists by name. */
  async searchArtists(name: string, limit = 5): Promise<MusicBrainzArtist[]> {
    const trimmed = name.trim();
    if (!trimmed) return [];
    const data = await mbRequest<{ artists?: MbArtistRow[] }>(
      `/artist/?query=artist:${encodeURIComponent(trimmed)}&limit=${limit}&fmt=json`
    );
    return (data.artists ?? []).map(toArtist);
  },

  /** Backwards-compatible singular name used by the Artist Hub. */
  async searchArtist(name: string, limit = 5): Promise<MusicBrainzArtist[]> {
    return this.searchArtists(name, limit);
  },

  /** Lookup artist with external relationships, genres, life-span and aliases. */
  async lookupArtist(mbid: string): Promise<MusicBrainzArtist | null> {
    const trimmed = mbid.trim();
    if (!trimmed) return null;
    const data = await mbRequest<MbArtistRow>(
      `/artist/${encodeURIComponent(trimmed)}?inc=url-rels+tags+genres+aliases&fmt=json`
    );
    return data.id ? toArtist(data) : null;
  },

  /** Search recordings with a raw Lucene query. */
  async searchRecordings(query: string, limit = 10): Promise<MusicBrainzRecording[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const data = await mbRequest<{ recordings?: MbRecordingRow[] }>(
      `/recording/?query=${encodeURIComponent(trimmed)}&limit=${limit}&fmt=json`
    );
    return (data.recordings ?? []).map(toRecording);
  },

  /** Structured title + artist search used by enrichment. */
  async searchRecordingsByTitleAndArtist(
    title: string,
    artist: string,
    limit = 5
  ): Promise<MusicBrainzRecording[]> {
    const clauses: string[] = [];
    if (title.trim()) clauses.push(`recording:"${escapeLucene(title.trim())}"`);
    if (artist.trim()) clauses.push(`artist:"${escapeLucene(artist.trim())}"`);
    if (clauses.length === 0) return [];
    return this.searchRecordings(clauses.join(' AND '), limit);
  },

  /** Lookup a recording by MBID. */
  async lookupRecording(mbid: string): Promise<MusicBrainzRecording | null> {
    const trimmed = mbid.trim();
    if (!trimmed) return null;
    const data = await mbRequest<MbRecordingRow>(
      `/recording/${encodeURIComponent(trimmed)}?inc=isrcs+artist-credits+releases&fmt=json`
    );
    return data.id ? toRecording(data) : null;
  },

  /** Resolve recordings by ISRC. */
  async lookupByIsrc(isrc: string): Promise<MusicBrainzRecording[]> {
    const trimmed = isrc.trim().toUpperCase();
    if (!trimmed) return [];
    const data = await mbRequest<{ recordings?: MbRecordingRow[] }>(
      `/isrc/${encodeURIComponent(trimmed)}?inc=artist-credits+releases&fmt=json`
    );
    return (data.recordings ?? []).map(toRecording);
  },

  /** Search releases. */
  async searchReleases(query: string, limit = 10): Promise<MusicBrainzRelease[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const data = await mbRequest<{ releases?: MbReleaseRow[] }>(
      `/release/?query=${encodeURIComponent(trimmed)}&limit=${limit}&fmt=json`
    );
    return (data.releases ?? []).map(toRelease);
  },

  /** Lookup artist release groups (albums, singles, EPs, compilations). */
  async lookupReleaseGroups(mbid: string): Promise<MusicBrainzReleaseGroup[]> {
    const trimmed = mbid.trim();
    if (!trimmed) return [];
    const data = await mbRequest<{
      'release-groups'?: Array<{
        id?: string;
        title?: string;
        'primary-type'?: string;
        'secondary-types'?: string[];
        'first-release-date'?: string;
      }>;
    }>(`/release-group?artist=${encodeURIComponent(trimmed)}&limit=100&fmt=json`);
    return (data['release-groups'] ?? []).map((group) => ({
      id: group.id ?? '',
      title: group.title ?? 'Unknown Release',
      primaryType: group['primary-type'],
      secondaryTypes: group['secondary-types'],
      firstReleaseDate: group['first-release-date'],
    }));
  },

  /**
   * Resolve the MusicBrainz recording that most likely corresponds to a
   * canonical track. Preference order: explicit MBID, ISRC, then a guarded
   * title+artist search. Duration is supporting evidence only, never proof.
   */
  async resolveRecording(track: CanonicalTrack): Promise<MusicBrainzRecording | null> {
    const knownMbid = track.providerIds.musicbrainz;
    if (knownMbid) {
      const byId = await this.lookupRecording(knownMbid).catch(() => null);
      if (byId) return byId;
    }

    if (track.isrc) {
      const byIsrc = await this.lookupByIsrc(track.isrc).catch(() => []);
      if (byIsrc.length === 1) return byIsrc[0] ?? null;
      if (byIsrc.length > 1) {
        const title = normalizeText(track.title);
        const artist = normalizeText(track.artists[0]?.name ?? '');
        const best = byIsrc.find(
          (recording) =>
            normalizeText(recording.title) === title &&
            normalizeText(recording.artistName).includes(artist)
        );
        if (best) return best;
      }
    }

    const title = track.title.trim();
    const artist = track.artists[0]?.name?.trim() ?? '';
    if (!title) return null;
    const candidates = await this.searchRecordingsByTitleAndArtist(title, artist, 5).catch(
      () => []
    );
    const normalizedTitle = normalizeText(title);
    const normalizedArtist = normalizeText(artist);
    return (
      candidates.find((recording) => {
        if (normalizeText(recording.title) !== normalizedTitle) return false;
        if (normalizedArtist && !normalizeText(recording.artistName).includes(normalizedArtist)) {
          return false;
        }
        // Duration is only a tie-breaker when the identifiers agree.
        if (
          track.durationMs > 0 &&
          recording.lengthMs &&
          Math.abs(track.durationMs - recording.lengthMs) > 15_000
        ) {
          return false;
        }
        return true;
      }) ?? null
    );
  },
};

/**
 * Merges MusicBrainz identity onto an existing track. Never creates a playable
 * track out of metadata alone.
 */
export function applyMusicBrainzRecording(
  track: CanonicalTrack,
  recording: MusicBrainzRecording
): CanonicalTrack {
  const firstRelease = recording.releases.find((release) => release.id);
  return {
    ...track,
    isrc: track.isrc ?? recording.isrcs[0],
    providerIds: {
      ...track.providerIds,
      musicbrainz: recording.id,
      ...(firstRelease?.releaseGroupId
        ? { musicbrainzReleaseGroup: firstRelease.releaseGroupId }
        : {}),
      ...(firstRelease?.id ? { musicbrainzRelease: firstRelease.id } : {}),
    },
    providerMetadata: {
      ...track.providerMetadata,
      musicbrainzDisambiguation: recording.disambiguation,
      musicbrainzVideo: recording.video,
    },
  };
}

/** Resets in-flight deduplication (tests only). */
export function resetMusicBrainzState(): void {
  inFlight.clear();
}
