import { describe, expect, it } from 'vitest';
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '@sinc/shared';
import {
  hasSearchFilters,
  matchesAlbumFilters,
  matchesArtistFilters,
  matchesPlaylistFilters,
  matchesTrackFilters,
  parseSearchQuery,
  providerQueryFor,
  serializeSearchQuery,
} from './searchQuery';

const artist: CanonicalArtist = {
  id: 'a1',
  name: 'Daft Punk',
  providerIds: {},
  genres: ['Electronic'],
};

const album: CanonicalAlbum = {
  id: 'al1',
  title: 'Discovery',
  artist,
  trackCount: 14,
  providerIds: {},
  type: 'album',
  releaseDate: '2001-03-12',
  year: 2001,
};

const track: CanonicalTrack = {
  id: 't1',
  title: 'One More Time',
  artists: [artist],
  album,
  durationMs: 320_000,
  providerIds: {},
  explicit: false,
  isrc: 'GBDUW0000059',
  releaseDate: '2001-03-12',
};

const playlist: CanonicalPlaylist = {
  id: 'p1',
  name: 'Discovery',
  owner: { id: 'o1', name: 'Daft Punk' },
  isCollaborative: false,
  trackCount: 14,
  providerIds: {},
  createdAt: '',
  updatedAt: '',
};

describe('parseSearchQuery', () => {
  it('keeps plain and quoted text', () => {
    expect(parseSearchQuery('one more time').text).toBe('one more time');
    expect(parseSearchQuery('"one more time"').text).toBe('one more time');
  });

  it('extracts fields with and without quotes', () => {
    const parsed = parseSearchQuery(
      'artist:"daft punk" album:discovery year:2001 isrc:gbduw0000059'
    );
    expect(parsed.artist).toBe('daft punk');
    expect(parsed.album).toBe('discovery');
    expect(parsed.year).toBe(2001);
    expect(parsed.isrc).toBe('GBDUW0000059');
    expect(parsed.text).toBe('');
  });

  it('leaves unknown fields and invalid years in the free text', () => {
    const parsed = parseSearchQuery('mood:happy year:soon around the world');
    expect(parsed.text).toBe('mood:happy year:soon around the world');
    expect(parsed.year).toBeUndefined();
  });

  it('round-trips through serialization', () => {
    const parsed = parseSearchQuery('one more time artist:daft album:discovery year:2001 isrc:ABC');
    expect(parseSearchQuery(serializeSearchQuery(parsed))).toEqual(parsed);
  });
});

describe('providerQueryFor', () => {
  it('uses free text first and falls back to the field values', () => {
    expect(providerQueryFor(parseSearchQuery('around the world artist:daft'))).toBe(
      'around the world'
    );
    expect(providerQueryFor(parseSearchQuery('artist:"daft punk" year:2001'))).toBe(
      'daft punk 2001'
    );
  });
});

describe('filter matching', () => {
  it('detects when filters are present', () => {
    expect(hasSearchFilters(parseSearchQuery('one more time'))).toBe(false);
    expect(hasSearchFilters(parseSearchQuery('artist:daft'))).toBe(true);
  });

  it('matches tracks by artist, album, year and isrc', () => {
    const query = parseSearchQuery('artist:daft album:discovery year:2001 isrc:gbduw0000059');
    expect(matchesTrackFilters(track, query)).toBe(true);

    expect(matchesTrackFilters(track, parseSearchQuery('artist:weeknd'))).toBe(false);
    expect(matchesTrackFilters(track, parseSearchQuery('album:random'))).toBe(false);
    expect(matchesTrackFilters(track, parseSearchQuery('year:1999'))).toBe(false);
    expect(matchesTrackFilters(track, parseSearchQuery('isrc:XXXXXXXXXXXX'))).toBe(false);
  });

  it('matches artists and playlists on their names', () => {
    expect(matchesArtistFilters(artist, parseSearchQuery('artist:daft'))).toBe(true);
    expect(matchesArtistFilters(artist, parseSearchQuery('artist:weeknd'))).toBe(false);
    expect(matchesPlaylistFilters(playlist, parseSearchQuery('artist:daft'))).toBe(true);
    expect(matchesPlaylistFilters(playlist, parseSearchQuery('album:discovery'))).toBe(true);
  });

  it('matches albums by year from releaseDate when no year field exists', () => {
    const withoutYear: CanonicalAlbum = { ...album, year: undefined, releaseDate: '1999-05-01' };
    expect(matchesAlbumFilters(withoutYear, parseSearchQuery('year:1999'))).toBe(true);
    expect(matchesAlbumFilters(withoutYear, parseSearchQuery('year:2001'))).toBe(false);
  });
});
