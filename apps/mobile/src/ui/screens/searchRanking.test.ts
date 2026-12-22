import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { rankSearchTracks } from './searchRanking';

function track(id: string, title: string, artist: string): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: `a-${artist}`, name: artist, providerIds: {}, genres: [] }],
    durationMs: 200_000,
    providerIds: {},
    explicit: false,
  };
}

const signals = (overrides: Record<string, unknown> = {}) => ({
  enabled: true,
  ...overrides,
});

describe('rankSearchTracks', () => {
  it('keeps an exact match ahead of a popular unrelated track', () => {
    const result = rankSearchTracks(
      [track('2', 'Zzz', 'Famous'), track('1', 'After Dark', 'Mr.Kitty')],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']) }),
      true
    );
    expect(result.top?.track.id).toBe('1');
  });

  it('never lets a favorite partial match displace an exact match', () => {
    const result = rankSearchTracks(
      [track('1', 'After Dark', 'Mr.Kitty'), track('2', 'After Midnight', 'Mr.Kitty')],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']) }),
      true
    );
    expect(result.top?.track.id).toBe('1');
  });

  it('boosts a relevant favorite in the unified order', () => {
    const result = rankSearchTracks(
      [track('1', 'After Dark', 'Mr.Kitty'), track('2', 'After Dark', 'Mr.Kitty')],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('2');
  });

  it('prefers a local exact match over a remote partial match', () => {
    const result = rankSearchTracks(
      [track('remote', 'After Hours', 'The Weeknd'), track('local', 'After Dark', 'Mr.Kitty')],
      'After Dark',
      signals(),
      true
    );
    expect(result.top?.track.id).toBe('local');
  });

  it('preserves input order when personalization is disabled', () => {
    const result = rankSearchTracks(
      [track('1', 'After Dark', 'Mr.Kitty'), track('2', 'After Dark', 'Mr.Kitty')],
      'After Dark',
      signals({ enabled: false, favoriteTrackIds: new Set(['2']) }),
      false
    );
    expect(result.rows.map((row) => row.track.id)).toEqual(['1', '2']);
  });

  it('does not promote a hidden favorite', () => {
    const result = rankSearchTracks(
      [track('1', 'After Dark', 'Mr.Kitty'), track('2', 'After Dark', 'Other')],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']), hiddenTrackIds: new Set(['2']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('1');
  });

  it('downranks a disliked track without removing it', () => {
    const result = rankSearchTracks(
      [track('1', 'After Dark', 'Mr.Kitty'), track('2', 'After Dark', 'Other')],
      'After Dark',
      signals({ thumbsDownTrackIds: new Set(['2']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('1');
    expect(result.rows.map((row) => row.track.id)).toContain('2');
  });
});
