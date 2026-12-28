/**
 * On-device Deezer API client. Mirrors `apps/server/src/lib/deezer.ts`
 * exactly (no API key needed, `deezer:` ids, `cover_medium ?? cover_big`
 * artwork, duration seconds -> ms).
 */
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '@sinc/shared';
import { normalizeText, scoreEntityName } from '@sinc/shared';
import { ProviderError, providerFetchJson } from './http';
import { createRateLimiter, type QueueOptions } from './rateLimit';

const BASE_URL = 'https://api.deezer.com';
/** Longer playlists are cut here; the phone has to hold the whole queue. */
const MAX_PLAYLIST_TRACKS = 1000;

const limiter = createRateLimiter({
  maxPerWindow: { count: 50, windowMs: 5000 },
  maxConcurrent: 6,
  // All of Home fits into the other 42, a search needs four.
  urgentReserve: 8,
});

/**
 * Deezer translates artist names to the caller's region (Queen becomes "كوين")
 * unless a language is requested. Localized names break matching against
 * iTunes, Spotify and every lyrics source.
 */
const LANGUAGE_HEADERS = { 'Accept-Language': 'en-US,en;q=0.9' };

/** Every Deezer request goes through the shared 50 req / 5 s window. */
function deezerFetchJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs?: number,
  queue?: QueueOptions
): Promise<T> {
  return limiter.schedule(
    () =>
      providerFetchJson<T>(
        url,
        {
          ...init,
          headers: {
            ...LANGUAGE_HEADERS,
            ...(init?.headers as Record<string, string> | undefined),
          },
        },
        timeoutMs
      ),
    queue
  );
}

interface DeezerArtist {
  id?: number;
  name?: string;
  picture_medium?: string;
  picture_big?: string;
  picture_xl?: string;
  nb_fan?: number;
  nb_album?: number;
  link?: string;
  share?: string;
}

interface DeezerAlbum {
  id?: number;
  title?: string;
  cover_medium?: string;
  cover_big?: string;
  cover_xl?: string;
  release_date?: string;
  nb_tracks?: number;
  record_type?: string;
  genre_id?: number;
  fans?: number;
  artist?: DeezerArtist;
}

interface DeezerTrack {
  id?: number;
  title?: string;
  duration?: number;
  release_date?: string;
  explicit_lyrics?: boolean;
  preview?: string;
  isrc?: string;
  /** Deezer popularity ranking (0..~1,000,000; higher is more popular). */
  rank?: number;
  artist?: DeezerArtist;
  album?: DeezerAlbum & { release_date?: string };
}

interface DeezerPlaylist {
  id?: number;
  title?: string;
  description?: string;
  picture_medium?: string;
  picture_big?: string;
  nb_tracks?: number;
  creator?: DeezerArtist;
}

interface Paged<T> {
  data: T[];
  total?: number;
}

function toArtist(a: DeezerArtist | undefined): CanonicalArtist {
  if (!a || !a.id) {
    return { id: 'deezer:0', name: 'Unknown Artist', providerIds: { deezer: '0' }, genres: [] };
  }
  return {
    id: `deezer:${a.id}`,
    name: a.name ?? 'Unknown Artist',
    providerIds: { deezer: String(a.id) },
    genres: [],
    artworkUrl: a.picture_medium ?? a.picture_big,
    // Source-attributed: normalized against other Deezer artists only.
    ...(typeof a.nb_fan === 'number' && a.nb_fan > 0
      ? { providerMetadata: { deezerFans: a.nb_fan } }
      : {}),
  };
}

