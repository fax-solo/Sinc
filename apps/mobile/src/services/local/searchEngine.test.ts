import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches, PROVIDER_CACHE_TTL_MS } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { ProviderError } from '../providers/http';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import type { SearchResults } from './searchTypes';
import { mamasotaPool } from './searchFixtures';

function track(
  id: string,
  provider: 'itunes' | 'deezer' | 'audius',
  title = 'After Dark'
): CanonicalTrack {
  return {
    id: `${provider}:${id}`,
    title,
    artists: [{ id: `${provider}:a`, name: 'Mr.Kitty', providerIds: {}, genres: [] }],
    durationMs: 259_000,
    providerIds: { [provider]: id },
    explicit: false,
  };
}

function mockAllTracks() {
  return {
    itunesMock: vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('1', 'itunes')]),
    deezerMock: vi.spyOn(deezer, 'searchTracks').mockResolvedValue([track('2', 'deezer')]),
    audiusMock: vi.spyOn(audius, 'searchTracks').mockResolvedValue([track('3', 'audius')]),
  };
}

describe('searchEngine', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reports partial results when one provider fails', async () => {
    const { deezerMock } = mockAllTracks();
    deezerMock.mockRejectedValue(new ProviderError('Deezer offline', 0, 'network'));

    const results = await searchCatalog('After Dark', 'tracks');

    expect(results.tracks?.data.length).toBeGreaterThan(0);
    expect(results.partial).toBe(true);
    expect(results.allProvidersFailed).toBe(false);
    expect(results.providers?.deezer?.status).toBe('NETWORK_ERROR');
    expect(results.providers?.itunes?.status).toBe('SUCCESS_WITH_RESULTS');
  });

  it('marks a total outage instead of returning an empty result set', async () => {
    const { itunesMock, deezerMock, audiusMock } = mockAllTracks();
    itunesMock.mockRejectedValue(new ProviderError('timeout', 0, 'timeout'));
    deezerMock.mockRejectedValue(new ProviderError('rate limited', 429, 'rate_limited'));
    audiusMock.mockRejectedValue(new ProviderError('auth', 401, 'auth_required'));

    const results = await searchCatalog('After Dark', 'tracks');

    expect(results.tracks?.data).toEqual([]);
    expect(results.allProvidersFailed).toBe(true);
    expect(results.partial).toBe(false);
    expect(results.providers?.itunes?.status).toBe('TIMEOUT');
    expect(results.providers?.deezer?.status).toBe('RATE_LIMITED');
    expect(results.providers?.audius?.status).toBe('AUTH_REQUIRED');
  });

  it('drops unrelated provider rows instead of filling the page', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([
      track('1', 'itunes', 'Completely Different'),
    ]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([track('2', 'deezer', 'Nothing Alike')]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('After Dark', 'tracks');

    expect(results.tracks?.data ?? []).toHaveLength(0);
  });

  it('keeps a few approximate rows and flags low confidence', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('1', 'itunes', 'After Hours')]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('After Dark', 'tracks');

    expect(results.lowConfidence).toBe(true);
    expect((results.tracks?.data ?? []).length).toBeLessThanOrEqual(3);
  });

  it('serves a repeated query from cache without calling providers again', async () => {
    const { itunesMock, deezerMock, audiusMock } = mockAllTracks();

    await searchCatalog('After Dark', 'tracks');
    await searchCatalog('After Dark', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(1);
    expect(deezerMock).toHaveBeenCalledTimes(1);
    expect(audiusMock).toHaveBeenCalledTimes(1);
  });

  it('emits ranked partials as provider groups settle', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('1', 'itunes')]);
    let releaseDeezer!: (value: CanonicalTrack[]) => void;
    const deezerGate = new Promise<CanonicalTrack[]>((resolve) => {
      releaseDeezer = resolve;
    });
    vi.spyOn(deezer, 'searchTracks').mockImplementation(() => deezerGate);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const partials: SearchResults[] = [];
    const pending = searchCatalog('After Dark', 'tracks', undefined, {
      onPartial: (partial) => partials.push(partial),
    });

    await vi.waitFor(() => expect(partials.length).toBeGreaterThan(0));
    expect(
      partials.some((partial) => partial.tracks?.data.some((row) => row.track.id === 'itunes:1'))
    ).toBe(true);

    releaseDeezer([]);
    await pending;
  });

  it('expires cached provider results after their TTL', async () => {
    const { itunesMock } = mockAllTracks();
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);

    await searchCatalog('After Dark', 'tracks');
    now += PROVIDER_CACHE_TTL_MS.itunes + 1;
    await searchCatalog('After Dark', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(2);
  });

  it('aborting one caller does not poison a concurrent caller of the same query', async () => {
    let resolveItunes: ((tracks: CanonicalTrack[]) => void) | undefined;
    const pending = new Promise<CanonicalTrack[]>((resolve) => {
      resolveItunes = resolve;
    });
    vi.spyOn(itunes, 'searchTracks').mockReturnValue(pending);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const controller = new AbortController();
    const first = searchCatalog('After Dark', 'tracks', controller.signal);
    const second = searchCatalog('After Dark', 'tracks');

    controller.abort();
    await expect(first).resolves.toEqual({});

    resolveItunes?.([track('1', 'itunes')]);
    const results = await second;
    expect(results.tracks?.data[0]?.track.title).toBe('After Dark');
  });

  it('requests the next provider page with a non-overlapping offset', async () => {
    const { itunesMock } = mockAllTracks();
    await searchCatalog('After Dark', 'tracks', undefined, { page: 2, limit: 10 });
    expect(itunesMock).toHaveBeenCalledWith(
      'After Dark',
      25,
      expect.objectContaining({ offset: 25 })
    );
  });

  it('ranks a provider typo result by local fuzzy relevance', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([
      track('other', 'itunes', 'Something Else'),
      track('mamazota', 'itunes', 'Mamazota'),
    ]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('mamasota', 'tracks');
    expect(results.tracks?.data[0]?.track.title).toBe('Mamazota');
  });

  it('retries once with a corrected query when literal provider results are empty', async () => {
    const itunesMock = vi
      .spyOn(itunes, 'searchTracks')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([track('mamazota', 'itunes', 'Mamazota')]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('mamasota', 'tracks', undefined, {
      vocabulary: () => ['mamazota'],
    });

    expect(itunesMock).toHaveBeenCalledTimes(2);
    expect(itunesMock.mock.calls[1]?.[0]).toBe('mamazota');
    expect(results.tracks?.data[0]?.track.title).toBe('Mamazota');
    expect(results.correction).toEqual({ original: 'mamasota', corrected: 'mamazota' });
  });

  it('skips the speculative fallback when a provider failed', async () => {
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockRejectedValue(
      new ProviderError('down', 503, 'unavailable')
    );
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('After Dark Extra', 'tracks');

    // Deezer failed: it might have had the only results, so guessing a second
    // query would only add latency.
    expect(itunesMock).toHaveBeenCalledTimes(1);
    expect(results.partial).toBe(true);
  });

  it('uses the structured half of an empty Artist - Title query', async () => {
    const itunesMock = vi
      .spyOn(itunes, 'searchTracks')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([track('1', 'itunes', 'After Dark')]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    await searchCatalog('After Dark - Mr.Kitty', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(2);
    expect(itunesMock.mock.calls[1]?.[0]).toBe('after dark');
  });

  it('does not repeat the fallback query on later pages', async () => {
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    await searchCatalog('After Dark Extra', 'tracks', undefined, { page: 2, limit: 10 });

    expect(itunesMock).toHaveBeenCalledTimes(1);
  });

  it('does not spend a fallback request when the literal query found results', async () => {
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('1', 'itunes')]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    await searchCatalog('After Dark Extra', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(1);
  });

  it('returns Mamazota by Arlene MC at position 1 for "mamasota"', async () => {
    const pool = mamasotaPool();
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue(pool);
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue(
      pool.filter((entry) => entry.providerIds.itunes)
    );
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('mamasota', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('MamaZota');
    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('Arlene MC');
  });

  it('ranks the target first when only one provider returns it', async () => {
    const pool = mamasotaPool();
    const target = pool[0]!;
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([target]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('mamasota', 'tracks');
    expect(results.tracks?.data[0]?.track.title).toBe('MamaZota');
  });

  it('keeps a merged track once across providers', async () => {
    const pool = mamasotaPool();
    const mergedSource = pool.find((entry) => entry.providerIds.itunes)!;
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([mergedSource]);
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([{ ...mergedSource }]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('mamasota', 'tracks');
    const ids = results.tracks?.data.map((row) => row.track.id) ?? [];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('does not let a very popular unrelated track outrank the intended one', async () => {
    const pool = [
      ...mamasotaPool(),
      {
        ...track('unrelated-hit', 'itunes', 'Unrelated Global Hit'),
        artists: [{ id: 'a-hit', name: 'Superstar', providerIds: {}, genres: [] }],
        providerMetadata: { deezerRank: 999_999 },
      },
    ];
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue(pool);
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('mamasota', 'tracks');
    expect(results.tracks?.data[0]?.track.title).toBe('MamaZota');
  });

  it('caches both the literal and the corrected provider pages', async () => {
    const itunesMock = vi
      .spyOn(itunes, 'searchTracks')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([track('mamazota', 'itunes', 'Mamazota')]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    await searchCatalog('mamasota', 'tracks', undefined, {
      vocabulary: () => ['mamazota'],
    });
    expect(itunesMock).toHaveBeenCalledTimes(2);

    // A repeated search is served from cache for both queries.
    await searchCatalog('mamasota', 'tracks', undefined, {
      vocabulary: () => ['mamazota'],
    });
    expect(itunesMock).toHaveBeenCalledTimes(2);
  });

  it('does not run the correction pass again on later pages', async () => {
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    await searchCatalog('mamasota', 'tracks', undefined, {
      page: 2,
      limit: 10,
      vocabulary: () => ['mamazota'],
    });

    expect(itunesMock).toHaveBeenCalledTimes(1);
  });

  it('keeps page results unique when paginating', async () => {
    // Enough rows that page 2 has its own provider slice.
    const pool = Array.from({ length: 3 }, () => mamasotaPool())
      .flat()
      .map((entry, index) => ({ ...entry, id: `${entry.id}-page-${index}` }));
    vi.spyOn(deezer, 'searchTracks').mockImplementation(async (_query, _limit, options) => {
      const offset = options?.offset ?? 0;
      return pool.slice(offset, offset + 25);
    });
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const first = await searchCatalog('mamasota', 'tracks', undefined, { page: 1, limit: 5 });
    const second = await searchCatalog('mamasota', 'tracks', undefined, { page: 2, limit: 5 });
    const firstIds = first.tracks?.data.map((row) => row.track.id) ?? [];
    const secondIds = second.tracks?.data.map((row) => row.track.id) ?? [];
    expect(new Set(firstIds).size).toBe(firstIds.length);
    expect(new Set(secondIds).size).toBe(secondIds.length);
    expect(firstIds.filter((id) => secondIds.includes(id))).toEqual([]);
  });

  it('ranks artists, albums and playlists with the same typo tolerance', async () => {
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(audius, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchArtists').mockResolvedValue([
      {
        id: 'itunes:wrong-artist',
        name: 'Arlie Cole',
        providerIds: { itunes: '1' },
        genres: [],
      },
      {
        id: 'itunes:arlene',
        name: 'Arlene MC',
        providerIds: { itunes: '2' },
        genres: [],
      },
    ]);
    vi.spyOn(itunes, 'searchAlbums').mockResolvedValue([
      {
        id: 'itunes:wrong-album',
        title: 'Thriller Nights',
        artist: { id: 'a', name: 'X', providerIds: {}, genres: [] },
        trackCount: 1,
        providerIds: { itunes: '1' },
        type: 'album',
      },
      {
        id: 'itunes:thriller',
        title: 'Thriller',
        artist: { id: 'a', name: 'Michael Jackson', providerIds: {}, genres: [] },
        trackCount: 1,
        providerIds: { itunes: '2' },
        type: 'album',
      },
    ]);

    const artists = await searchCatalog('arlen mc', 'artists');
    expect(artists.artists?.data[0]?.name).toBe('Arlene MC');

    const albums = await searchCatalog('thriler', 'albums');
    expect(albums.albums?.data[0]?.title).toBe('Thriller');
  });

  it('ranks a misspelled playlist name first', async () => {
    vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([
      {
        id: 'deezer:other',
        name: 'Something Else',
        owner: { id: 'u1', name: 'Sinc' },
        isCollaborative: false,
        trackCount: 5,
        providerIds: { deezer: '1' },
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'deezer:chill',
        name: 'Chill Vibes Only',
        owner: { id: 'u2', name: 'Sinc' },
        isCollaborative: false,
        trackCount: 20,
        providerIds: { deezer: '2' },
        createdAt: '',
        updatedAt: '',
      },
    ]);
    vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]);

    const playlists = await searchCatalog('chill vibs', 'playlists');
    expect(playlists.playlists?.data[0]?.name).toBe('Chill Vibes Only');
  });

  it('keeps ordering stable for equal scores', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([
      track('b', 'itunes', 'After Dark'),
      track('a', 'itunes', 'After Dark'),
    ]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const first = await searchCatalog('After Dark', 'tracks');
    clearAllProviderCaches();
    resetSearchEngineState();
    const second = await searchCatalog('After Dark', 'tracks');

    expect(first.tracks?.data.map((entry) => entry.track.id)).toEqual(
      second.tracks?.data.map((entry) => entry.track.id)
    );
  });
});
