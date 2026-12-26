/**
 * Flattens infinite-query pages into one SearchResults, keeping ids unique.
 *
 * Query-level metadata (`correction`, `lowConfidence`, `topResult`) is owned by the query,
 * so the first page's values are preserved and later pages can never erase
 * them. Provider statuses, partial flags and failure flags are aggregated.
 */
import type { SearchResults } from '../../api/music';

function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export function mergeSearchPages(pages: SearchResults[]): SearchResults | undefined {
  const first = pages[0];
  if (!first) return undefined;
  const last = pages[pages.length - 1] ?? first;

  const tracks = pages.flatMap((page) => page.tracks?.data ?? []);
  const artists = pages.flatMap((page) => page.artists?.data ?? []);
  const albums = pages.flatMap((page) => page.albums?.data ?? []);
  const playlists = pages.flatMap((page) => page.playlists?.data ?? []);

  const seenTracks = new Set<string>();
  const mergedTracks = tracks.filter((row) => {
    if (seenTracks.has(row.track.id)) return false;
    seenTracks.add(row.track.id);
    return true;
  });

  const providers = { ...(first.providers ?? {}) };
  for (const page of pages.slice(1)) Object.assign(providers, page.providers ?? {});

  return {
    ...(first.tracks
      ? { tracks: { data: mergedTracks, meta: last.tracks?.meta ?? first.tracks.meta } }
      : {}),
    ...(first.artists
      ? { artists: { data: uniqueById(artists), meta: last.artists?.meta ?? first.artists.meta } }
      : {}),
    ...(first.albums
      ? { albums: { data: uniqueById(albums), meta: last.albums?.meta ?? first.albums.meta } }
      : {}),
    ...(first.playlists
      ? {
          playlists: {
            data: uniqueById(playlists),
            meta: last.playlists?.meta ?? first.playlists.meta,
          },
        }
      : {}),
    providers,
    partial: pages.some((page) => page.partial),
    allProvidersFailed: pages.every((page) => page.allProvidersFailed),
    // First page wins: these describe the query itself.
    ...(first.correction ? { correction: first.correction } : {}),
    ...(first.lowConfidence ? { lowConfidence: true } : {}),
    ...(first.intent ? { intent: first.intent } : {}),
    ...(first.topResult ? { topResult: first.topResult } : {}),
    ...(first.interim ? { interim: true } : {}),
  };
}
