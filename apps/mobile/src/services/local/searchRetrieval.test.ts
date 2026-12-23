/**
 * Retrieval-level search benchmark.
 *
 * The ranking benchmark inserts the right answer into a small pool; this one
 * starts from mocked provider responses keyed by the query actually sent, so
 * a case can only succeed if the orchestrator retrieves the target (literal,
 * corrected, prefix...) and then ranks it. Metrics are reported for the
 * literal round (before) and the planned search (after) over the same
 * fixtures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches, PROVIDER_CACHE_TTL_MS } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { ProviderError } from '../providers/http';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import { fixtureTrack } from './searchFixtures';

type ProviderRows = {
  itunes?: CanonicalTrack[];
  deezer?: CanonicalTrack[];
  audius?: CanonicalTrack[];
};

function installTracks(respond: (query: string) => ProviderRows) {
  return {
    itunes: vi
      .spyOn(itunes, 'searchTracks')
      .mockImplementation(async (query) => respond(query).itunes ?? []),
    deezer: vi
      .spyOn(deezer, 'searchTracks')
      .mockImplementation(async (query) => respond(query).deezer ?? []),
    audius: vi
      .spyOn(audius, 'searchTracks')
      .mockImplementation(async (query) => respond(query).audius ?? []),
  };
}

function literalPool(respond: (query: string) => ProviderRows, query: string): CanonicalTrack[] {
  const rows = respond(query);
  return [...(rows.itunes ?? []), ...(rows.deezer ?? []), ...(rows.audius ?? [])];
}

interface RetrievalMetrics {
  cases: number;
  recall: number;
  mrr: number;
  top1: number;
}

function measure(rows: Array<{ ranked: string[]; expected: string[] }>): RetrievalMetrics {
  let recall = 0;
  let mrr = 0;
  let top1 = 0;
  for (const row of rows) {
    const expected = new Set(row.expected);
    const hits = row.ranked.filter((id) => expected.has(id)).length;
    if (hits > 0) recall += 1;
    const first = row.ranked.findIndex((id) => expected.has(id));
    if (first === 0) top1 += 1;
    if (first >= 0) mrr += 1 / (first + 1);
  }
  const n = rows.length || 1;
  return { cases: rows.length, recall: recall / n, mrr: mrr / n, top1: top1 / n };
}

describe('retrieval quality: planned search versus literal-only', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports retrieval metrics before and after with deterministic fixtures', async () => {
    const weeknd = fixtureTrack({
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      providers: ['itunes', 'deezer'],
      isrc: 'USUM71924612',
    });
    const mamazota = fixtureTrack({
      title: 'MamaZota',
      artist: 'Arlene MC',
      deezerRank: 672_117,
      album: 'MamaZota',
    });
    const mamasotaLiteral = fixtureTrack({
      title: 'Mamasota',
      artist: 'Pitbull',
      deezerRank: 211_691,
    });
    const arabic = fixtureTrack({ title: 'مكانك', artist: 'عمرو دياب', providers: ['deezer'] });
    const tamally = fixtureTrack({
      title: 'تملي معاك',
      artist: 'عمرو دياب',
      providers: ['deezer'],
    });
    const hotelStudio = fixtureTrack({
      title: 'Hotel California',
      artist: 'Eagles',
      providers: ['deezer'],
    });
    const hotelLive = fixtureTrack({
      title: 'Hotel California (Live)',
      artist: 'Eagles',
      providers: ['deezer'],
    });

    const cases: Array<{
      id: string;
      query: string;
      vocabulary?: string[];
      respond: (query: string) => ProviderRows;
      expected: string[];
      mode?: 'live' | 'full';
    }> = [
      {
        id: 'exact',
        query: 'Blinding Lights',
        respond: () => ({ itunes: [weeknd], deezer: [{ ...weeknd, id: 'deezer:weeknd' }] }),
        expected: [weeknd.id],
      },
      {
        id: 'misspelled',
        query: 'mamasota',
        vocabulary: ['Mamazota'],
        respond: (query) =>
          query.toLowerCase() === 'mamazota'
            ? { deezer: [mamazota] }
            : { deezer: [mamasotaLiteral] },
        expected: [mamazota.id],
      },
      {
        id: 'incomplete',
        query: 'blinding lig',
        mode: 'live',
        respond: (query) => (query === 'blinding' ? { itunes: [weeknd] } : {}),
        expected: [weeknd.id],
      },
      {
        id: 'arabic',
        query: 'مكانك',
        respond: () => ({ deezer: [arabic] }),
        expected: [arabic.id],
      },
      {
        id: 'transliteration',
        query: 'tamally maak',
        respond: () => ({ deezer: [tamally] }),
        expected: [tamally.id],
      },
      {
        id: 'artist-and-title',
        query: 'the weeknd blinding lights',
        respond: () => ({ itunes: [weeknd], deezer: [mamasotaLiteral] }),
        expected: [weeknd.id],
      },
      {
        id: 'version',
        query: 'hotel california live',
        respond: () => ({ deezer: [hotelStudio, hotelLive] }),
        expected: [hotelLive.id],
      },
    ];

    const before: Array<{ ranked: string[]; expected: string[] }> = [];
    const after: Array<{ ranked: string[]; expected: string[] }> = [];

    for (const testCase of cases) {
      installTracks(testCase.respond);
      before.push({
        ranked: literalPool(testCase.respond, testCase.query).map((track) => track.id),
        expected: testCase.expected,
      });
      const results = await searchCatalog(testCase.query, 'tracks', undefined, {
        ...(testCase.mode ? { mode: testCase.mode } : {}),
        ...(testCase.vocabulary ? { vocabulary: () => testCase.vocabulary! } : {}),
      });
      after.push({
        ranked: (results.tracks?.data ?? []).map((row) => row.track.id),
        expected: testCase.expected,
      });
      vi.restoreAllMocks();
      clearAllProviderCaches();
      resetSearchEngineState();
    }

    const beforeMetrics = measure(before);
    const afterMetrics = measure(after);
    console.log('\n========== RETRIEVAL BENCHMARK ==========');
    console.log(
      `Literal-only | recall ${beforeMetrics.recall.toFixed(3)} | MRR ${beforeMetrics.mrr.toFixed(3)} | top1 ${beforeMetrics.top1.toFixed(3)}`
    );
    console.log(
      `Planned      | recall ${afterMetrics.recall.toFixed(3)} | MRR ${afterMetrics.mrr.toFixed(3)} | top1 ${afterMetrics.top1.toFixed(3)}`
    );
    console.log('=========================================\n');

    expect(afterMetrics.recall).toBeGreaterThan(beforeMetrics.recall);
    expect(afterMetrics.recall).toBe(1);
    expect(afterMetrics.mrr).toBeGreaterThanOrEqual(0.9);
  });

  it('keeps partial results when one provider fails', async () => {
    const target = fixtureTrack({ title: 'Blinding Lights', artist: 'The Weeknd' });
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([target]);
    vi.spyOn(deezer, 'searchTracks').mockRejectedValue(
      new ProviderError('deezer down', 503, 'unavailable')
    );
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('Blinding Lights', 'tracks');

    expect(results.tracks?.data[0]?.track.id).toBe(target.id);
    expect(results.partial).toBe(true);
    expect(results.allProvidersFailed).toBe(false);
    expect(results.providers?.deezer?.status).toBe('UNAVAILABLE');
  });

  it('does not retry a rate-limited provider', async () => {
    const deezerMock = vi
      .spyOn(deezer, 'searchTracks')
      .mockRejectedValue(new ProviderError('rate limited', 429, 'rate_limited'));
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('After Dark', 'tracks');

    expect(deezerMock).toHaveBeenCalledTimes(1);
    expect(results.providers?.deezer?.status).toBe('RATE_LIMITED');
    expect(results.partial).toBe(true);
  });

  it('reports a total outage instead of an empty catalog', async () => {
    vi.spyOn(itunes, 'searchTracks').mockRejectedValue(new ProviderError('timeout', 0, 'timeout'));
    vi.spyOn(deezer, 'searchTracks').mockRejectedValue(
      new ProviderError('rate limited', 429, 'rate_limited')
    );
    vi.spyOn(audius, 'searchTracks').mockRejectedValue(
      new ProviderError('auth', 401, 'auth_required')
    );

    const results = await searchCatalog('After Dark', 'tracks');

    expect(results.allProvidersFailed).toBe(true);
    expect(results.tracks?.data).toEqual([]);
  });

  it('merges duplicate provider rows and keeps every provider reference', async () => {
    const itunesRow = fixtureTrack({
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      providers: ['itunes'],
      isrc: 'USUM71924612',
    });
    const deezerRow = {
      ...fixtureTrack({
        title: 'Blinding Lights',
        artist: 'The Weeknd',
        providers: ['deezer'],
        isrc: 'USUM71924612',
      }),
      id: 'deezer:duplicate',
    };
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([itunesRow]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([deezerRow]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('Blinding Lights', 'tracks');
    const rows = results.tracks?.data ?? [];

    expect(rows).toHaveLength(1);
    expect(rows[0]?.track.providerIds.itunes).toBeDefined();
    expect(rows[0]?.track.providerIds.deezer).toBeDefined();
  });

  it('keeps stable ordering when providers answer out of order', async () => {
    const target = fixtureTrack({ title: 'After Dark', artist: 'Mr.Kitty', providers: ['itunes'] });
    const other = fixtureTrack({ title: 'After Dark', artist: 'Mr.Kitty', providers: ['deezer'] });

    let releaseItunes!: (rows: CanonicalTrack[]) => void;
    const itunesGate = new Promise<CanonicalTrack[]>((resolve) => {
      releaseItunes = resolve;
    });
    vi.spyOn(itunes, 'searchTracks').mockImplementation(() => itunesGate);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([other]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const pending = searchCatalog('After Dark', 'tracks');
    await Promise.resolve();
    releaseItunes([target]);
    const first = await pending;

    clearAllProviderCaches();
    resetSearchEngineState();
    vi.restoreAllMocks();

    let releaseDeezer!: (rows: CanonicalTrack[]) => void;
    const deezerGate = new Promise<CanonicalTrack[]>((resolve) => {
      releaseDeezer = resolve;
    });
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([target]);
    vi.spyOn(deezer, 'searchTracks').mockImplementation(() => deezerGate);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const secondPending = searchCatalog('After Dark', 'tracks');
    await Promise.resolve();
    releaseDeezer([other]);
    const second = await secondPending;

    expect(first.tracks?.data.map((row) => row.track.id)).toEqual(
      second.tracks?.data.map((row) => row.track.id)
    );
  });

  it('never lets an older query overwrite a newer one', async () => {
    const oldTrack = fixtureTrack({ title: 'Old Result', artist: 'Old Artist' });
    const newTrack = fixtureTrack({ title: 'New Result', artist: 'New Artist' });

    let releaseOld!: (rows: CanonicalTrack[]) => void;
    const oldGate = new Promise<CanonicalTrack[]>((resolve) => {
      releaseOld = resolve;
    });
    const itunesMock = vi
      .spyOn(itunes, 'searchTracks')
      .mockImplementation((query) => (query === 'old' ? oldGate : Promise.resolve([newTrack])));
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const controller = new AbortController();
    const oldSearch = searchCatalog('old', 'tracks', controller.signal);
    const newSearch = searchCatalog('new', 'tracks');

    controller.abort();
    await expect(oldSearch).resolves.toEqual({});
    const newest = await newSearch;
    releaseOld([oldTrack]);

    expect(newest.tracks?.data[0]?.track.id).toBe(newTrack.id);
    expect(itunesMock).toHaveBeenCalled();
  });

  it('expires cached provider pages after their TTL', async () => {
    const target = fixtureTrack({ title: 'After Dark', artist: 'Mr.Kitty' });
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue([target]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    await searchCatalog('After Dark', 'tracks');
    now += PROVIDER_CACHE_TTL_MS.itunes + 1;
    await searchCatalog('After Dark', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(2);
  });
});