function toAlbum(a: DeezerAlbum | undefined): CanonicalAlbum {
  if (!a || !a.id) {
    return {
      id: 'deezer:0',
      title: 'Unknown Album',
      artist: toArtist(a?.artist),
      trackCount: 0,
      providerIds: { deezer: '0' },
      type: 'album',
    };
  }
  let albumType: 'album' | 'single' | 'compilation' | 'ep' = 'album';
  const recType = (a.record_type ?? '').toLowerCase();
  if (recType === 'single') albumType = 'single';
  else if (recType === 'ep') albumType = 'ep';
  else if (recType === 'compile' || recType === 'compilation') albumType = 'compilation';
  return {
    id: `deezer:${a.id}`,
    title: a.title ?? 'Unknown Album',
    artist: toArtist(a.artist),
    artworkUrl: a.cover_medium ?? a.cover_big ?? a.cover_xl,
    releaseDate: a.release_date,
    trackCount: a.nb_tracks ?? 0,
    providerIds: { deezer: String(a.id) },
    type: albumType,
  };
}

function toPlaylist(p: DeezerPlaylist): CanonicalPlaylist {
  return {
    id: `deezer:${p.id}`,
    name: p.title ?? 'Unknown Playlist',
    description: p.description,
    artworkUrl: p.picture_medium ?? p.picture_big,
    owner: { id: `deezer:${p.creator?.id ?? 0}`, name: p.creator?.name ?? 'Deezer' },
    isCollaborative: false,
    trackCount: p.nb_tracks ?? 0,
    providerIds: { deezer: String(p.id) },
    createdAt: '',
    updatedAt: '',
  };
}

/** Server quirk preserved: album trackCount is 0 inside track mapping. */
function toTrack(t: DeezerTrack): CanonicalTrack {
  return {
    id: `deezer:${t.id}`,
    title: t.title ?? 'Unknown Track',
    artists: [toArtist(t.artist)],
    album: {
      id: `deezer:${t.album?.id ?? 0}`,
      title: t.album?.title ?? 'Unknown Album',
      artist: toArtist(t.artist),
      artworkUrl: t.album?.cover_medium ?? t.album?.cover_big,
      releaseDate: t.album?.release_date ?? t.release_date,
      trackCount: 0,
      providerIds: { deezer: String(t.album?.id ?? 0) },
      type: 'album',
    },
    durationMs: (t.duration ?? 0) * 1000,
    artworkUrl: t.album?.cover_medium ?? t.album?.cover_big,
    previewUrl: t.preview,
    providerIds: { deezer: String(t.id) },
    releaseDate: t.release_date,
    explicit: t.explicit_lyrics === true,
    isrc: typeof t.isrc === 'string' && t.isrc.trim() ? t.isrc.trim() : undefined,
    ...(typeof t.rank === 'number' && t.rank > 0
      ? { providerMetadata: { deezerRank: t.rank } }
      : {}),
  };
}

function clamp(min: number, value: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Deezer reports rate-limit/quota errors inline with HTTP 200
 *  ({error:{type,message,code}}) instead of a failing status. Without this
 *  check every throttled call silently degrades to "empty results", which the
 *  home feed then writes into the on-device cache as an empty shelf. */
interface ErrorPayload {
  error?: { type?: string; message?: string; code?: number };
}

/** Deezer quota error code (HTTP 200 with error.code 4). */
const DEEZER_QUOTA_CODE = 4;

function deezerError(payload: NonNullable<ErrorPayload['error']>): ProviderError {
  const rateLimited = payload.code === DEEZER_QUOTA_CODE || /quota/i.test(payload.message ?? '');
  return new ProviderError(
    payload.message ?? `Deezer ${payload.type ?? 'error'}`,
    rateLimited ? 429 : undefined,
    rateLimited ? 'rate_limited' : 'unavailable'
  );
}

export interface ProviderSearchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  offset?: number;
  /** How the request stands in line. */
  queue?: QueueOptions;
}

/** Fetch a Deezer collection endpoint, throwing on provider-reported errors. */
async function fetchPaged<T>(path: string, options?: ProviderSearchOptions): Promise<T[]> {
  const json = await deezerFetchJson<Paged<T> & ErrorPayload>(
    `${BASE_URL}${path}`,
    options?.signal ? { signal: options.signal } : undefined,
    options?.timeoutMs,
    options?.queue
  );
  if (json.error) {
    throw deezerError(json.error);
  }
  return json.data ?? [];
}

