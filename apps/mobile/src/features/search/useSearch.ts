import { useEffect, useMemo } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { normalizeText } from '@sinc/shared';
import { musicApi, type SearchResults, type SearchType } from '../../api/music';
import { getCachedSearch, setCachedSearch } from '../../api/resultCache';
import { track } from '../../services/analytics/analytics';
import { MIN_QUERY_CHARS } from './searchStore';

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

/** Flattens pages into one result set while keeping ids unique. */
function mergePages(pages: SearchResults[]): SearchResults | undefined {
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
  for (const page of pages.slice(1)) {
    Object.assign(providers, page.providers ?? {});
  }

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
  };
}

export function useSearch(
  query: string,
  type: SearchType,
  enabled = true,
  mode: 'live' | 'full' = 'full'
) {
  const trimmed = query.trim();
  const ready = enabled && trimmed.length >= MIN_QUERY_CHARS;
  const normalizedKey = normalizeText(trimmed) || trimmed.toLowerCase();
  // Read the disk cache once per query, never on every keystroke render: the
  // entry is only needed as initialData when this query mounts.
  const cached = useMemo(
    () => (ready ? getCachedSearch(normalizedKey, type) : null),
    [ready, normalizedKey, type]
  );
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ['search', normalizedKey, type, mode],
    [normalizedKey, type, mode]
  );

  // Typing a new query supersedes the previous one. Cancelling aborts its
  // signal, so the newest search is not stuck behind older provider waits.
  useEffect(() => {
    return () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
    };
  }, [queryClient, queryKey]);

  const result = useInfiniteQuery<SearchResults>({
    queryKey,
    queryFn: async ({ signal, pageParam }) => {
      const page = typeof pageParam === 'number' ? pageParam : 1;
      // Stream partial provider results only for the first page of a query
      // with nothing cached; a background refresh must not replace good data
      // with a thinner partial.
      const streamPartials =
        page === 1 && !signal.aborted && queryClient.getQueryData(queryKey) === undefined;
      const results = await musicApi.search(trimmed, type, signal, {
        page,
        mode,
        ...(streamPartials
          ? {
              onPartial: (partial: SearchResults) => {
                if (signal.aborted) return;
                queryClient.setQueryData<InfiniteData<SearchResults>>(queryKey, {
                  pages: [partial],
                  pageParams: [1],
                });
              },
            }
          : {}),
      });
      if (!signal.aborted && page === 1) {
        setCachedSearch(normalizedKey, type, results);
      }
      const total =
        (results.tracks?.data.length ?? 0) +
        (results.artists?.data.length ?? 0) +
        (results.albums?.data.length ?? 0) +
        (results.playlists?.data.length ?? 0);
      track('search:success', undefined, { type, results: total, page });
      return results;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const metas = [
        lastPage.tracks?.meta,
        lastPage.artists?.meta,
        lastPage.albums?.meta,
        lastPage.playlists?.meta,
      ];
      const nextPage = metas.find((meta) => meta?.hasMore)?.page;
      return nextPage !== undefined ? nextPage + 1 : undefined;
    },
    initialData: cached ? { pages: [cached.data], pageParams: [1] } : undefined,
    initialDataUpdatedAt: cached?.at,
    enabled: ready,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const data = useMemo(() => mergePages(result.data?.pages ?? []), [result.data]);

  return { ...result, data };
}
