import { describe, expect, it } from 'vitest';
import { selectTopResult, type TopResultCandidate } from './searchComposition.js';

const track = (score: number): TopResultCandidate => ({
  type: 'track',
  id: 't1',
  title: 'After Dark',
  score,
});
const artist = (score: number): TopResultCandidate => ({
  type: 'artist',
  id: 'a1',
  title: 'Mr.Kitty',
  score,
});
const album = (score: number): TopResultCandidate => ({
  type: 'album',
  id: 'al1',
  title: 'After Dark',
  score,
});
const playlist = (score: number): TopResultCandidate => ({
  type: 'playlist',
  id: 'p1',
  title: 'After Dark',
  score,
});

describe('cross-entity Top Result', () => {
  it('compares normalized confidence, not raw category scores', () => {
    // A perfect artist name (100/100) beats an exact track title (130/130)
    // when the query is an artist.
    const result = selectTopResult([track(130), artist(100)], 'artist');
    expect(result?.type).toBe('artist');
  });

  it('prefers the track for a track intent when both are perfect', () => {
    const result = selectTopResult([track(315), album(100)], 'track');
    expect(result?.type).toBe('track');
  });

  it('does not force a winner when evidence is weak or close', () => {
    expect(selectTopResult([track(30), artist(20)], 'mixed')).toBeNull();
    expect(selectTopResult([], 'track')).toBeNull();
  });

  it('is deterministic for equal confidence', () => {
    const first = selectTopResult([artist(100), album(60)], 'mixed');
    const second = selectTopResult([album(60), artist(100)], 'mixed');
    expect(first?.type).toBe('artist');
    expect(first).toEqual(second);
  });

  it('keeps an exact artist ahead of an unrelated oversized track score', () => {
    const result = selectTopResult([track(400), artist(100)], 'artist');
    expect(result?.type).toBe('artist');
    expect(result?.confidence).toBeLessThanOrEqual(1);
  });

  it('keeps an exact album ahead of an unrelated oversized track score', () => {
    const result = selectTopResult([track(400), album(100)], 'album');
    expect(result?.type).toBe('album');
  });

  it('keeps an exact track ahead of a popular artist for track intent', () => {
    const result = selectTopResult([track(130), { ...artist(100), id: 'a-popular' }], 'track');
    expect(result?.type).toBe('track');
  });

  it('returns no winner for equally perfect mixed-intent candidates', () => {
    expect(selectTopResult([track(130), artist(100)], 'mixed')).toBeNull();
  });

  it('never lets a huge raw score escape the 0..1 confidence range', () => {
    const result = selectTopResult([track(1_000_000), playlist(120)], 'playlist');
    expect(result?.type).toBe('playlist');
    expect(result?.confidence).toBeGreaterThanOrEqual(0);
    expect(result?.confidence).toBeLessThanOrEqual(1);
  });

  it('does not force the requested category when its relevance is weak', () => {
    const result = selectTopResult([track(10), artist(100)], 'track');
    expect(result?.type).toBe('artist');
  });
});

describe('selectTopResult with popularity', () => {
  it('prefers a famous unfinished name over an unknown complete one', () => {
    const top = selectTopResult([
      { type: 'track', id: 't', title: 'Ade', score: 130, prominence: 0.1 },
      { type: 'artist', id: 'a', title: 'Adele', score: 85, relevance: 0.9, prominence: 0.95 },
    ]);
    expect(top?.title).toBe('Adele');
  });

  it('decides between two close candidates when both popularities are known', () => {
    const candidates = [
      { type: 'track' as const, id: 't', title: 'Halo', score: 130, prominence: 0.9 },
      { type: 'artist' as const, id: 'a', title: 'Halo', score: 100, prominence: 0.85 },
    ];
    expect(selectTopResult(candidates)?.type).toBe('track');
    expect(selectTopResult(candidates.map(({ prominence: _p, ...rest }) => rest))).toBeNull();
  });
});
