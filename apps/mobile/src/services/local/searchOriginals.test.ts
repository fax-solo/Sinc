/** Originals must rank above covers, checked against real provider answers. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeAndDedupeTracks, scoreTrack, type CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { CAPTURED_SEARCHES, type CapturedRow } from './searchCapturedPools';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import { fixtureTrack } from './searchFixtures';

type Provider = 'itunes' | 'deezer' | 'audius';

function toTracks(provider: Provider, rows: CapturedRow[]): CanonicalTrack[] {
  return rows.map(([title, artist, album, popularity]) =>
    fixtureTrack({
      title,
      artist,
      album: album || undefined,
      providers: [provider],
      ...(provider === 'deezer' && popularity ? { deezerRank: popularity } : {}),
      ...(provider === 'audius' && popularity ? { audiusPlayCount: popularity } : {}),
    })
  );
}

async function leadersFor(query: string): Promise<string[]> {
  const captured = CAPTURED_SEARCHES[query]!;
  vi.spyOn(itunes, 'searchTracks').mockResolvedValue(toTracks('itunes', captured.itunes));
  vi.spyOn(deezer, 'searchTracks').mockResolvedValue(toTracks('deezer', captured.deezer));
  vi.spyOn(audius, 'searchTracks').mockResolvedValue(toTracks('audius', captured.audius));
  const results = await searchCatalog(query, 'tracks');
  return (results.tracks?.data ?? []).map((row) => row.track.artists[0]?.name ?? '');
}

describe('originals rank above covers', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['Blinding Lights', /weeknd/i],
    ['Hello', /^adele/i],
    ['Smells Like Teen Spirit', /nirvana/i],
    ['Hells Bells', /^ac\/?dc/i],
    ['Someone Like You', /^adele/i],
    ['Bohemian Rhapsody', /^queen/i],
    ['Shape of You', /ed sheeran/i],
    ['Hotel California', /eagles/i],
    ['Halo', /beyonc/i],
    ['Toxic', /britney/i],
  ])('%s', async (query, original) => {
    expect((await leadersFor(query))[0]).toMatch(original);
  });

  it.each([['Metallica'], ['Iron Maiden']])('%s lists songs by the artist first', async (query) => {
    const leaders = (await leadersFor(query)).slice(0, 5);
    expect(leaders.every((name) => name.toLowerCase() === query.toLowerCase())).toBe(true);
  });

  it('finds the original of an Arabic query when providers store it in Latin letters', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([
      fixtureTrack({ title: 'Tamally Maak', artist: 'Amr Diab', deezerRank: 804_321 }),
      fixtureTrack({ title: 'تملي معاك', artist: 'Cover Singer', deezerRank: 140_304 }),
    ]);

    const results = await searchCatalog('تملي معاك', 'tracks');

    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('Amr Diab');
  });

  it('gives nothing extra to an artist who only repeats the title', () => {
    const plain = scoreTrack(
      'hells bells',
      fixtureTrack({ title: 'Hells Bells', artist: 'AC/DC' })
    );
    const shared = scoreTrack(
      'blinding lights',
      fixtureTrack({ title: 'Blinding Lights', artist: 'The Northern Lights Quintet' })
    );
    expect(shared.score).toBe(plain.score);
  });

  it('keeps the first copy and the highest popularity when copies merge', () => {
    const first = fixtureTrack({ title: 'Song', artist: 'Star', deezerRank: 980_000 });
    const rerelease = fixtureTrack({ title: 'Song', artist: 'Star', deezerRank: 270_000 });

    const merged = mergeAndDedupeTracks([first, rerelease]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.providerMetadata?.deezerRank).toBe(980_000);
    expect(merged[0]?.providerIds.deezer).toBe(first.providerIds.deezer);
  });
});
