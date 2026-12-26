import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deezer, resetDeezerArtistLookups } from './deezer';

const PAGES: Record<string, unknown[]> = {
  '/search/artist': [
    { id: 1, name: 'Sherine', nb_fan: 40 },
    { id: 2, name: 'Sherine', nb_fan: 900_000 },
    { id: 3, name: 'Sherine Abdel', nb_fan: 5_000_000 },
  ],
  '/artist/2/top': [{ id: 11, title: 'Sabry Aalil', artist: { id: 2, name: 'Sherine' } }],
  '/artist/2/radio': [{ id: 12, title: 'Amarain', artist: { id: 9, name: 'Amr Diab' } }],
  '/artist/2/albums': [
    { id: 21, title: 'Old', release_date: '2010-01-01', genre_id: 12 },
    { id: 22, title: 'New', release_date: '2026-10-01', genre_id: 12 },
    { id: 23, title: 'Duet', release_date: '2015-01-01', genre_id: 132 },
  ],
};

let requested: string[] = [];
let failing = false;

describe('deezer by-artist lookups', () => {
  beforeEach(() => {
    requested = [];
    failing = false;
    resetDeezerArtistLookups();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = new URL(input);
        requested.push(url.pathname + url.search);
        const body = failing
          ? { error: { code: 800, message: 'no data' } }
          : { data: PAGES[url.pathname] ?? [] };
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('takes the songs of the best known artist with exactly that name', async () => {
    const songs = await deezer.artistTopTracks('Sherine');
    expect(songs.map((song) => song.title)).toEqual(['Sabry Aalil']);
  });

  it('never uses the broken artist:"name" search', async () => {
    await deezer.artistTopTracks('Sherine');
    await deezer.artistRadio('Sherine');
    expect(requested.join(' ')).not.toMatch(/artist(:|%3A)/i);
  });

  it('asks for the artist once for all their rails', async () => {
    await Promise.all([
      deezer.artistTopTracks('Sherine'),
      deezer.artistRadio('Sherine'),
      deezer.artistReleases('Sherine'),
      deezer.genreForArtist('Sherine'),
    ]);
    expect(requested.filter((path) => path.startsWith('/search/artist'))).toHaveLength(1);
    expect(requested.filter((path) => path.startsWith('/artist/2/albums'))).toHaveLength(1);
  });

  it('returns nothing for an artist Deezer does not have', async () => {
    expect(await deezer.artistTopTracks('Sher')).toEqual([]);
  });

  it('lists releases newest first and names the artist', async () => {
    const releases = await deezer.artistReleases('Sherine');
    expect(releases.map((album) => album.title)).toEqual(['New', 'Duet', 'Old']);
    expect(releases[0]?.artist?.name).toBe('Sherine');
  });

  it("uses the genre of most albums, so one duet does not change an artist's genre", async () => {
    expect(await deezer.genreForArtist('Sherine')).toBe(12);
  });

  it('does not remember a failed lookup', async () => {
    failing = true;
    await expect(deezer.artistTopTracks('Sherine')).rejects.toThrow();
    failing = false;
    expect(await deezer.artistTopTracks('Sherine')).toHaveLength(1);
  });
});