async function fetchDeezerTop(artistId: string): Promise<DeezerTrack[]> {
  return fetchPaged<DeezerTrack>(`/artist/${encodeURIComponent(artistId)}/top?limit=50`);
}

async function fetchDeezerAlbums(artistId: string): Promise<DeezerAlbum[]> {
  // In no useful order: with fewer, the newest release can be missing.
  return fetchPaged<DeezerAlbum>(`/artist/${encodeURIComponent(artistId)}/albums?limit=100`);
}

/** The same name, give or take spelling, a leading "The" or a known alias. */
const SAME_ARTIST_NAME_SCORE = 97;
const ARTIST_CACHE_MS = 10 * 60 * 1000;
const MAX_CACHED_LOOKUPS = 200;
const lookups = new Map<string, { at: number; value: Promise<unknown> }>();

/**
 * Home asks for the same artist's songs, albums and similar songs from several
 * rails at once. They share one request, and a failed one is not remembered.
 */
function remembered<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cached = lookups.get(key);
  if (cached && Date.now() - cached.at < ARTIST_CACHE_MS) return cached.value as Promise<T>;
  lookups.delete(key);
  if (lookups.size >= MAX_CACHED_LOOKUPS) {
    const oldest = lookups.keys().next().value;
    if (oldest !== undefined) lookups.delete(oldest);
  }
  const value = load();
  lookups.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (lookups.get(key)?.value === value) lookups.delete(key);
  });
  return value;
}

/** Clears remembered artist lookups; used by tests. */
export function resetDeezerArtistLookups(): void {
  lookups.clear();
}

/**
 * Finds the artist a name belongs to. Deezer does not support the
 * `artist:"name"` search syntax: it matches the word "artist" instead and
 * returns unrelated songs, so everything by-artist goes through this id.
 */
function resolveArtist(name: string): Promise<DeezerArtist | null> {
  const key = normalizeText(name);
  if (!key) return Promise.resolve(null);
  return remembered(`artist:${key}`, async () => {
    const found = await fetchPaged<DeezerArtist>(
      `/search/artist?q=${encodeURIComponent(name)}&limit=15`
    );
    let best: { artist: DeezerArtist; score: number } | null = null;
    for (const artist of found) {
      if (!artist.id || !artist.name) continue;
      const score = scoreEntityName(name, artist.name);
      // "The Weeknd & ROSALÍA" may stand for The Weeknd, but "Abu" is not "Abu Ali".
      const leadsTheName = key.startsWith(`${normalizeText(artist.name)} `);
      if (score < SAME_ARTIST_NAME_SCORE && !leadsTheName) continue;
      const better =
        !best ||
        score > best.score ||
        (score === best.score && (artist.nb_fan ?? 0) > (best.artist.nb_fan ?? 0));
      if (better) best = { artist, score };
    }
    return best?.artist ?? null;
  });
}

function albumsOf(artist: DeezerArtist): Promise<DeezerAlbum[]> {
  return remembered(`albums:${artist.id}`, () =>
    fetchPaged<DeezerAlbum>(`/artist/${artist.id}/albums?limit=50`)
  );
}

