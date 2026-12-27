/** Opening a playlist someone shared from Sinc. */
import type { CanonicalPlaylist, CanonicalTrack } from '@sinc/shared';
import { hashText } from './hashText';
import { onlineJson } from './onlineApi';

export const SHARED_PREFIX = 'shared:';

export interface SharedTrack {
  id: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  artwork?: string;
  isrc?: string;
  explicit?: boolean;
}

interface SharedPlaylist {
  name: string;
  description?: string;
  by?: string;
  cover?: string;
  tracks: SharedTrack[];
}

/**
 * Builds a song from someone else's list. Only a catalog id is trusted; any
 * other id could be mistaken for a song on this phone, so it gets a new one and
 * is found by its name.
 */
export function fromShared(track: SharedTrack): CanonicalTrack {
  const [, provider, number] = /^(deezer|itunes):(\d{1,20})$/.exec(track.id) ?? [];
  const artists = track.artists.map((name) => ({
    id: `name:${name}`,
    name,
    providerIds: {},
    genres: [],
  }));
  return {
    id: provider ? track.id : SHARED_PREFIX + hashText([track.title, ...track.artists].join('|')),
    title: track.title,
    artists,
    album: track.album
      ? {
          id: `name:${track.album}`,
          title: track.album,
          artist: artists[0],
          artworkUrl: track.artwork,
          trackCount: 0,
          providerIds: {},
          type: 'album',
        }
      : undefined,
    durationMs: track.durationMs,
    artworkUrl: track.artwork,
    providerIds: provider ? { [provider]: number } : {},
    explicit: track.explicit === true,
    isrc: track.isrc,
  };
}

export async function lookupSharedPlaylist(
  id: string
): Promise<{ playlist: CanonicalPlaylist; tracks: CanonicalTrack[] }> {
  const linkId = id.slice(SHARED_PREFIX.length);
  if (!/^[A-Z0-9]{1,40}$/.test(linkId)) throw new Error('This playlist link does not work.');
  const list = await onlineJson<SharedPlaylist>(`links/${linkId}`);
  const tracks = list.tracks.map(fromShared);
  return {
    playlist: {
      id,
      name: list.name,
      description: list.description,
      artworkUrl: list.cover,
      owner: { id: 'shared', name: list.by ? `Shared by ${list.by}` : 'Shared playlist' },
      isCollaborative: false,
      trackCount: tracks.length,
      providerIds: {},
      createdAt: '',
      updatedAt: '',
    },
    tracks,
  };
}
