/**
 * Audius public catalog adapter (read-only).
 *
 * Verified against https://api.audius.co/v1 (December 2026):
 * - /v1/tracks/search, /v1/tracks/trending
 * - /v1/users/search
 * - /v1/playlists/search
 *
 * Read-only access works without credentials. An optional API key is sent as
 * `X-API-Key` only when configured. Audius publishes no rate limit we could
 * verify, so requests are throttled conservatively.
 *
 * Catalog availability is not playback availability: `is_streamable` and
 * `access.stream` are preserved as metadata, and no download or stream URL is
 * fabricated here.
 */
import type { CanonicalArtist, CanonicalPlaylist, CanonicalTrack } from '@sinc/shared';
import { config } from '../../app/config';
import { ProviderError, providerFetchJson } from './http';
import { createRateLimiter, type QueueOptions } from './rateLimit';

const BASE_URL = 'https://api.audius.co/v1';

const limiter = createRateLimiter({ minIntervalMs: 200, maxConcurrent: 4 });

interface AudiusArtwork {
  [size: string]: string | string[] | undefined;
}

interface AudiusUser {
  user_id?: number;
  id?: string;
  name?: string;
  handle?: string;
  profile_picture?: AudiusArtwork;
  follower_count?: number;
  track_count?: number;
  is_verified?: boolean;
}

interface AudiusTrackArtist {
  id?: string;
  name?: string;
  handle?: string;
}

interface AudiusTrack {
  track_id?: number;
  id?: string;
  title?: string;
  duration?: number;
  isrc?: string | null;
  license?: string | null;
  permalink?: string;
  artwork?: AudiusArtwork;
  user?: AudiusUser;
  artists?: AudiusTrackArtist[] | null;
  is_streamable?: boolean;
  is_downloadable?: boolean;
  access?: { stream?: boolean; download?: boolean };
  genre?: string;
  mood?: string;
  play_count?: number;
  favorite_count?: number;
  release_date?: string;
  parental_warning_type?: string | null;
}

interface AudiusPlaylist {
  playlist_id?: number;
  id?: string;
  playlist_name?: string;
  description?: string | null;
  artwork?: AudiusArtwork;
  user?: AudiusUser;
  track_count?: number;
  is_album?: boolean;
  permalink?: string;
  is_stream_gated?: boolean;
  access?: { stream?: boolean };
}

interface AudiusList<T> {
  data?: T[];
}

export interface AudiusRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  offset?: number;
  /** How the request stands in line. */
  queue?: QueueOptions;
}

function artworkUrl(artwork: AudiusArtwork | undefined, size = '480x480'): string | undefined {
  if (!artwork) return undefined;
  const preferred = artwork[size];
  if (typeof preferred === 'string') return preferred;
  const fallback = artwork['150x150'];
  return typeof fallback === 'string' ? fallback : undefined;
}

function toArtist(user: AudiusUser | undefined): CanonicalArtist {
  const id = user?.user_id;
  const providerIds: Record<string, string> = {};
  if (id !== undefined) providerIds.audius = String(id);
  return {
    id: `audius:${id ?? 0}`,
    name: user?.name ?? 'Unknown Artist',
    artworkUrl: artworkUrl(user?.profile_picture),
    providerIds,
    genres: [],
    popularityScore: user?.follower_count,
    ...(typeof user?.follower_count === 'number' && user.follower_count > 0
      ? { providerMetadata: { audiusFollowers: user.follower_count } }
      : {}),
  };
}

function trackArtists(track: AudiusTrack): CanonicalArtist[] {
  const credited = (track.artists ?? [])
    .filter((artist): artist is AudiusTrackArtist & { name: string } => Boolean(artist?.name))
    .map<CanonicalArtist>((artist) => {
      const providerIds: Record<string, string> = {};
      if (artist.id) providerIds.audius = artist.id;
      return {
        id: `audius:${artist.id ?? artist.name}`,
        name: artist.name,
        providerIds,
        genres: [],
      };
    });
  if (credited.length > 0) return credited;
  return [toArtist(track.user)];
}

function toTrack(track: AudiusTrack): CanonicalTrack {
  const publicId = track.track_id !== undefined ? String(track.track_id) : (track.id ?? '');
  const permalink = track.permalink ? `https://audius.co${track.permalink}` : undefined;
  const streamable = track.is_streamable === true && track.access?.stream === true;
  return {
    id: `audius:${publicId}`,
    title: track.title ?? 'Unknown Track',
    artists: trackArtists(track),
    durationMs: (track.duration ?? 0) * 1000,
    artworkUrl: artworkUrl(track.artwork),
    providerIds: {
      audius: publicId,
      ...(track.id ? { audiusPublicId: track.id } : {}),
      ...(permalink ? { audiusUrl: permalink } : {}),
    },
    releaseDate: track.release_date,
    explicit:
      typeof track.parental_warning_type === 'string' &&
      /explicit/i.test(track.parental_warning_type),
    isrc: typeof track.isrc === 'string' && track.isrc.trim() ? track.isrc.trim() : undefined,
    providerMetadata: {
      audiusStreamable: streamable,
      audiusDownloadable: track.is_downloadable === true && track.access?.download === true,
      audiusLicense: track.license ?? undefined,
      audiusPermalink: permalink,
      audiusGenre: track.genre,
      audiusMood: track.mood,
      audiusPlayCount: track.play_count,
      audiusFavoriteCount: track.favorite_count,
    },
  };
}

