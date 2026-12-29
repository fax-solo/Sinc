import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchResults } from '../../api/music';
import { createEarlyPaint, EARLY_PAINT_MS, resultsToKeep } from './searchPainting';

const answer = (...ids: string[]): SearchResults =>
  ({
    interim: true,
    artists: { data: ids.map((id) => ({ id, name: id })), meta: {} },
  }) as unknown as SearchResults;

describe('createEarlyPaint', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stays quiet when the search finishes in time', () => {
    const paint = vi.fn();
    const early = createEarlyPaint(paint);
    early.offer(answer('a'));
    early.offer(answer('a', 'b'));
    early.stop();
    vi.advanceTimersByTime(EARLY_PAINT_MS * 2);
    expect(paint).not.toHaveBeenCalled();
  });

  it('paints a slow search once, with the most it has', () => {
    const paint = vi.fn();
    const early = createEarlyPaint(paint);
    early.offer(answer('a'));
    early.offer(answer('a', 'b'));
    vi.advanceTimersByTime(EARLY_PAINT_MS);
    early.offer(answer('a', 'b', 'c'));
    expect(paint.mock.calls).toEqual([[answer('a', 'b')]]);
  });

  it('paints the first answer that comes after the wait', () => {
    const paint = vi.fn();
    const early = createEarlyPaint(paint);
    vi.advanceTimersByTime(EARLY_PAINT_MS);
    expect(paint).not.toHaveBeenCalled();
    early.offer(answer('a'));
    expect(paint).toHaveBeenCalledTimes(1);
  });
});

describe('answers offered unranked', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('ranks only the one that is shown', () => {
    const paint = vi.fn();
    const early = createEarlyPaint(paint);
    const first = vi.fn(() => answer('a'));
    const second = vi.fn(() => answer('a', 'b'));
    early.offerLater(first);
    early.offerLater(second);
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(EARLY_PAINT_MS);
    early.offerLater(first);
    expect(first).not.toHaveBeenCalled();
    expect(paint.mock.calls).toEqual([[answer('a', 'b')]]);
  });

  it('waits for the next one when there is nothing to show yet', () => {
    const paint = vi.fn();
    const early = createEarlyPaint(paint, 0);
    vi.advanceTimersByTime(1);
    early.offerLater(() => null);
    early.offerLater(() => answer('a'));
    expect(paint).toHaveBeenCalledTimes(1);
  });
});

describe('an answer that only lacks playlists', () => {
  it('is shown at once, also after an unfinished one, but not after the end', () => {
    const paint = vi.fn();
    const early = createEarlyPaint(paint, 0);
    early.offer({ ...answer('a'), interim: undefined });
    expect(paint).toHaveBeenCalledTimes(1);
    early.stop();
    early.offer({ ...answer('b'), interim: undefined });
    expect(paint).toHaveBeenCalledTimes(1);
  });
});

describe('resultsToKeep', () => {
  const shown = { pages: [answer('a')] };
  const key = (query: string, type = 'all') => ['search', query, type, 'live'];

  it('keeps results for the same words, and while typing on or deleting', () => {
    for (const query of ['blinding', 'blinding lights', 'blin']) {
      expect(resultsToKeep(shown, key('blinding'), query, 'all')).toBe(shown);
    }
  });

  it('drops them for another search, another tab, or when there was nothing', () => {
    expect(resultsToKeep(shown, key('blinding'), 'espresso', 'all')).toBeUndefined();
    expect(resultsToKeep(shown, key('blinding'), 'blinding', 'tracks')).toBeUndefined();
    expect(
      resultsToKeep({ pages: [answer()] }, key('blinding'), 'blinding', 'all')
    ).toBeUndefined();
  });
});
