import { describe, expect, it } from 'vitest';
import { mergeSearchPages } from './mergeSearchPages';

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

function artist(id: string) {
  return { id, name: id, providerIds: { deezer: id }, genres: [] };
}

function meta(page: number, total: number, hasMore: boolean) {
  return { page, limit: 25, total, totalPages: hasMore ? page + 1 : page, hasMore };
}

describe('mergeSearchPages', () => {
  it('returns undefined when there are no pages', () => {
    expect(mergeSearchPages([])).toBeUndefined();
  });

  it('deduplicates rows across pages', () => {
    const merged = mergeSearchPages([
      {
        tracks: { data: [trackRow('same'), trackRow('first')], meta: meta(1, 2, true) },
        artists: { data: [artist('a1')], meta: meta(1, 1, true) },
      },
      {
        tracks: { data: [trackRow('same'), trackRow('second')], meta: meta(2, 2, false) },
        artists: { data: [artist('a1'), artist('a2')], meta: meta(2, 2, false) },
      },
    ]);
    expect(merged?.tracks?.data.map((row) => row.track.id)).toEqual(['same', 'first', 'second']);
    expect(merged?.artists?.data.map((entry) => entry.id)).toEqual(['a1', 'a2']);
  });

  it('preserves query-level metadata from the first page', () => {
    const merged = mergeSearchPages([
      {
        tracks: { data: [], meta: meta(1, 0, true) },
        correction: { original: 'mamasota', corrected: 'mamazota' },
        lowConfidence: true,
      },
      {
        tracks: { data: [], meta: meta(2, 0, false) },
        correction: { original: 'page2', corrected: 'wrong' },
      },
    ]);
    expect(merged?.correction).toEqual({ original: 'mamasota', corrected: 'mamazota' });
    expect(merged?.lowConfidence).toBe(true);
  });

  it('hands the top result to the screen, also after loading another page', () => {
    const topResult = { type: 'artist' as const, id: 'a', title: 'Arlene MC', confidence: 0.9 };
    expect(mergeSearchPages([{ topResult }, {}])?.topResult).toEqual(topResult);
    expect(mergeSearchPages([{ interim: true }])?.interim).toBe(true);
    expect(mergeSearchPages([{}])?.interim).toBeUndefined();
  });

  it('aggregates provider statuses across pages', () => {
    const merged = mergeSearchPages([
      {
        providers: { itunes: { status: 'SUCCESS_WITH_RESULTS' } },
        tracks: { data: [], meta: meta(1, 0, true) },
      },
      {
        providers: { deezer: { status: 'NETWORK_ERROR' } },
        tracks: { data: [], meta: meta(2, 0, false) },
      },
    ]);
    expect(Object.keys(merged?.providers ?? {}).sort()).toEqual(['deezer', 'itunes']);
  });

  it('only reports a total outage when every page failed', () => {
    const oneFailed = mergeSearchPages([
      { allProvidersFailed: true, partial: false, tracks: { data: [], meta: meta(1, 0, true) } },
      { allProvidersFailed: false, partial: true, tracks: { data: [], meta: meta(2, 0, false) } },
    ]);
    expect(oneFailed?.allProvidersFailed).toBe(false);
    expect(oneFailed?.partial).toBe(true);

    const allFailed = mergeSearchPages([
      { allProvidersFailed: true, tracks: { data: [], meta: meta(1, 0, true) } },
      { allProvidersFailed: true, tracks: { data: [], meta: meta(2, 0, false) } },
    ]);
    expect(allFailed?.allProvidersFailed).toBe(true);
  });

  it('keeps the last page metadata for pagination', () => {
    const merged = mergeSearchPages([
      { tracks: { data: [trackRow('a')], meta: meta(1, 2, true) } },
      { tracks: { data: [trackRow('b')], meta: meta(2, 2, false) } },
    ]);
    expect(merged?.tracks?.meta.page).toBe(2);
    expect(merged?.tracks?.meta.hasMore).toBe(false);
  });
});
