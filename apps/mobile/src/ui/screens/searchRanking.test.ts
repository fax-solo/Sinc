import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { rankSearchTracks, type RankableSearchTrack } from './searchRanking';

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

const entry = (item: CanonicalTrack): RankableSearchTrack => ({ track: item });

const signals = (overrides: Record<string, unknown> = {}) => ({
  enabled: true,
  ...overrides,
});

describe('rankSearchTracks', () => {
  it('keeps an exact match ahead of a popular unrelated track', () => {
    const result = rankSearchTracks(
      [entry(track('2', 'Zzz', 'Famous')), entry(track('1', 'After Dark', 'Mr.Kitty'))],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']) }),
      true
    );
    expect(result.top?.track.id).toBe('1');
  });

  it('never lets a favorite partial match displace an exact match', () => {
    const result = rankSearchTracks(
      [
        entry(track('1', 'After Dark', 'Mr.Kitty')),
        entry(track('2', 'After Midnight', 'Mr.Kitty')),
      ],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']) }),
      true
    );
    expect(result.top?.track.id).toBe('1');
  });

  it('boosts a relevant favorite in the unified order', () => {
    const result = rankSearchTracks(
      [entry(track('1', 'After Dark', 'Mr.Kitty')), entry(track('2', 'After Dark', 'Mr.Kitty'))],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('2');
  });

  it('prefers a local exact match over a remote partial match', () => {
    const result = rankSearchTracks(
      [
        entry(track('remote', 'After Hours', 'The Weeknd')),
        entry(track('local', 'After Dark', 'Mr.Kitty')),
      ],
      'After Dark',
      signals(),
      true
    );
    expect(result.top?.track.id).toBe('local');
  });

  it('preserves input order when personalization is disabled', () => {
    const result = rankSearchTracks(
      [entry(track('1', 'After Dark', 'Mr.Kitty')), entry(track('2', 'After Dark', 'Mr.Kitty'))],
      'After Dark',
      signals({ enabled: false, favoriteTrackIds: new Set(['2']) }),
      false
    );
    expect(result.rows.map((row) => row.track.id)).toEqual(['1', '2']);
  });

  it('does not promote a hidden favorite', () => {
    const result = rankSearchTracks(
      [entry(track('1', 'After Dark', 'Mr.Kitty')), entry(track('2', 'After Dark', 'Other'))],
      'After Dark',
      signals({ favoriteTrackIds: new Set(['2']), hiddenTrackIds: new Set(['2']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('1');
  });

  it('downranks a disliked track without removing it', () => {
    const result = rankSearchTracks(
      [entry(track('1', 'After Dark', 'Mr.Kitty')), entry(track('2', 'After Dark', 'Other'))],
      'After Dark',
      signals({ thumbsDownTrackIds: new Set(['2']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('1');
    expect(result.rows.map((row) => row.track.id)).toContain('2');
  });

  it('scores a library song on the same scale as catalog rows', () => {
    // A mid-popularity catalog cover scores about 185; an exact library match
    // of a hit must not fall below it.
    const owned = {
      ...track('owned', 'Hello', 'Adele'),
      providerMetadata: { deezerRank: 896_464 },
    };
    const result = rankSearchTracks(
      [entry(owned), { track: track('cover', 'Hello', 'Cover Act'), score: 185 }],
      'hello',
      signals(),
      false
    );
    expect(result.rows[0]?.track.id).toBe('owned');
  });

  it('keeps catalog rank evidence instead of re-scoring remote rows', () => {
    // The catalog applied a supported typo correction and ranked MamaZota
    // first. Re-scoring it here against the literal query would drop it below
    // the literal "Mamasota" row; the UI must trust the catalog order.
    const result = rankSearchTracks(
      [
        {
          track: track('catalog-winner', 'MamaZota', 'Arlene MC'),
          // What the catalog gives a corrected title from a provider's top row.
          score: 240,
          confidence: 'high',
          matchReasons: ['typo_corrected_title'],
        },
        entry(track('literal-runner-up', 'Mamasota', 'Pitbull')),
      ],
      'mamasota',
      signals({ favoriteTrackIds: new Set(['literal-runner-up']) }),
      true
    );
    expect(result.rows[0]?.track.id).toBe('catalog-winner');
    expect(result.top?.track.id).toBe('catalog-winner');
  });
});
