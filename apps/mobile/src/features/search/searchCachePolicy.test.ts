import { describe, expect, it } from 'vitest';
import type { SearchResults } from '../../api/music';
import {
  countSearchRows,
  initialDataUpdatedAtFor,
  isCompleteSearchResults,
  shouldKeepPreviousSearchResults,
} from './searchCachePolicy';

function trackRow(id: string) {
  return {
    track: {
      id,
      title: id,
      artists: [],
      durationMs: 1,
      providerIds: { itunes: id },
      explicit: false,
    },
    score: 90,
  };
}

function results(count: number, extra: Partial<SearchResults> = {}): SearchResults {
  return {
    tracks: {
      data: Array.from({ length: count }, (_, index) => trackRow(`t-${index}`)),
      meta: { page: 1, limit: 25, total: count, totalPages: 1, hasMore: false },
    },
    ...extra,
  };
}

describe('search cache freshness policy', () => {
  it('treats complete results as fresh and partial ones as stale', () => {
    expect(isCompleteSearchResults(results(3))).toBe(true);
    expect(isCompleteSearchResults(results(3, { partial: true }))).toBe(false);
    expect(isCompleteSearchResults(results(0, { allProvidersFailed: true }))).toBe(false);
    expect(isCompleteSearchResults(undefined)).toBe(false);

    expect(initialDataUpdatedAtFor(null)).toBeUndefined();
    expect(initialDataUpdatedAtFor({ at: 1234, data: results(2) })).toBe(1234);
    // Partial entries are immediately stale so useSearch refetches them.
    expect(initialDataUpdatedAtFor({ at: 1234, data: results(2, { partial: true }) })).toBe(0);
  });

  it('counts rows across categories', () => {
    expect(countSearchRows(results(4))).toBe(4);
    expect(countSearchRows(undefined)).toBe(0);
  });

  it('keeps good results when a background refresh is weaker and partial', () => {
    const previous = results(5);
    const weaker = results(2, { partial: true });
    expect(shouldKeepPreviousSearchResults(previous, weaker)).toBe(true);
  });

  it('accepts a partial refresh that is not a downgrade', () => {
    const previous = results(2);
    const richer = results(4, { partial: true });
    expect(shouldKeepPreviousSearchResults(previous, richer)).toBe(false);
  });

  it('keeps a richer partial page over a thinner one', () => {
    expect(
      shouldKeepPreviousSearchResults(results(5, { partial: true }), results(1, { partial: true }))
    ).toBe(true);
  });

  it('accepts a complete refresh and never protects without a previous page', () => {
    expect(shouldKeepPreviousSearchResults(results(5), results(1))).toBe(false);
    expect(shouldKeepPreviousSearchResults(undefined, results(1, { partial: true }))).toBe(false);
  });

  it('keeps the on-screen rows through a total provider outage', () => {
    expect(
      shouldKeepPreviousSearchResults(results(5), results(0, { allProvidersFailed: true }))
    ).toBe(true);
    expect(
      shouldKeepPreviousSearchResults(results(0), results(0, { allProvidersFailed: true }))
    ).toBe(false);
    expect(
      shouldKeepPreviousSearchResults(undefined, results(0, { allProvidersFailed: true }))
    ).toBe(false);
  });
});
