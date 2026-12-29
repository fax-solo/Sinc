import { useEffect, useMemo } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { normalizeText } from '@sinc/shared';
import { musicApi, type SearchResults, type SearchType } from '../../api/music';
import { getCachedSearch, setCachedSearch } from '../../api/resultCache';
import { mergeSearchPages } from './mergeSearchPages';
import { initialDataUpdatedAtFor, shouldKeepPreviousSearchResults } from './searchCachePolicy';
import { createEarlyPaint, resultsToKeep } from './searchPainting';
import { track } from '../../services/analytics/analytics';
import { MIN_QUERY_CHARS } from './searchStore';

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
    () => (ready ? getCachedSearch(normalizedKey, type, mode) : null),
    [ready, normalizedKey, type, mode]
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
        page === 1 &&
        !signal.aborted &&
        queryClient.getQueryData(queryKey) === undefined &&
        // Enter after typing: the finished live results are still on screen.
        !(
          mode === 'full' &&
          queryClient.getQueryState(['search', normalizedKey, type, 'live'])?.status === 'success'
        );
      const early = streamPartials
        ? createEarlyPaint((partial) => {
            if (signal.aborted) return;
            queryClient.setQueryData<InfiniteData<SearchResults>>(queryKey, {
              pages: [partial],
              pageParams: [1],
            });
          })
        : null;
      // Rows this very search painted early are no reason to refuse its answer.
      const existingFirstPage = streamPartials
        ? undefined
        : queryClient.getQueryData<InfiniteData<SearchResults>>(queryKey)?.pages[0];
      const fetched = await musicApi
        .search(trimmed, type, signal, {
          page,
          mode,
          ...(early ? { onPartial: early.offer, onInterim: early.offerLater } : {}),
        })
        .finally(() => early?.stop());
      // A partial refresh is not allowed to downgrade a complete page that is
      // already on screen (or cached): keep the good rows, provider failures
      // are retried on the next mount.
      const results =
        page === 1 && !signal.aborted && shouldKeepPreviousSearchResults(existingFirstPage, fetched)
          ? (existingFirstPage as SearchResults)
          : fetched;
      if (!signal.aborted && page === 1 && results === fetched) {
        setCachedSearch(normalizedKey, type, results, mode);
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
    // Complete cache entries stay fresh for five minutes; partial ones are
    // immediately stale so reopening the search refreshes them in the
    // background while the cached rows remain visible.
    initialDataUpdatedAt: initialDataUpdatedAtFor(cached),
    placeholderData: (previous, previousQuery) =>
      resultsToKeep(previous, previousQuery?.queryKey, normalizedKey, type),
    enabled: ready,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  const data = useMemo(() => mergeSearchPages(result.data?.pages ?? []), [result.data]);

  return { ...result, data };
}
