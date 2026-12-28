import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalArtist, CanonicalPlaylist, CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches, PROVIDER_CACHE_TTL_MS } from '../providers/cache';
import { ytmusicPlaylists } from '../providers/ytmusicPlaylists';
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

function artist(
  id: string,
  provider: 'itunes' | 'deezer' | 'audius',
  name = 'After Dark'
): CanonicalArtist {
  return { id: `${provider}:${id}`, name, providerIds: { [provider]: id }, genres: [] };
}

function categoryMocks() {
  return {
    tracks: {
      itunes: vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('t1', 'itunes')]),
      deezer: vi.spyOn(deezer, 'searchTracks').mockResolvedValue([track('t2', 'deezer')]),
      audius: vi.spyOn(audius, 'searchTracks').mockResolvedValue([]),
    },
    artists: {
      itunes: vi.spyOn(itunes, 'searchArtists').mockResolvedValue([artist('a1', 'itunes')]),
      deezer: vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]),
      audius: vi.spyOn(audius, 'searchArtists').mockResolvedValue([]),
    },
    albums: {
      itunes: vi.spyOn(itunes, 'searchAlbums').mockResolvedValue([
        {
          id: 'itunes:al1',
          title: 'After Dark',
          artist: artist('al1', 'itunes'),
          trackCount: 8,
          providerIds: { itunes: 'al1' },
          type: 'album',
        },
      ]),
      deezer: vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([
        {
          id: 'deezer:al2',
          title: 'After Dark',
          artist: artist('al2', 'deezer'),
          trackCount: 8,
          providerIds: { deezer: 'al2' },
          type: 'album',
        },
      ]),
    },
    playlists: {
      deezer: vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([
        {
          id: 'deezer:p1',
          name: 'After Dark',
          owner: { id: 'u1', name: 'Sinc' },
          isCollaborative: false,
          trackCount: 12,
          providerIds: { deezer: 'p1' },
          createdAt: '',
          updatedAt: '',
        },
      ]),
      audius: vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]),
    },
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
    vi.spyOn(ytmusicPlaylists, 'search').mockResolvedValue([]);
    vi.spyOn(ytmusicPlaylists, 'searchOfficial').mockResolvedValue([]);
  });

  it('makes a viral song the top result, not an unknown artist of that name', async () => {
    const mocks = categoryMocks();
    const song = (id: string, name: string, title: string, deezerRank: number): CanonicalTrack => ({
      ...track(id, 'deezer', title),
      artists: [{ id: `deezer:${name}`, name, providerIds: {}, genres: [] }],
      providerMetadata: { deezerRank },
    });
    mocks.tracks.itunes.mockResolvedValue([]);
    mocks.tracks.deezer.mockResolvedValue([
      song('1', 'Jason Derulo', 'It Girl', 625_795),
      song('2', "Aliyah's Interlude", 'IT GIRL (Sped up Version)', 598_814),
      song('3', "Aliyah's Interlude", 'IT GIRL', 461_554),
    ]);
    mocks.artists.itunes.mockResolvedValue([]);
    mocks.artists.deezer.mockResolvedValue([
      { ...artist('9', 'deezer', 'It Girl'), providerMetadata: { deezerFans: 1_128 } },
    ]);
    const results = await searchCatalog('it girl', 'all', undefined, { mode: 'live' });
    expect(results.topResult).toMatchObject({ type: 'track', id: 'deezer:3' });
  });

  describe('playlists', () => {
    const playlist = (name: string, extra: Partial<CanonicalPlaylist> = {}): CanonicalPlaylist => ({
      id: name,
      name,
      owner: { id: 'u', name: 'Someone' },
      isCollaborative: false,
      trackCount: 0,
      providerIds: {},
      createdAt: '',
      updatedAt: '',
      ...extra,
    });
    const names = async (query: string, mode: 'live' | 'full' = 'full'): Promise<string[]> =>
      ((await searchCatalog(query, 'playlists', undefined, { mode })).playlists?.data ?? []).map(
        (entry) => entry.id
      );

    it('puts what everyone opens first and keeps only the best copies of a name', async () => {
      vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]);
      vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([
        playlist('short', { name: 'rap caviar', trackCount: 14 }),
        playlist('full', { name: 'rap caviar', trackCount: 198 }),
        playlist('other', { name: 'rap caviar 2021', trackCount: 30 }),
      ]);
      vi.mocked(ytmusicPlaylists.search).mockResolvedValue([
        playlist('unseen', { name: 'Rap Caviar', viewCount: 3 }),
        playlist('hit', { name: 'RapCaviar', viewCount: 8_600_000 }),
        playlist('charts', { name: 'Top Rap Songs - RapCaviar', viewCount: 6_700_000 }),
      ]);
      expect(await names('rap caviar playlist')).toEqual(['hit', 'full', 'charts', 'other']);
    });

    it("offers YouTube Music's own picks although their names differ", async () => {
      vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]);
      vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([]);
      vi.mocked(ytmusicPlaylists.searchOfficial).mockResolvedValue([
        playlist('Beast Mode Hip-Hop', { trackCount: 134 }),
      ]);
      vi.mocked(ytmusicPlaylists.search).mockResolvedValue([
        playlist('GYM MUSIC', { viewCount: 1_800_000 }),
        playlist('Songs for the gym', { viewCount: 34_000 }),
      ]);
      expect(await names('gym')).toEqual(['GYM MUSIC', 'Beast Mode Hip-Hop', 'Songs for the gym']);
    });

    it('asks YouTube only once typing pauses, and never for a replaced search', async () => {
      vi.useFakeTimers();
      try {
        vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]);
        vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([]);
        const typing = new AbortController();
        const replaced = searchCatalog('gy', 'playlists', typing.signal, { mode: 'live' });
        await vi.advanceTimersByTimeAsync(300);
        typing.abort();
        await replaced;
        const settled = searchCatalog('gym', 'playlists', undefined, { mode: 'live' });
        await vi.advanceTimersByTimeAsync(1_000);
        await settled;
        expect(vi.mocked(ytmusicPlaylists.search).mock.calls).toEqual([['gym']]);
      } finally {
        vi.useRealTimers();
      }
    });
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

  it('shows nothing before Deezer has said which song is the known one', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('1', 'itunes')]);
    let releaseDeezer!: (value: CanonicalTrack[]) => void;
    const deezerGate = new Promise<CanonicalTrack[]>((resolve) => {
      releaseDeezer = resolve;
    });
    vi.spyOn(deezer, 'searchTracks').mockImplementation(() => deezerGate);
    vi.spyOn(audius, 'searchTracks').mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 60))
    );

    const partials: SearchResults[] = [];
    const pending = searchCatalog('After Dark', 'tracks', undefined, {
      onPartial: (partial) => partials.push(partial),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(partials).toEqual([]);

    releaseDeezer([track('2', 'deezer')]);
    await vi.waitFor(() => expect(partials.length).toBeGreaterThan(0));
    expect(partials[0]?.providers).toHaveProperty('deezer');
    expect(partials[0]?.topResult).toBeDefined();
    await pending;
  });

  it('does not wait for a slow catalog once Deezer has the song', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(itunes, 'searchTracks').mockImplementation(() => new Promise(() => undefined));
      vi.spyOn(deezer, 'searchTracks').mockResolvedValue([track('2', 'deezer')]);
      vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
      const pending = searchCatalog('After Dark', 'tracks');
      await vi.advanceTimersByTimeAsync(1_500);
      const results = await pending;
      expect(results.tracks?.data.map((row) => row.track.id)).toEqual(['deezer:2']);
      // Left out, not failed: no warning, but the next visit looks again.
      expect(results.providers).not.toHaveProperty('itunes');
      expect(results.partial).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the other catalogs all their time when Deezer has nothing', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(itunes, 'searchTracks').mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([track('1', 'itunes')]), 4_000))
      );
      vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
      vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
      const pending = searchCatalog('After Dark', 'tracks');
      await vi.advanceTimersByTimeAsync(4_100);
      expect((await pending).tracks?.data.map((row) => row.track.id)).toEqual(['itunes:1']);
    } finally {
      vi.useRealTimers();
    }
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

  it('live All search asks for songs and artists, live Songs for songs only', async () => {
    const mocks = categoryMocks();
    mocks.artists.deezer.mockResolvedValue([artist('a2', 'deezer')]);

    const all = await searchCatalog('After Dark', 'all', undefined, { mode: 'live' });
    expect(mocks.tracks.itunes).toHaveBeenCalledTimes(1);
    expect(mocks.artists.itunes).not.toHaveBeenCalled();
    expect(mocks.artists.audius).not.toHaveBeenCalled();
    expect(mocks.artists.deezer).toHaveBeenCalledTimes(1);
    expect(mocks.albums.deezer).not.toHaveBeenCalled();
    expect(mocks.playlists.deezer).not.toHaveBeenCalled();
    expect(all.tracks?.data.length).toBeGreaterThan(0);
    expect(all.artists?.data.length).toBeGreaterThan(0);
    expect(all.albums).toBeUndefined();
    expect(all.playlists).toBeUndefined();

    clearAllProviderCaches();
    resetSearchEngineState();
    mocks.tracks.itunes.mockClear();
    mocks.artists.deezer.mockClear();
    mocks.artists.itunes.mockClear();
    const songs = await searchCatalog('After Dark', 'tracks', undefined, { mode: 'live' });
    expect(mocks.tracks.itunes).toHaveBeenCalledTimes(1);
    expect(mocks.artists.deezer).not.toHaveBeenCalled();
    expect(songs.tracks?.data.length).toBeGreaterThan(0);
  });

  it('live All search adds an artist entity only when track evidence points there', async () => {
    const mocks = categoryMocks();
    mocks.artists.deezer.mockResolvedValue([artist('a1', 'deezer', 'Mr.Kitty')]);
    const partials: SearchResults[] = [];

    const results = await searchCatalog('Mr.Kitty', 'all', undefined, {
      mode: 'live',
      onPartial: (partial) => partials.push(partial),
    });

    expect(mocks.tracks.itunes).toHaveBeenCalledTimes(1);
    expect(mocks.artists.deezer).toHaveBeenCalledTimes(1);
    // Bounded: only the preferred provider, never every artist provider.
    expect(mocks.artists.itunes).not.toHaveBeenCalled();
    expect(mocks.artists.audius).not.toHaveBeenCalled();
    expect(results.artists?.data[0]?.name).toBe('Mr.Kitty');
    // The progressive stream must include the late artist entity too, not
    // just the tracks that arrived first.
    expect(
      partials.some((partial) => partial.artists?.data.some((entry) => entry.name === 'Mr.Kitty'))
    ).toBe(true);
  });

  it('does not spend fallback requests on categories the search did not ask for', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    const deezerArtists = vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]);
    const audiusArtists = vi.spyOn(audius, 'searchArtists').mockResolvedValue([]);

    await searchCatalog('Amr Diab', 'tracks');

    // The alias variant exists, but this search asked for tracks only.
    expect(deezerArtists).not.toHaveBeenCalled();
    expect(audiusArtists).not.toHaveBeenCalled();
  });

  it('live search fetches the selected Artists category', async () => {
    const mocks = categoryMocks();

    const results = await searchCatalog('After Dark', 'artists', undefined, { mode: 'live' });

    expect(mocks.artists.itunes).toHaveBeenCalledTimes(1);
    expect(mocks.artists.deezer).toHaveBeenCalledTimes(1);
    expect(mocks.artists.audius).toHaveBeenCalledTimes(1);
    expect(mocks.tracks.itunes).not.toHaveBeenCalled();
    expect(mocks.albums.deezer).not.toHaveBeenCalled();
    expect(mocks.playlists.deezer).not.toHaveBeenCalled();
    expect(results.artists?.data[0]?.name).toBe('After Dark');
    expect(results.tracks).toBeUndefined();
  });

  it('live search fetches the selected Albums category', async () => {
    const mocks = categoryMocks();

    const results = await searchCatalog('After Dark', 'albums', undefined, { mode: 'live' });

    expect(mocks.albums.itunes).toHaveBeenCalledTimes(1);
    expect(mocks.albums.deezer).toHaveBeenCalledTimes(1);
    expect(mocks.tracks.itunes).not.toHaveBeenCalled();
    expect(mocks.artists.deezer).not.toHaveBeenCalled();
    expect(mocks.playlists.deezer).not.toHaveBeenCalled();
    expect(results.albums?.data.length).toBeGreaterThan(0);
    expect(results.tracks).toBeUndefined();
  });

  it('live search fetches the selected Playlists category', async () => {
    const mocks = categoryMocks();

    const results = await searchCatalog('After Dark', 'playlists', undefined, { mode: 'live' });

    expect(mocks.playlists.deezer).toHaveBeenCalledTimes(1);
    expect(mocks.playlists.audius).toHaveBeenCalledTimes(1);
    expect(mocks.tracks.itunes).not.toHaveBeenCalled();
    expect(mocks.artists.deezer).not.toHaveBeenCalled();
    expect(mocks.albums.deezer).not.toHaveBeenCalled();
    expect(results.playlists?.data[0]?.name).toBe('After Dark');
    expect(results.tracks).toBeUndefined();
  });

  it('full search still fetches every category', async () => {
    const mocks = categoryMocks();

    const results = await searchCatalog('After Dark', 'all', undefined, { mode: 'full' });

    expect(mocks.tracks.itunes).toHaveBeenCalled();
    expect(mocks.artists.deezer).toHaveBeenCalled();
    expect(mocks.albums.deezer).toHaveBeenCalled();
    expect(mocks.playlists.deezer).toHaveBeenCalled();
    expect(results.tracks).toBeDefined();
    expect(results.artists).toBeDefined();
    expect(results.albums).toBeDefined();
    expect(results.playlists).toBeDefined();
  });

  it('cancels a live category request when the category changes', async () => {
    const mocks = categoryMocks();
    let releaseArtists: ((value: CanonicalArtist[]) => void) | undefined;
    const artistGate = new Promise<CanonicalArtist[]>((resolve) => {
      releaseArtists = resolve;
    });
    mocks.artists.itunes.mockImplementation(() => artistGate);
    mocks.artists.deezer.mockImplementation(() => artistGate);
    mocks.artists.audius.mockImplementation(() => artistGate);

    const controller = new AbortController();
    const liveArtists = searchCatalog('After Dark', 'artists', controller.signal, {
      mode: 'live',
    });
    const albums = searchCatalog('After Dark', 'albums', undefined, { mode: 'live' });

    controller.abort();
    await expect(liveArtists).resolves.toEqual({});

    const albumResults = await albums;
    expect(albumResults.albums?.data.length).toBeGreaterThan(0);

    releaseArtists?.([]);
    await Promise.resolve();
  });

  it('submitting a full query while a live request runs keeps the full results', async () => {
    const mocks = categoryMocks();
    let releaseTracks: ((value: CanonicalTrack[]) => void) | undefined;
    const trackGate = new Promise<CanonicalTrack[]>((resolve) => {
      releaseTracks = resolve;
    });
    mocks.tracks.itunes.mockImplementation(() => trackGate);
    mocks.tracks.deezer.mockImplementation(() => trackGate);
    mocks.tracks.audius.mockImplementation(() => trackGate);

    const controller = new AbortController();
    const live = searchCatalog('After Dark', 'tracks', controller.signal, { mode: 'live' });
    const full = searchCatalog('After Dark', 'all', undefined, { mode: 'full' });

    controller.abort();
    await expect(live).resolves.toEqual({});

    releaseTracks?.([track('t1', 'itunes')]);
    const results = await full;
    expect(results.tracks?.data.length).toBeGreaterThan(0);
    expect(results.artists).toBeDefined();
  });

  it('retrieves a multi-word typo through one corrected provider round', async () => {
    const target = {
      ...track('bl', 'itunes', 'Blinding Lights'),
      artists: [{ id: 'a-weeknd', name: 'The Weeknd', providerIds: {}, genres: [] }],
    };
    const itunesMock = vi
      .spyOn(itunes, 'searchTracks')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([target]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('blnding lghts', 'tracks', undefined, {
      vocabulary: () => ['Blinding Lights'],
    });

    expect(itunesMock).toHaveBeenCalledTimes(2);
    expect(itunesMock.mock.calls[1]?.[0]).toBe('Blinding Lights');
    expect(results.tracks?.data[0]?.track.title).toBe('Blinding Lights');
    expect(results.correction).toEqual({
      original: 'blnding lghts',
      corrected: 'Blinding Lights',
    });
  });

  it('fails gracefully without provider results or vocabulary', async () => {
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('zzzqqq', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(1);
    expect(results.correction).toBeUndefined();
    expect(results.tracks?.data).toEqual([]);
  });

  it('keeps an exact spelling unchanged', async () => {
    const pool = mamasotaPool();
    const itunesMock = vi.spyOn(itunes, 'searchTracks').mockResolvedValue(pool);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('MamaZota', 'tracks');

    expect(results.correction).toBeUndefined();
    expect(itunesMock).toHaveBeenCalledTimes(1);
    expect(results.tracks?.data[0]?.track.title).toBe('MamaZota');
  });

  it('corrects a misspelled artist name from provider candidates', async () => {
    vi.spyOn(itunes, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([artist('a1', 'deezer', 'Arlene MC')]);
    vi.spyOn(audius, 'searchArtists').mockResolvedValue([]);

    const results = await searchCatalog('arlen mc', 'artists');

    expect(results.artists?.data[0]?.name).toBe('Arlene MC');
  });

  it('retrieves an Arabic typo from provider candidates', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([track('ar', 'deezer', 'مكانك')]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('مكانكك', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('مكانك');
    expect(results.correction?.corrected).toBe('مكانك');
  });

  it('keeps track results when only the artist category fails', async () => {
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track('t1', 'itunes')]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchArtists').mockRejectedValue(
      new ProviderError('artist endpoint down', 503, 'unavailable')
    );
    vi.spyOn(audius, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchAlbums').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([]);
    vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]);

    const results = await searchCatalog('After Dark', 'all', undefined, { mode: 'full' });

    expect(results.tracks?.data.length).toBeGreaterThan(0);
    expect(results.partial).toBe(true);
    expect(results.providers?.deezer?.error).toContain('artist endpoint down');
  });
});
