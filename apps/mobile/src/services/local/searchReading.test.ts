/** Searches that are not written the way a catalog writes them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import { fixtureTrack } from './searchFixtures';

type Song = [title: string, artist: string, rank: number];

const SONGS: Record<string, Song[]> = {
  'blinding lights lyrics': [['Blinding Lights', 'Lyrics Quintet', 40_000]],
  'blinding lights': [['Blinding Lights', 'The Weeknd', 950_000]],
  'drake songs': [['Drake Songs', 'Andy', 20_000]],
  drake: [['One Dance', 'Drake', 940_000]],
  'love song': [['Love Song', 'Sara Bareilles', 780_000]],
  love: [['Love', 'Lana Del Rey', 900_000]],
  'sad songs': [['Sad Songs', 'Somebody', 30_000]],
  'ana 3ayesh': [['Ana 3ayesh Feky', 'Cover Singer', 5_000]],
  'nour el en': [['Nour El Ein', 'Amr Diab', 642_000]],
  'ana ayesh': [['Ana Ayesh', 'Amr Diab', 355_000]],
};
const ARTISTS: Record<string, Array<[name: string, fans: number]>> = {
  drake: [['Drake', 24_000_000]],
  sad: [['Sad', 90]],
};

let asked: string[] = [];

beforeEach(() => {
  clearAllProviderCaches();
  resetSearchEngineState();
  asked = [];
  vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
  vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
  vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
  vi.spyOn(deezer, 'searchTracks').mockImplementation(async (query): Promise<CanonicalTrack[]> => {
    asked.push(query);
    return (SONGS[query.toLowerCase()] ?? []).map(([title, artist, deezerRank]) =>
      fixtureTrack({ title, artist, providers: ['deezer'], deezerRank })
    );
  });
  vi.spyOn(deezer, 'searchArtists').mockImplementation(async (query) =>
    (ARTISTS[query.toLowerCase()] ?? []).map(([name, fans]): CanonicalArtist => ({
      id: `deezer:${name}`,
      name,
      providerIds: { deezer: name },
      genres: [],
      providerMetadata: { deezerFans: fans },
    }))
  );
});
afterEach(() => vi.restoreAllMocks());

async function search(query: string) {
  const { topResult, tracks } = await searchCatalog(query, 'all', undefined, { mode: 'live' });
  const first = tracks?.data[0]?.track;
  return {
    top: `${topResult?.type}: ${topResult?.title}`,
    song: `${first?.title} — ${first?.artists[0]?.name}`,
  };
}

describe('what a search means', () => {
  it('"lyrics" is not part of the title, and is never asked for', async () => {
    expect((await search('blinding lights lyrics')).song).toBe('Blinding Lights — The Weeknd');
    expect(asked).not.toContain('blinding lights lyrics');
  });

  it('"drake songs" leads to Drake, not to a song called that', async () => {
    expect((await search('drake songs')).top).toBe('artist: Drake');
  });

  it('a known title with such a word stays a title', async () => {
    expect((await search('love song')).song).toBe('Love Song — Sara Bareilles');
  });

  it('an unknown band does not take over "sad songs"', async () => {
    expect((await search('sad songs')).song).toBe('Sad Songs — Somebody');
  });

  it('reads Arabic typed with digits', async () => {
    expect((await search('ana 3ayesh')).song).toBe('Ana Ayesh — Amr Diab');
  });

  it('a corrected spelling is announced next to the words as typed', async () => {
    const { correction } = await searchCatalog('nour el 3en', 'all', undefined, { mode: 'live' });
    expect(correction).toEqual({ original: 'nour el 3en', corrected: 'Nour El Ein' });
  });

  it('a plain search asks nothing extra', async () => {
    await search('blinding lights');
    expect(asked).toEqual(['blinding lights']);
  });
});

describe('unfinished answers', () => {
  it('are handed over unranked, and rank to what is known by then', async () => {
    const offered: Array<() => unknown> = [];
    const painted = vi.fn();
    await searchCatalog('blinding lights', 'all', undefined, {
      mode: 'live',
      onPartial: painted,
      onInterim: (rank) => offered.push(rank),
    });
    expect(offered.length).toBeGreaterThan(0);
    expect(painted.mock.calls.every(([partial]) => !partial.interim)).toBe(true);
    expect(offered.at(-1)?.()).toMatchObject({
      interim: true,
      topResult: { title: 'Blinding Lights' },
    });
  });
});
