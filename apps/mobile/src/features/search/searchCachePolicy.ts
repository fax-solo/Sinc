/**
 * Freshness policy for the disk-backed search cache.
 *
 * A cached page is only "fresh" when it is complete: every requested provider
 * answered. Partial pages stay readable so the UI (and offline use) keeps the
 * useful rows, but they are immediately stale and must be refreshed in the
 * background. Keeping the policy pure makes it testable without a renderer.
 */
import type { SearchResults } from '../../api/music';
import type { CacheEntry } from '../../api/resultCache';

const SEARCH_CATEGORIES = ['tracks', 'artists', 'albums', 'playlists'] as const;

/** No provider failed and none is missing: the page is a full answer. */
export function isCompleteSearchResults(results: SearchResults | undefined): boolean {
  if (!results) return false;
  if (results.partial || results.allProvidersFailed) return false;
  return true;
}

/**
 * Timestamp react-query uses to decide staleness for `initialData`.
 * A complete entry keeps its real age (5 minute stale time); a partial entry
 * reports `0`, so it renders immediately but is refetched in the background.
 */
export function initialDataUpdatedAtFor(
  entry: CacheEntry<SearchResults> | null
): number | undefined {
  if (!entry) return undefined;
  return isCompleteSearchResults(entry.data) ? entry.at : 0;
}

export function countSearchRows(results: SearchResults | undefined): number {
  if (!results) return 0;
  return SEARCH_CATEGORIES.reduce(
    (total, category) => total + (results[category]?.data.length ?? 0),
    0
  );
}

/**
 * True when a background refresh came back partial and would drop rows the
 * previous page already had. The caller then keeps the previous page instead
 * of replacing good results with thinner partial data. Per category: a
 * refresh that loses artists but gains tracks is still a downgrade.
 */
export function shouldKeepPreviousSearchResults(
  previous: SearchResults | undefined,
  next: SearchResults
): boolean {
  if (!previous) return false;
  // A total outage carries no evidence that the previous rows are wrong: keep
  // them on screen (they remain cached) instead of blanking the search.
  if (next.allProvidersFailed) return countSearchRows(previous) > 0;
  if (!next.partial) return false;
  return SEARCH_CATEGORIES.some(
    (category) => (next[category]?.data.length ?? 0) < (previous[category]?.data.length ?? 0)
  );
}
