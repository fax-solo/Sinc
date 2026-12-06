import { scoreEntityName } from '@sinc/shared';
import type { CanonicalAlbum, CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import type { LocalPlaylist } from '../../services/library/libraryStore';

export interface LocalSearchResults {
  tracks: CanonicalTrack[];
  artists: CanonicalArtist[];
  albums: CanonicalAlbum[];
  playlists: LocalPlaylist[];
  downloadedIds: Set<string>;
}

/**
 * Best relevance of a query against several searchable names. Uses the same
 * normalization and typo-tolerant scoring as remote search, so Arabic
 * diacritics, letter variants, digits and small misspellings behave
 * identically offline.
 */
function bestNameScore(query: string, names: Array<string | undefined>): number {
  let best = 0;
  for (const name of names) {
    if (!name) continue;
    const score = scoreEntityName(query, name);
    if (score > best) best = score;
  }
  return best;
}

/** Ranks by relevance, keeps the first occurrence of each id, then limits. */
function rankUnique<T extends { id: string }>(
  items: T[],
  score: (item: T) => number,
  limit: number
): T[] {
  const seen = new Set<string>();
  const scored: Array<{ item: T; index: number; score: number }> = [];
  items.forEach((item, index) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    const value = score(item);
    if (value > 0) scored.push({ item, index, score: value });
  });
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function searchLocalLibrary(input: {
  query: string;
  recentlyPlayed: CanonicalTrack[];
  favorites: CanonicalTrack[];
  downloadedTracks: CanonicalTrack[];
  playlists: LocalPlaylist[];
  artists: CanonicalArtist[];
  albums: CanonicalAlbum[];
  /** Maximum matching tracks; pass Infinity for a complete browse list. */
  trackLimit?: number;
}): LocalSearchResults {
  const query = input.query.trim();
  const empty: LocalSearchResults = {
    tracks: [],
    artists: [],
    albums: [],
    playlists: [],
    downloadedIds: new Set(),
  };
  if (query.length < 2) return empty;

  const knownTracks = new Map<string, CanonicalTrack>();
  const downloadedIds = new Set(input.downloadedTracks.map((track) => track.id));
  for (const track of [...input.downloadedTracks, ...input.favorites, ...input.recentlyPlayed]) {
    if (!knownTracks.has(track.id)) knownTracks.set(track.id, track);
  }
  const trackNames = (track: CanonicalTrack): Array<string | undefined> => [
    track.title,
    track.album?.title,
    ...track.artists.map((artist) => artist.name),
    `${track.title} ${track.artists[0]?.name ?? ''}`,
  ];

  return {
    tracks: rankUnique(
      [...knownTracks.values()],
      (track) => bestNameScore(query, trackNames(track)),
      input.trackLimit ?? 30
    ),
    artists: rankUnique(
      input.artists,
      (artist) => bestNameScore(query, [artist.name, ...artist.genres]),
      12
    ),
    albums: rankUnique(
      input.albums,
      (album) => bestNameScore(query, [album.title, album.artist?.name]),
      12
    ),
    playlists: rankUnique(
      input.playlists,
      (playlist) => {
        const own = bestNameScore(query, [playlist.name, playlist.description]);
        if (own > 0) return own;
        let trackScore = 0;
        for (const track of playlist.tracks) {
          trackScore = Math.max(trackScore, bestNameScore(query, trackNames(track)));
          if (trackScore > 0) break;
        }
        // A playlist matching through its songs is relevant, but below a
        // playlist whose own name matches.
        return trackScore > 0 ? Math.max(1, Math.round(trackScore * 0.5)) : 0;
      },
      12
    ),
    downloadedIds,
  };
}
