import { describe, expect, it } from 'vitest';
import type {
  ArtistDetail,
  ArtistDiscography,
  ArtistStatistics,
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalTrack,
} from '@sinc/shared';
import {
  albumSubtitle,
  albumYear,
  buildStatTiles,
  collectDiscography,
  discographyCounts,
  hasAudienceMetrics,
  heroHeight,
  heroMetaParts,
  heroNameSize,
  isArtistFollowed,
  isLongBiography,
  metricLabel,
  releaseCount,
  sortDiscography,
  trackPlayCount,
  trackPlayCountLabel,
} from './artistHubModel';

const artist: CanonicalArtist = {
  id: 'deezer:27',
  name: 'Daft Punk',
  providerIds: { deezer: '27' },
  genres: ['Electronic'],
};

function stats(metrics: ArtistStatistics['metrics']): ArtistStatistics {
  return { metrics, sourceProviders: [] };
}

function album(id: string, title: string, releaseDate?: string): CanonicalAlbum {
  return {
    id,
    title,
    artist,
    trackCount: 1,
    providerIds: {},
    type: 'album',
    ...(releaseDate ? { releaseDate } : {}),
  };
}

describe('buildStatTiles', () => {
  it('keeps provider attribution for fans and followers', () => {
    const tiles = buildStatTiles(
      stats([
        { type: 'fans', value: 4_500_000, source: 'deezer', fetchedAt: '2026-01-01' },
        { type: 'followers', value: 12_500, source: 'audius', fetchedAt: '2026-01-01' },
      ])
    );
    expect(tiles.map((t) => `${t.label}|${t.sourceLabel}|${t.value}`)).toEqual([
      'Followers|Audius|12.5K',
      'Fans|Deezer|4.5M',
    ]);
  });

  it('never turns fans or followers into monthly listeners', () => {
    const tiles = buildStatTiles(
      stats([
        { type: 'fans', value: 100, source: 'deezer', fetchedAt: '2026-01-01' },
        { type: 'followers', value: 200, source: 'audius', fetchedAt: '2026-01-01' },
      ])
    );
    expect(tiles.some((tile) => tile.label === 'Monthly listeners')).toBe(false);
  });

  it('shows monthly listeners only when that metric actually exists', () => {
    const tiles = buildStatTiles(
      stats([
        {
          type: 'monthly_listeners',
          value: 8_400_000,
          source: 'sinc',
          period: 'monthly',
          fetchedAt: '2026-01-01',
        },
      ])
    );
    expect(tiles[0]).toMatchObject({
      label: 'Monthly listeners',
      sourceLabel: 'Sinc',
      value: '8.4M',
    });
  });

  it('omits missing and invalid metrics', () => {
    expect(buildStatTiles(undefined)).toEqual([]);
    expect(
      buildStatTiles(
        stats([
          { type: 'fans', value: Number.NaN, source: 'deezer', fetchedAt: '2026-01-01' },
          { type: 'followers', value: -2, source: 'audius', fetchedAt: '2026-01-01' },
        ])
      )
    ).toEqual([]);
    expect(hasAudienceMetrics(undefined)).toBe(false);
  });

  it('keeps the same metric type from different providers distinct', () => {
    const tiles = buildStatTiles(
      stats([
        { type: 'followers', value: 5, source: 'audius', fetchedAt: '2026-01-01' },
        { type: 'followers', value: 7, source: 'sinc', fetchedAt: '2026-01-01' },
      ])
    );
    expect(tiles).toHaveLength(2);
    expect(tiles.map((t) => t.sourceLabel)).toEqual(['Audius', 'Sinc']);
  });

  it('deduplicates the same metric from the same source', () => {
    const tiles = buildStatTiles(
      stats([
        { type: 'fans', value: 10, source: 'deezer', fetchedAt: '2026-01-01' },
        { type: 'fans', value: 11, source: 'deezer', fetchedAt: '2026-01-02' },
      ])
    );
    expect(tiles).toHaveLength(1);
    expect(tiles[0]?.value).toBe('10');
  });

  it('labels metrics with their source', () => {
    expect(metricLabel({ type: 'total_listeners', source: 'lastfm' })).toBe('Listeners · Last.fm');
    expect(metricLabel({ type: 'monthly_listeners', source: 'sinc' })).toBe(
      'Monthly listeners · Sinc'
    );
  });
});

