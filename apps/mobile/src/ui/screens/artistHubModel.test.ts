import { describe, expect, it } from 'vitest';
import type {
  ArtistDetail,
  ArtistDiscography,
  ArtistStatistics,
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalTrack,
} from '@sinc/shared';
import type { SpotifyArtist } from '../../services/providers/spotifyArtist';
import type { YouTubeArtist } from '../../services/providers/ytmusicArtist';
import {
  albumSubtitle,
  albumYear,
  artistFactRows,
  artistStory,
  buildStatTiles,
  collectDiscography,
  discographyCounts,
  heroHeight,
  heroNameSize,
  isArtistFollowed,
  isLongBiography,
  latestRelease,
  longDate,
  metricLabel,
  otherAudience,
  releaseCount,
  sortDiscography,
  spotifyPane,
  trackPlayCount,
  trackPlayCountLabel,
  youtubePane,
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
    expect(heroNameSize(320)).toBe(36);
    expect(heroNameSize(390)).toBe(44);
    expect(heroNameSize(800)).toBe(56);
    expect(heroHeight(360)).toBe(280);
    expect(heroHeight(800)).toBe(400);
    expect(heroHeight(2000)).toBe(480);
  });

  it('counts the releases', () => {
    const detail = {
      artist,
      statistics: stats([]),
      discography: { albums: [album('1', 'One')], singles: [], eps: [], compilations: [] },
    } as unknown as ArtistDetail;
    expect(releaseCount(detail)).toBe(1);
  });
});

describe('audience', () => {
  const youtube = {
    url: 'https://music.youtube.com/channel/UC1',
    monthlyAudience: 273_000_000,
    subscribers: 40_500_000,
    views: 39_346_221_342,
  } as YouTubeArtist;

  it('shows the numbers of each source on their own', () => {
    const spotify = { url: 'https://open.spotify.com/artist/x', monthlyListeners: 121_485_646 };
    expect(spotifyPane(spotify as SpotifyArtist)).toMatchObject({
      source: 'Spotify',
      value: '121.5M',
      label: 'monthly listeners',
      details: [],
    });
    expect(youtubePane(youtube)).toMatchObject({
      source: 'YouTube Music',
      value: '273M',
      label: 'monthly audience',
      details: ['40.5M subscribers', '39.3B total views'],
    });
  });

  it('puts the next number first when one is missing, and shows nothing without any', () => {
    expect(youtubePane({ ...youtube, monthlyAudience: undefined })).toMatchObject({
      value: '40.5M',
      label: 'subscribers',
    });
    expect(spotifyPane({ url: 'https://open.spotify.com/artist/x' } as SpotifyArtist)).toBeNull();
    expect(youtubePane(null)).toBeNull();
  });

  it('only counts an Audius account when no other source knows the artist', () => {
    const audius = { type: 'followers', value: 451, source: 'audius', fetchedAt: '' } as const;
    const deezer = { type: 'fans', value: 14_900_000, source: 'deezer', fetchedAt: '' } as const;
    expect(otherAudience(stats([audius, deezer]))).toBe('14.9M fans on Deezer');
    expect(otherAudience(stats([audius]))).toBe('451 followers on Audius');
    expect(otherAudience(undefined)).toBe('');
  });
});

describe('facts and story', () => {
  const detail = {
    artist,
    biography: 'Canadian singer',
    statistics: stats([]),
    externalLinks: { musicbrainz: 'https://musicbrainz.org/artist/1' },
    discography: { albums: [album('1', 'One')], singles: [], eps: [], compilations: [] },
  } as unknown as ArtistDetail;
  const facts = {
    certain: true,
    born: '1990-02-16',
    activeSince: '2009-01-01',
    hometown: 'Toronto',
    country: 'Canada',
    genres: ['pop music'],
  };

  it('writes dates out, and the year alone when the day is not known', () => {
    expect(longDate('1990-02-16')).toBe('February 16, 1990');
    expect(longDate('1990-01-01')).toBe('1990');
    expect(longDate('1990')).toBe('1990');
    expect(longDate(undefined)).toBeUndefined();
  });

  it('lists what is known and leaves the rest out', () => {
    expect(artistFactRows(detail, facts, new Date(2026, 1, 15))).toEqual([
      { label: 'Born', value: 'February 16, 1990, age 35' },
      { label: 'From', value: 'Toronto, Canada' },
      { label: 'Active since', value: '2009' },
      { label: 'Genres', value: 'Pop music' },
      { label: 'Releases', value: '1' },
    ]);
    expect(artistFactRows(detail, facts, new Date(2026, 1, 16))[0].value).toContain('age 36');
    expect(artistFactRows(detail, undefined).map((row) => row.label)).toEqual([
      'Genres',
      'Releases',
    ]);
  });

  it('gives no age to somebody who died', () => {
    const rows = artistFactRows(detail, { ...facts, died: '2020-03-04' });
    expect(rows.slice(0, 2).map((row) => row.value)).toEqual([
      'February 16, 1990',
      'March 4, 2020',
    ]);
  });

  it('names the author of the story', () => {
    const spotify = { biography: 'My own words.', url: 'spotify' } as SpotifyArtist;
    const wikipedia = {
      description: 'An article.',
      descriptionSource: 'Wikipedia',
      url: 'youtube',
    } as YouTubeArtist;
    const own = { description: 'A channel.', url: 'youtube' } as YouTubeArtist;
    expect(artistStory(detail, { spotify }, wikipedia)?.source).toBe('Wikipedia, CC BY-SA');
    expect(artistStory(detail, { spotify }, own)?.text).toBe('My own words.');
    expect(artistStory(detail, {}, own)?.source).toBe('YouTube Music');
    expect(artistStory(detail, undefined, null)).toEqual({
      text: 'Canadian singer',
      source: 'MusicBrainz',
      url: 'https://musicbrainz.org/artist/1',
    });
    expect(artistStory({ ...detail, biography: undefined }, undefined, null)).toBeNull();
  });
});

describe('latest release', () => {
  const empty = { albums: [], singles: [], eps: [], compilations: [] };
  const now = new Date('2026-12-28');

  it('is the newest one that is not a compilation', () => {
    const found = latestRelease(
      {
        ...empty,
        albums: [album('a', 'Album', '2025-01-31')],
        singles: [album('s', 'Single', '2026-12-10')],
        compilations: [album('c', 'Best Of', '2026-12-20')],
      },
      now
    );
    expect(found).toMatchObject({ album: { id: 's' }, date: 'December 10, 2026', isNew: true });
  });

  it('is not called new after a month, and needs a date', () => {
    const old = { ...empty, albums: [album('a', 'Album', '2026-10-01')] };
    expect(latestRelease(old, now)?.isNew).toBe(false);
    expect(latestRelease({ ...empty, albums: [album('a', 'Album')] }, now)).toBeNull();
    expect(latestRelease(empty, now)).toBeNull();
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