function toPlaylist(playlist: AudiusPlaylist): CanonicalPlaylist {
  const id =
    playlist.playlist_id !== undefined ? String(playlist.playlist_id) : (playlist.id ?? '');
  const permalink = playlist.permalink ? `https://audius.co${playlist.permalink}` : undefined;
  return {
    id: `audius:${id}`,
    name: playlist.playlist_name ?? 'Unknown Playlist',
    description: playlist.description ?? undefined,
    artworkUrl: artworkUrl(playlist.artwork),
    owner: {
      id: `audius:${playlist.user?.user_id ?? 0}`,
      name: playlist.user?.name ?? 'Audius',
    },
    isCollaborative: false,
    trackCount: playlist.track_count ?? 0,
    providerIds: {
      audius: id,
      ...(playlist.id ? { audiusPublicId: playlist.id } : {}),
      ...(permalink ? { audiusUrl: permalink } : {}),
    },
    createdAt: '',
    updatedAt: '',
  };
}

async function request<T>(path: string, options?: AudiusRequestOptions): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (config.audiusApiKey) headers['X-API-Key'] = config.audiusApiKey;
  return limiter.schedule(
    () =>
      providerFetchJson<T>(
        `${BASE_URL}${path}`,
        { headers, ...(options?.signal ? { signal: options.signal } : {}) },
        options?.timeoutMs
      ),
    options?.queue
  );
}

function pageQuery(limit: number, offset?: number): string {
  return `limit=${Math.max(1, Math.min(limit, 100))}${offset && offset > 0 ? `&offset=${offset}` : ''}`;
}

function listData<T>(payload: AudiusList<T>): T[] {
  if (!Array.isArray(payload.data)) {
    throw new ProviderError('Audius returned an unexpected payload', 200, 'invalid_response');
  }
  return payload.data;
}

export interface AudiusArtistProfile {
  artist: CanonicalArtist;
  followers?: number;
  trackCount?: number;
  verified: boolean;
}

export const audius = {
  async searchTracks(
    query: string,
    limit = 25,
    options?: AudiusRequestOptions
  ): Promise<CanonicalTrack[]> {
    const data = await request<AudiusList<AudiusTrack>>(
      `/tracks/search?query=${encodeURIComponent(query)}&${pageQuery(limit, options?.offset)}`,
      options
    );
    return listData(data).map(toTrack);
  },

  async searchArtists(
    query: string,
    limit = 25,
    options?: AudiusRequestOptions
  ): Promise<CanonicalArtist[]> {
    const profiles = await this.searchArtistProfiles(query, limit, options);
    return profiles.map((profile) => profile.artist);
  },

  /**
   * Artist search preserving the real provider statistics Audius returns
   * (follower count, track count, verification flag). Never invents values.
   */
  async searchArtistProfiles(
    query: string,
    limit = 25,
    options?: AudiusRequestOptions
  ): Promise<AudiusArtistProfile[]> {
    const data = await request<AudiusList<AudiusUser>>(
      `/users/search?query=${encodeURIComponent(query)}&${pageQuery(limit, options?.offset)}`,
      options
    );
    return listData(data).map((user) => ({
      artist: toArtist(user),
      followers: typeof user.follower_count === 'number' ? user.follower_count : undefined,
      trackCount: typeof user.track_count === 'number' ? user.track_count : undefined,
      verified: user.is_verified === true,
    }));
  },

  async searchPlaylists(
    query: string,
    limit = 25,
    options?: AudiusRequestOptions
  ): Promise<CanonicalPlaylist[]> {
    const data = await request<AudiusList<AudiusPlaylist>>(
      `/playlists/search?query=${encodeURIComponent(query)}&${pageQuery(limit, options?.offset)}`,
      options
    );
    // Audius exposes albums through the playlist endpoint. They are albums,
    // not playlists, so they are never relabeled as playlists here.
    return listData(data)
      .filter((playlist) => playlist.is_album !== true)
      .map(toPlaylist);
  },

  async lookupPlaylist(
    playlistId: string,
    options?: AudiusRequestOptions
  ): Promise<{ playlist: CanonicalPlaylist; tracks: CanonicalTrack[] } | null> {
    const path = `/playlists/${encodeURIComponent(playlistId)}`;
    const [found, songs] = await Promise.all([
      request<AudiusList<AudiusPlaylist>>(path, options),
      request<AudiusList<AudiusTrack>>(`${path}/tracks`, options),
    ]);
    const playlist = listData(found)[0];
    return playlist
      ? { playlist: toPlaylist(playlist), tracks: listData(songs).map(toTrack) }
      : null;
  },

  async trendingTracks(limit = 25, options?: AudiusRequestOptions): Promise<CanonicalTrack[]> {
    const data = await request<AudiusList<AudiusTrack>>(
      `/tracks/trending?${pageQuery(limit, options?.offset)}`,
      options
    );
    return listData(data).map(toTrack);
  },

  /** Public stream URL; the endpoint redirects to the actual audio file. */
  streamUrl(trackId: string): string {
    return `${BASE_URL}/tracks/${encodeURIComponent(trackId)}/stream?app_name=Sinc`;
  },

  async getTrack(id: string, options?: AudiusRequestOptions): Promise<CanonicalTrack | null> {
    const data = await request<{ data?: AudiusTrack }>(
      `/tracks/${encodeURIComponent(id)}`,
      options
    );
    return data.data ? toTrack(data.data) : null;
  },
};

export function isAudiusId(id: string): boolean {
  return id.startsWith('audius:');
}

export function stripAudiusPrefix(id: string): string {
  return id.startsWith('audius:') ? id.slice(7) : id;
}