describe('biography and hero', () => {
  it('only offers expansion for genuinely long biographies', () => {
    expect(isLongBiography(undefined)).toBe(false);
    expect(isLongBiography('Short bio')).toBe(false);
    expect(isLongBiography('x'.repeat(300))).toBe(true);
  });

  it('computes responsive hero dimensions with clamps', () => {
    expect(heroNameSize(320)).toBe(28);
    expect(heroNameSize(390)).toBe(32);
    expect(heroNameSize(800)).toBe(42);
    expect(heroHeight(600)).toBeGreaterThanOrEqual(260);
    expect(heroHeight(2000)).toBeLessThanOrEqual(400);
  });

  it('builds meta parts without inventing missing values', () => {
    const detail = {
      artist,
      statistics: stats([]),
      discography: { albums: [album('1', 'One')], singles: [], eps: [], compilations: [] },
    } as unknown as ArtistDetail;
    expect(heroMetaParts(detail)).toEqual(['1 release']);
    expect(releaseCount(detail)).toBe(1);
  });
});

describe('discography', () => {
  const discography: ArtistDiscography = {
    albums: [album('a', 'Older', '1997-01-01'), album('b', 'Newer', '2005-06-01')],
    singles: [album('c', 'Single', '2001-01-01')],
    eps: [album('d', 'EP', '2010-01-01')],
    compilations: [album('e', 'Best Of', '2015-01-01')],
  };

  it('shows release type and year', () => {
    expect(albumYear(album('x', 'X', '2001-03-12'))).toBe('2001');
    expect(albumYear(album('y', 'Y'))).toBeUndefined();
    expect(albumSubtitle(album('x', 'X', '2001-03-12'))).toBe('Album · 2001');
    expect(albumSubtitle(album('y', 'Y'))).toBe('Album');
  });

  it('sorts correctly and keeps unknown dates last', () => {
    const list = [
      album('1', 'Unknown'),
      album('2', 'Old', '1990-01-01'),
      album('3', 'New', '2020-01-01'),
    ];
    expect(sortDiscography(list, 'newest').map((a) => a.title)).toEqual(['New', 'Old', 'Unknown']);
    expect(sortDiscography(list, 'oldest').map((a) => a.title)).toEqual(['Old', 'New', 'Unknown']);
    expect(sortDiscography(list, 'az').map((a) => a.title)).toEqual(['New', 'Old', 'Unknown']);
  });

  it('groups singles and EPs and deduplicates by id', () => {
    const withDuplicate: ArtistDiscography = {
      ...discography,
      singles: [...discography.singles, discography.singles[0]!],
    };
    expect(collectDiscography(withDuplicate, 'singles').map((a) => a.id)).toEqual(['c', 'd']);
    expect(discographyCounts(withDuplicate)).toEqual({
      all: 5,
      albums: 2,
      singles: 2,
      compilations: 1,
    });
  });
});

describe('tracks and follows', () => {
  const baseTrack: CanonicalTrack = {
    id: 't1',
    title: 'Song',
    artists: [artist],
    durationMs: 180000,
    providerIds: {},
    explicit: false,
  };

  it('only reports play counts from a real provider field', () => {
    expect(trackPlayCount(baseTrack)).toBeUndefined();
    expect(trackPlayCountLabel(baseTrack)).toBeUndefined();
    const audiusTrack = {
      ...baseTrack,
      providerMetadata: { audiusPlayCount: 12_500 },
    };
    expect(trackPlayCount(audiusTrack)).toBe(12_500);
    expect(trackPlayCountLabel(audiusTrack)).toBe('12.5K plays');
  });

  it('matches follows by id or normalized name', () => {
    expect(isArtistFollowed([], artist)).toBe(false);
    expect(isArtistFollowed([artist], { id: 'other', name: 'daft punk' })).toBe(true);
    expect(isArtistFollowed([artist], { id: 'deezer:27', name: 'Renamed' })).toBe(true);
    expect(isArtistFollowed([artist], undefined)).toBe(false);
  });
});