export const deezer = {
  async searchTracks(
    query: string,
    limit = 25,
    options?: ProviderSearchOptions
  ): Promise<CanonicalTrack[]> {
    const n = clamp(1, limit, 50);
    const index = options?.offset && options.offset > 0 ? `&index=${options.offset}` : '';
    const tracks = await fetchPaged<DeezerTrack>(
      `/search/track?q=${encodeURIComponent(query)}&limit=${n}${index}`,
      options
    );
    return tracks.map(toTrack);
  },

  async lookupTrack(
    id: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<CanonicalTrack | null> {
    const track = await deezerFetchJson<DeezerTrack>(
      `${BASE_URL}/track/${encodeURIComponent(id)}`,
      options?.signal ? { signal: options.signal } : undefined,
      options?.timeoutMs
    );
    if (!track.id && !track.title) return null;
    return toTrack(track);
  },

  async chartTracks(limit = 50): Promise<CanonicalTrack[]> {
    const n = clamp(1, limit, 100);
    const tracks = await fetchPaged<DeezerTrack>(`/chart/0/tracks?limit=${n}`);
    return tracks.map(toTrack);
  },

  async chartAlbums(limit = 25): Promise<CanonicalAlbum[]> {
    const n = clamp(1, limit, 50);
    const albums = await fetchPaged<DeezerAlbum>(`/chart/0/albums?limit=${n}`);
    return albums.map(toAlbum);
  },

  async chartArtists(limit = 25): Promise<CanonicalArtist[]> {
    const n = clamp(1, limit, 50);
    const artists = await fetchPaged<DeezerArtist>(`/chart/0/artists?limit=${n}`);
    return artists.map(toArtist);
  },

  async chartPlaylists(limit = 25): Promise<CanonicalPlaylist[]> {
    const n = clamp(1, limit, 50);
    const playlists = await fetchPaged<DeezerPlaylist>(`/chart/0/playlists?limit=${n}`);
    return playlists.map(toPlaylist);
  },

  async searchPlaylists(
    query: string,
    limit = 25,
    options?: ProviderSearchOptions
  ): Promise<CanonicalPlaylist[]> {
    const n = clamp(1, limit, 50);
    const index = options?.offset && options.offset > 0 ? `&index=${options.offset}` : '';
    const playlists = await fetchPaged<DeezerPlaylist>(
      `/search/playlist?q=${encodeURIComponent(query)}&limit=${n}${index}`,
      options
    );
    return playlists.map(toPlaylist);
  },

  async searchArtists(
    query: string,
    limit = 25,
    options?: ProviderSearchOptions
  ): Promise<CanonicalArtist[]> {
    const n = clamp(1, limit, 50);
    const index = options?.offset && options.offset > 0 ? `&index=${options.offset}` : '';
    const artists = await fetchPaged<DeezerArtist>(
      `/search/artist?q=${encodeURIComponent(query)}&limit=${n}${index}`,
      options
    );
    return artists.map(toArtist);
  },

  async genreArtists(genreId: number, limit = 25): Promise<CanonicalArtist[]> {
    const artists = await fetchPaged<DeezerArtist>(`/genre/${genreId}/artists?limit=${limit}`);
    return artists.map(toArtist);
  },

  async genreChartTracks(genreId: number, limit = 50): Promise<CanonicalTrack[]> {
    // Negative ids mean "Deezer has no chart for this" (see NO_GENRE_CHART).
    if (genreId < 0) return [];
    const n = clamp(1, limit, 100);
    const tracks = await fetchPaged<DeezerTrack>(`/chart/${genreId}/tracks?limit=${n}`);
    return tracks.map(toTrack);
  },

  /** The genre most of an artist's albums are filed under. */
  async genreForArtist(name: string): Promise<number | null> {
    try {
      const artist = await resolveArtist(name);
      if (!artist) return null;
      const counts = new Map<number, number>();
      for (const album of await albumsOf(artist)) {
        const genre = album.genre_id;
        if (genre && genre > 0) counts.set(genre, (counts.get(genre) ?? 0) + 1);
      }
      let best: number | null = null;
      for (const [genre, count] of counts) {
        if (best === null || count > (counts.get(best) ?? 0)) best = genre;
      }
      return best;
    } catch {
      return null;
    }
  },

  /** An artist's most played songs, most popular first. */
  async artistTopTracks(name: string, limit = 25): Promise<CanonicalTrack[]> {
    const artist = await resolveArtist(name);
    if (!artist) return [];
    const top = await remembered(`top:${artist.id}`, () => fetchDeezerTop(String(artist.id)));
    return top.slice(0, clamp(1, limit, 50)).map(toTrack);
  },

  /** Songs by this artist and by similar ones, as Deezer's artist radio mixes them. */
  async artistRadio(name: string, limit = 40): Promise<CanonicalTrack[]> {
    const artist = await resolveArtist(name);
    if (!artist) return [];
    const radio = await remembered(`radio:${artist.id}`, () =>
      fetchPaged<DeezerTrack>(`/artist/${artist.id}/radio?limit=40`)
    );
    return radio.slice(0, clamp(1, limit, 40)).map(toTrack);
  },

  /** Artists that listeners of this one also play. */
  async relatedArtists(name: string, limit = 20): Promise<CanonicalArtist[]> {
    const artist = await resolveArtist(name);
    if (!artist) return [];
    const related = await remembered(`related:${artist.id}`, () =>
      fetchPaged<DeezerArtist>(`/artist/${artist.id}/related?limit=20`)
    );
    return related.slice(0, clamp(1, limit, 20)).map(toArtist);
  },

  /** An artist's albums and singles, newest first. */
  async artistReleases(name: string, limit = 25): Promise<CanonicalAlbum[]> {
    const artist = await resolveArtist(name);
    if (!artist) return [];
    // This endpoint leaves the artist out because it is implied by the request.
    return (await albumsOf(artist))
      .map((album) => toAlbum({ ...album, artist: album.artist ?? artist }))
      .sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
      .slice(0, clamp(1, limit, 50));
  },

  async searchAlbums(
    query: string,
    limit = 25,
    options?: ProviderSearchOptions
  ): Promise<CanonicalAlbum[]> {
    const n = clamp(1, limit, 50);
    const index = options?.offset && options.offset > 0 ? `&index=${options.offset}` : '';
    const albums = await fetchPaged<DeezerAlbum>(
      `/search/album?q=${encodeURIComponent(query)}&limit=${n}${index}`,
      options
    );
    return albums.map(toAlbum);
  },

  async fetchRelatedArtists(artistId: string, limit = 25): Promise<CanonicalArtist[]> {
    const n = clamp(1, limit, 50);
    const artists = await fetchPaged<DeezerArtist>(
      `/artist/${encodeURIComponent(artistId)}/related?limit=${n}`
    ).catch(() => []);
    return artists.map(toArtist);
  },

  async fetchArtistPlaylists(artistId: string, limit = 25): Promise<CanonicalPlaylist[]> {
    const n = clamp(1, limit, 50);
    const playlists = await fetchPaged<DeezerPlaylist>(
      `/artist/${encodeURIComponent(artistId)}/playlists?limit=${n}`
    ).catch(() => []);
    return playlists.map(toPlaylist);
  },

  async lookupArtistDetailed(artistId: string): Promise<{
    artist: CanonicalArtist;
    fans?: number;
    link?: string;
    topTracks: CanonicalTrack[];
    discography: {
      albums: CanonicalAlbum[];
      singles: CanonicalAlbum[];
      eps: CanonicalAlbum[];
      compilations: CanonicalAlbum[];
    };
    relatedArtists: CanonicalArtist[];
    playlists: CanonicalPlaylist[];
  } | null> {
    const [artist, top, albums, related, playlists] = await Promise.all([
      deezerFetchJson<DeezerArtist & ErrorPayload>(
        `${BASE_URL}/artist/${encodeURIComponent(artistId)}`
      ).catch(() => null),
      fetchDeezerTop(artistId).catch(() => []),
      fetchDeezerAlbums(artistId).catch(() => []),
      fetchPaged<DeezerArtist>(`/artist/${encodeURIComponent(artistId)}/related?limit=20`).catch(
        () => []
      ),
      fetchPaged<DeezerPlaylist>(
        `/artist/${encodeURIComponent(artistId)}/playlists?limit=20`
      ).catch(() => []),
    ]);

    if (!artist || (!artist.id && !artist.name)) return null;

    const canonicalArtist = toArtist(artist);
    const mappedAlbums = albums.map(toAlbum);

    const albumsList: CanonicalAlbum[] = [];
    const singlesList: CanonicalAlbum[] = [];
    const epsList: CanonicalAlbum[] = [];
    const compilationsList: CanonicalAlbum[] = [];

    for (const alb of mappedAlbums) {
      if (alb.type === 'single') singlesList.push(alb);
      else if (alb.type === 'ep') epsList.push(alb);
      else if (alb.type === 'compilation') compilationsList.push(alb);
      else albumsList.push(alb);
    }

    return {
      artist: canonicalArtist,
      fans: typeof artist.nb_fan === 'number' ? artist.nb_fan : undefined,
      link: typeof artist.link === 'string' ? artist.link : undefined,
      topTracks: top.slice(0, 50).map(toTrack),
      discography: {
        albums: albumsList,
        singles: singlesList,
        eps: epsList,
        compilations: compilationsList,
      },
      relatedArtists: related.map(toArtist),
      playlists: playlists.map(toPlaylist),
    };
  },

  async lookupAlbum(
    albumId: string
  ): Promise<{ album: CanonicalAlbum; tracks: CanonicalTrack[] } | null> {
    const json = await deezerFetchJson<DeezerAlbum & { tracks?: Paged<DeezerTrack> }>(
      `${BASE_URL}/album/${encodeURIComponent(albumId)}`
    );
    if (!json.id && !json.title) return null;
    const tracks = (json.tracks?.data ?? []).slice(0, 100).map(toTrack);
    return { album: toAlbum(json), tracks };
  },

  async lookupArtist(artistId: string): Promise<{
    artist: CanonicalArtist;
    albums: CanonicalAlbum[];
    topTracks: CanonicalTrack[];
  } | null> {
    const [artist, top, albums] = await Promise.all([
      deezerFetchJson<DeezerArtist & ErrorPayload>(
        `${BASE_URL}/artist/${encodeURIComponent(artistId)}`
      ),
      fetchDeezerTop(artistId),
      fetchDeezerAlbums(artistId),
    ]);
    if (!artist.id && !artist.name) return null;
    return {
      artist: toArtist(artist),
      topTracks: top.slice(0, 20).map(toTrack),
      albums: albums.slice(0, 25).map(toAlbum),
    };
  },

  async lookupPlaylist(
    playlistId: string
  ): Promise<{ playlist: CanonicalPlaylist; tracks: CanonicalTrack[] } | null> {
    const json = await deezerFetchJson<DeezerPlaylist & { tracks?: Paged<DeezerTrack> }>(
      `${BASE_URL}/playlist/${encodeURIComponent(playlistId)}`
    );
    if (!json.id && !json.title) return null;
    const rows = [...(json.tracks?.data ?? [])];
    // Deezer sends the first 400 songs along and the rest on request.
    const wanted = Math.min(json.nb_tracks ?? 0, MAX_PLAYLIST_TRACKS);
    while (rows.length > 0 && rows.length < wanted) {
      const more = await deezerFetchJson<Paged<DeezerTrack>>(
        `${BASE_URL}/playlist/${encodeURIComponent(playlistId)}/tracks?index=${rows.length}&limit=400`
      ).catch(() => null);
      if (!more?.data?.length) break;
      rows.push(...more.data);
    }
    return {
      playlist: toPlaylist(json),
      tracks: rows.slice(0, MAX_PLAYLIST_TRACKS).map(toTrack),
    };
  },
};

export function isDeezerId(id: string): boolean {
  return id.startsWith('deezer:');
}

export function stripDeezerPrefix(id: string): string {
  return id.startsWith('deezer:') ? id.slice(7) : id;
}
