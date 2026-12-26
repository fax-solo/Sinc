/** Searches that name a version or a guest lead to that version of the hit. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import { fixtureTrack } from './searchFixtures';

type Row = [title: string, artist: string, deezerRank?: number];

/** What Deezer answered on 2026-12-26, shortened. */
const DEEZER: Record<string, Row[]> = {
  'embrace it remix': [
    ['make a run for it (dreamweaver remix) [critical embrace]', 'buurglar', 10079],
    ['embrace it (my pussy) (Remix)', 'The rats knees', 100000],
    ['Embrace It (Club Remix)', 'Jessica Corren', 100000],
    ['Embrace It (feat. Sexyy Red, Flo Milli) (Remix)', 'Ndotz', 371109],
    ['Embrace It', 'Ndotz', 637847],
    ['Pump It', 'The Black Eyed Peas', 921100],
  ],
  'embrace it': [
    ['Embrace It', 'Ndotz', 637847],
    ['Embrace It (feat. Sexyy Red, Flo Milli) (Remix)', 'Ndotz', 371109],
    ['embrace it (sped up)', 'BbyGirl', 290304],
    ['EMBRACE IT', 'Armanii', 200090],
  ],
  'embrace it sexyy red': [['Get It Sexyy', 'Sexyy Red', 540000]],
  'savage remix': [
    ['Savage (Remix)', 'Statle', 180000],
    ['Pull Up On You (Remix)', 'K-Savage', 190000],
  ],
  savage: [
    ['Savage', 'Megan Thee Stallion', 560000],
    ['Savage Remix (feat. Beyoncé)', 'Megan Thee Stallion', 610000],
  ],
  'say so remix': [['Say So (Remix)', 'Willie Will', 180000]],
  'say so': [
    ['Say So', 'Doja Cat', 860000],
    ['Say So (feat. Nicki Minaj)', 'Doja Cat', 600000],
  ],
};
const ITUNES: Record<string, Row[]> = {
  'embrace it remix': [
    ['Embrace It', 'Ndotz'],
    ['Embrace It Remix', 'NepoCute'],
  ],
};

const codes = new Map<string, string>();
const isrcOf = (recording: string): string => {
  const code = codes.get(recording) ?? `USTST26${String(codes.size).padStart(5, '0')}`;
  codes.set(recording, code);
  return code;
};

const songs = (provider: 'deezer' | 'itunes', pages: Record<string, Row[]>) => async (q: string) =>
  (pages[q] ?? []).map(([title, artist, deezerRank]): CanonicalTrack =>
    fixtureTrack({
      title,
      artist,
      providers: [provider],
      // Deezer lists each recording with its own code.
      ...(provider === 'deezer' ? { isrc: isrcOf(`${title}|${artist}`) } : {}),
      ...(deezerRank ? { deezerRank } : {}),
    })
  );

async function first(query: string): Promise<string> {
  const { tracks, topResult } = await searchCatalog(query, 'all', undefined, { mode: 'live' });
  const track = tracks?.data[0]?.track;
  expect(topResult?.id).toBe(track?.id);
  return `${track?.title} by ${track?.artists[0]?.name}`;
}

describe('versions and guests', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
    vi.spyOn(deezer, 'searchTracks').mockImplementation(songs('deezer', DEEZER));
    vi.spyOn(itunes, 'searchTracks').mockImplementation(songs('itunes', ITUNES));
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['embrace it remix', 'Embrace It (feat. Sexyy Red, Flo Milli) (Remix) by Ndotz'],
    ['"embrace it" remix', 'Embrace It (feat. Sexyy Red, Flo Milli) (Remix) by Ndotz'],
    ['embrace it', 'Embrace It by Ndotz'],
    // No catalog finds these by the words typed, only by the song's own name.
    ['embrace it sexyy red', 'Embrace It (feat. Sexyy Red, Flo Milli) (Remix) by Ndotz'],
    ['savage remix', 'Savage Remix (feat. Beyoncé) by Megan Thee Stallion'],
    // Released without the word "remix".
    ['say so remix', 'Say So (feat. Nicki Minaj) by Doja Cat'],
  ])('%s', async (query, expected) => {
    expect(await first(query)).toBe(expected);
  });

  it('keeps the original in the list of its remixes', async () => {
    const { tracks } = await searchCatalog('embrace it remix', 'tracks');
    expect(
      tracks?.data.map((row) => `${row.track.title} by ${row.track.artists[0]?.name}`)
    ).toContain('Embrace It by Ndotz');
  });
});
