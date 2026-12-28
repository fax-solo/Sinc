/** One search gives one answer: no needless second round and no row twice. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalArtist, CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import { fixtureTrack } from './searchFixtures';

const song = (
  provider: 'deezer' | 'itunes',
  title: string,
  artist: string,
  isrc: string,
  extra: Partial<CanonicalTrack> = {}
): CanonicalTrack => ({
  ...fixtureTrack({ title, artist, providers: [provider], isrc }),
  id: `${provider}:${isrc}`,
  providerIds: { [provider]: isrc },
  durationMs: 175_000,
  explicit: false,
  ...extra,
});

describe('one search, one answer', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const search = (query: string) => searchCatalog(query, 'all', undefined, { mode: 'live' });

  it('does not correct a title that was found as typed', async () => {
    const weeknd = song('deezer', 'Blinding Lights', 'The Weeknd', 'USUG11904206');
    vi.mocked(deezer.searchTracks).mockResolvedValue([weeknd]);
    vi.mocked(deezer.searchArtists).mockResolvedValue([
      { id: 'deezer:9', name: 'Blinding Light', providerIds: { deezer: '9' }, genres: [] },
    ] as CanonicalArtist[]);
    const results = await search('blinding lights');
    expect(results.correction).toBeUndefined();
    expect(deezer.searchArtists).toHaveBeenCalledTimes(1);
  });

  it('guesses only when nothing matches', async () => {
    const names = ['Gang of Youths', 'State Of You'];
    vi.mocked(deezer.searchArtists).mockResolvedValue(
      names.map((name) => ({ id: `deezer:${name}`, name, providerIds: {}, genres: [] }))
    );
    const guesses = await search('shape of you');
    expect(guesses.lowConfidence).toBe(true);
    expect(guesses.artists?.data).not.toHaveLength(0);
    clearAllProviderCaches();
    vi.mocked(deezer.searchTracks).mockResolvedValue([
      song('deezer', 'Shape of You', 'Ed Sheeran', 'GBAHS1600463'),
    ]);
    const found = await search('shape of you');
    expect(found.lowConfidence).toBeUndefined();
    expect(found.artists?.data).toEqual([]);
    expect(found.topResult?.title).toBe('Shape of You');
  });

  it('lists the single and the album release of a song once', async () => {
    const by = 'Sabrina Carpenter';
    vi.mocked(itunes.searchTracks).mockResolvedValue([
      song('itunes', 'Espresso', by, 'USUM72403305', { durationMs: 175_459 }),
    ]);
    vi.mocked(deezer.searchTracks).mockResolvedValue([
      song('deezer', 'Espresso', by, 'USUM72404979'),
      song('deezer', 'Espresso', by, 'USUM72400001', { explicit: true }),
      song('deezer', 'Espresso', by, 'USUM72400002', { durationMs: 210_000 }),
      song('deezer', 'Espresso (On Vacation Version)', by, 'USUM72403875'),
    ]);
    const { tracks } = await search('espresso');
    const rows = tracks?.data.map(({ track: t }) => [t.title, t.durationMs, t.explicit]) ?? [];
    expect(rows).toHaveLength(4);
    expect(rows.filter(([title, , explicit]) => title === 'Espresso' && !explicit)).toHaveLength(2);
  });
});
