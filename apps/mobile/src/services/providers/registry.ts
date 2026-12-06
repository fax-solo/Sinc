/**
 * Central provider registry: what each source can do, whether it needs
 * credentials, and which limits apply. Adapters consult this instead of
 * pretending every provider supports every operation.
 */
import type { MusicProviderId, ProviderDescriptor } from '@sinc/shared';
import { config } from '../../app/config';

export const PROVIDER_DESCRIPTORS: Record<MusicProviderId, ProviderDescriptor> = {
  itunes: {
    id: 'itunes',
    displayName: 'iTunes',
    role: 'catalog',
    capabilities: [
      'searchTracks',
      'searchArtists',
      'searchAlbums',
      'getTrack',
      'getArtist',
      'getAlbum',
    ],
    auth: 'none',
    limits: {
      requestsPerSecond: 1 / 3,
      notes: 'Apple documents approximately 20 calls per minute for the Search API.',
    },
  },
  deezer: {
    id: 'deezer',
    displayName: 'Deezer',
    role: 'catalog',
    capabilities: [
      'searchTracks',
      'searchArtists',
      'searchAlbums',
      'searchPlaylists',
      'getTrack',
      'getArtist',
      'getAlbum',
      'getPlaylist',
    ],
    auth: 'none',
    limits: {
      requestsPerWindow: { count: 50, windowMs: 5000 },
      notes: 'Deezer documents 50 requests per 5 seconds per IP/app.',
    },
  },
  audius: {
    id: 'audius',
    displayName: 'Audius',
    role: 'catalog',
    capabilities: ['searchTracks', 'searchArtists', 'searchPlaylists', 'getTrack'],
    auth: 'optional-api-key',
    limits: {
      requestsPerSecond: 5,
      notes:
        'Read-only endpoints work without a key; no public rate limit is documented, so Sinc throttles conservatively.',
    },
  },
  musicbrainz: {
    id: 'musicbrainz',
    displayName: 'MusicBrainz',
    role: 'metadata',
    capabilities: ['getTrack', 'getArtist', 'getAlbum'],
    auth: 'none',
    limits: {
      requestsPerSecond: 1,
      notes: 'Strict 1 request/second plus a meaningful User-Agent.',
    },
  },
  listenbrainz: {
    id: 'listenbrainz',
    displayName: 'ListenBrainz',
    role: 'recommendation',
    capabilities: ['getRecommendations'],
    auth: 'none',
    limits: {
      requestsPerSecond: 1,
      notes: 'Public similar-recordings dataset; 1 request/second and a meaningful User-Agent.',
    },
  },
  youtube: {
    id: 'youtube',
    displayName: 'YouTube',
    role: 'video',
    capabilities: ['searchVideos'],
    auth: 'required-api-key',
    limits: {
      dailyQuota: 100,
      notes:
        'Default search.list quota is 100 calls per day; Sinc keeps a local daily guard and caches results.',
    },
  },
};

export function providerDescriptor(id: MusicProviderId): ProviderDescriptor {
  return PROVIDER_DESCRIPTORS[id];
}

/** Providers that need runtime configuration are unavailable until it exists. */
export function isProviderAvailable(id: MusicProviderId): boolean {
  if (id === 'youtube') return Boolean(config.youtubeApiKey);
  return true;
}
