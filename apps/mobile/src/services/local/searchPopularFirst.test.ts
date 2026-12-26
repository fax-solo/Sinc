/** A few typed letters must lead to the famous artist or song. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { TYPED_SEARCHES, type TypedSongRow } from './searchCapturedTyping';
import { resetSearchEngineState, searchCatalog, type SearchTaste } from './searchEngine';
import { fixtureTrack } from './searchFixtures';
import type { SearchResults } from './searchTypes';

type Provider = 'itunes' | 'deezer' | 'audius';

function toSongs(provider: Provider, rows: TypedSongRow[]): CanonicalTrack[] {
  return rows.map(([title, artist, popularity]) =>
    fixtureTrack({
      title,
      artist,
      providers: [provider],
      ...(provider === 'deezer' && popularity ? { deezerRank: popularity } : {}),
      ...(provider === 'audius' && popularity ? { audiusPlayCount: popularity } : {}),
    })
  );
}

/** Answers every query from the captured pages; unknown queries find nothing. */
function mockProviders(): void {
  const songs = (provider: Provider) => async (query: string) =>
    toSongs(provider, TYPED_SEARCHES[query]?.[provider] ?? []);
  vi.spyOn(itunes, 'searchTracks').mockImplementation(songs('itunes'));
  vi.spyOn(deezer, 'searchTracks').mockImplementation(songs('deezer'));
  vi.spyOn(audius, 'searchTracks').mockImplementation(songs('audius'));
  vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
  vi.spyOn(deezer, 'searchArtists').mockImplementation(async (query) =>
    (TYPED_SEARCHES[query]?.artists ?? []).map(([name, fans], index): CanonicalArtist => ({
      id: `deezer:${query}-${index}`,
      name,
      providerIds: { deezer: `${query}-${index}` },
      genres: [],
      providerMetadata: { deezerFans: fans },
    }))
  );
}

async function topFor(query: string, taste?: SearchTaste): Promise<string> {
  const { topResult } = await searchCatalog(query, 'all', undefined, { mode: 'live', taste });
  return `${topResult?.type}: ${topResult?.title}`;
}

const ARLENE_FAN: SearchTaste = {
  of: (name) => (name === 'Arlene MC' ? 0.5 : 0),
  artists: [{ id: 'deezer:arlene', name: 'Arlene MC', providerIds: {}, genres: [] }],
};

describe('popular first while typing', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
    mockProviders();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['arlena', 'Arlene MC'],
    ['bill', 'Billie Eilish'],
    ['drak', 'Drake'],
    ['kend', 'Kendrick Lamar'],
    ['week', 'The Weeknd'],
    ['cold', 'Coldplay'],
    ['emin', 'Eminem'],
    ['bad b', 'Bad Bunny'],
    ['amr d', 'Amr Diab'],
    ['ade', 'Adele'],
    ['beyon', 'Beyoncé'],
    ['olivia', 'Olivia Rodrigo'],
    ['queen', 'Queen'],
  ])('"%s" leads to the artist %s', async (query, artist) => {
    expect(await topFor(query)).toBe(`artist: ${artist}`);
  });

  it.each([
    ['blind', /^Blinding Lights/],
    ['shape o', /^Shape of You/],
    ['bohem', /^Bohemian Rhapsody/],
    ['mamaz', /^mamazota/i],
    ['halo', /^Halo/],
    ['smells l', /^Smells Like Teen Spirit/],
    ['perfec', /^Perfect/],
    ['hotel c', /^Hotel California/],
    ['take on', /^Take on me/i],
  ])('"%s" leads to the song', async (query, title) => {
    const [type, name] = (await topFor(query)).split(': ');
    expect(type).toBe('track');
    expect(name).toMatch(title);
  });

  it('a finished title beats longer titles that begin with it', async () => {
    expect((await topFor('stay')).toLowerCase()).toMatch(/^track: stay\b(?!in)/);
  });

  it.each([
    ['emenem', 'Eminem'],
    ['rihana', 'Rihanna'],
  ])('a misspelled "%s" still leads to %s, not to the unknown namesake', async (query, artist) => {
    expect(await topFor(query)).toBe(`artist: ${artist}`);
  });

  it("puts the listener's own artist before a bigger one with the same name", async () => {
    expect(await topFor('arlene', ARLENE_FAN)).toBe('artist: Arlene MC');
  });

  it("offers the listener's own artist even when no provider returns them", async () => {
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]);
    const results = await searchCatalog('arlen', 'artists', undefined, {
      mode: 'live',
      taste: ARLENE_FAN,
    });
    expect(results.artists?.data[0]?.name).toBe('Arlene MC');
  });

  it('does not let taste push an unrelated artist into the results', async () => {
    const results = await searchCatalog('drak', 'all', undefined, {
      mode: 'live',
      taste: ARLENE_FAN,
    });
    expect(results.artists?.data.map((artist) => artist.name)).not.toContain('Arlene MC');
  });

  it('names the top result as soon as Deezer answered, without waiting for iTunes', async () => {
    vi.spyOn(itunes, 'searchTracks').mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 40))
    );
    const partials: SearchResults[] = [];
    const final = await searchCatalog('drak', 'all', undefined, {
      mode: 'live',
      onPartial: (partial) => partials.push(partial),
    });
    expect(partials.every((partial) => partial.interim)).toBe(true);
    expect(partials.at(-1)?.topResult?.title).toBe('Drake');
    expect(partials.some((partial) => partial.topResult && !partial.artists)).toBe(false);
    expect(final.interim).toBeUndefined();
  });

  it('does not "correct" a word that is only unfinished', async () => {
    for (const query of ['bohem', 'beyon', 'shape o']) {
      const results = await searchCatalog(query, 'all', undefined, { mode: 'live' });
      expect(results.correction).toBeUndefined();
    }
  });
});
