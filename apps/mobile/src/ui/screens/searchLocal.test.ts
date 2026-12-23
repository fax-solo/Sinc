import { describe, expect, it } from 'vitest';
import type { CanonicalAlbum, CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import type { LocalPlaylist } from '../../services/library/libraryStore';
import {
  pickTopResult,
  searchLocalLibrary,
  splitTopResult,
  topTrackIsConsistent,
} from './searchLocal';

function track(id: string, title: string, artist: string): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: `a-${id}`, name: artist, providerIds: {}, genres: [] }],
    durationMs: 180_000,
    providerIds: { itunes: id },
    explicit: false,
  };
}

function artist(id: string, name: string): CanonicalArtist {
  return { id, name, providerIds: {}, genres: [] };
}

function album(id: string, title: string, artistName: string): CanonicalAlbum {
  return {
    id,
    title,
    artist: { id: `a-${id}`, name: artistName, providerIds: {}, genres: [] },
    trackCount: 1,
    providerIds: {},
    type: 'album',
  };
}

function playlist(id: string, name: string, tracks: CanonicalTrack[]): LocalPlaylist {
  return { id, name, tracks, createdAt: 0, updatedAt: 0 };
}

const base = {
  recentlyPlayed: [] as CanonicalTrack[],
  favorites: [] as CanonicalTrack[],
  downloadedTracks: [] as CanonicalTrack[],
  playlists: [] as LocalPlaylist[],
  artists: [] as CanonicalArtist[],
  albums: [] as CanonicalAlbum[],
};

describe('searchLocalLibrary fuzzy matching', () => {
  it('finds a track title with a typo', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'mamasota',
      favorites: [track('1', 'Mamazota', 'Artist')],
    });
    expect(result.tracks.map((entry) => entry.title)).toEqual(['Mamazota']);
  });

  it('finds a track through its artist with a typo', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'weeknd',
      recentlyPlayed: [track('1', 'Starboy', 'The Weeknd')],
    });
    expect(result.tracks).toHaveLength(1);
  });

  it('finds artists, albums and playlists with typos', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'mamazota',
      artists: [artist('ar', 'Mamazota')],
      albums: [album('al', 'Mamazota Live', 'Mamazota')],
      playlists: [playlist('pl', 'Best of Mamazota', [])],
    });
    expect(result.artists.map((entry) => entry.name)).toEqual(['Mamazota']);
    expect(result.albums.map((entry) => entry.title)).toEqual(['Mamazota Live']);
    expect(result.playlists.map((entry) => entry.name)).toEqual(['Best of Mamazota']);
  });

  it('finds a playlist through one of its tracks', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'mamazota',
      playlists: [playlist('pl', 'Road trip', [track('1', 'Mamazota', 'Artist')])],
    });
    expect(result.playlists.map((entry) => entry.name)).toEqual(['Road trip']);
  });

  it('ranks exact matches ahead of fuzzy ones', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'mamazota',
      favorites: [track('2', 'Mamacita', 'Artist'), track('1', 'Mamazota', 'Artist')],
    });
    expect(result.tracks[0]?.title).toBe('Mamazota');
  });

  it('ignores unrelated entries', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'mamazota',
      favorites: [track('1', 'Completely Different', 'Nobody')],
    });
    expect(result.tracks).toEqual([]);
  });

  it('requires at least two characters', () => {
    const result = searchLocalLibrary({
      ...base,
      query: 'm',
      favorites: [track('1', 'Mamazota', 'Artist')],
    });
    expect(result.tracks).toEqual([]);
  });
});

describe('pickTopResult', () => {
  const row = (id: string, score: number, confidence?: 'high' | 'medium' | 'low') => ({
    track: { id },
    score,
    confidence,
  });

  it('returns a clear, confident leader', () => {
    expect(pickTopResult([row('a', 160, 'high'), row('b', 100)])?.track.id).toBe('a');
  });

  it('returns null for an empty list', () => {
    expect(pickTopResult([])).toBeNull();
  });

  it('returns null when the best score is too weak', () => {
    expect(pickTopResult([row('a', 40, 'low'), row('b', 20)])).toBeNull();
  });

  it('returns null when the leader is not clearly ahead', () => {
    expect(pickTopResult([row('a', 120, 'high'), row('b', 118)])).toBeNull();
  });

  it('does not require a second row', () => {
    expect(pickTopResult([row('a', 130, 'high')])?.track.id).toBe('a');
  });

  it('never leaves the top result duplicated in the remaining list', () => {
    const rows = [row('a', 160, 'high'), row('b', 90), row('c', 40)];
    const { top, rest } = splitTopResult(rows);
    expect(top?.track.id).toBe('a');
    expect(rest.map((entry) => entry.track.id)).toEqual(['b', 'c']);
  });

  it('returns the whole list when no top result is confident enough', () => {
    const rows = [row('a', 30, 'low'), row('b', 20)];
    const { top, rest } = splitTopResult(rows);
    expect(top).toBeNull();
    expect(rest).toEqual(rows);
  });
});

describe('topTrackIsConsistent', () => {
  it('accepts the track leader when the engine made no cross-entity choice', () => {
    expect(topTrackIsConsistent(undefined, 't1')).toBe(true);
  });

  it('accepts only the exact track the engine chose', () => {
    expect(topTrackIsConsistent({ type: 'track', id: 't1' }, 't1')).toBe(true);
    expect(topTrackIsConsistent({ type: 'track', id: 't2' }, 't1')).toBe(false);
  });

  it('rejects the track card when the engine chose another entity type', () => {
    expect(topTrackIsConsistent({ type: 'artist', id: 'a1' }, 't1')).toBe(false);
    expect(topTrackIsConsistent({ type: 'album', id: 'al1' }, 't1')).toBe(false);
  });

  it('rejects a missing track id', () => {
    expect(topTrackIsConsistent(undefined, undefined)).toBe(false);
  });
});
