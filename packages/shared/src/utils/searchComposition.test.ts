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

describe('cross-entity Top Result', () => {
  it('compares normalized confidence, not raw category scores', () => {
    // A perfect artist name (100/100) beats an exact track title (130/180)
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
});
