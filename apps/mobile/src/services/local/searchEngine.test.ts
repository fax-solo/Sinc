import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches, PROVIDER_CACHE_TTL_MS } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { ProviderError } from '../providers/http';
import { resetSearchEngineState, searchCatalog } from './searchEngine';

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

  it('serves a repeated query from cache without calling providers again', async () => {
    const { itunesMock, deezerMock, audiusMock } = mockAllTracks();

    await searchCatalog('After Dark', 'tracks');
    await searchCatalog('After Dark', 'tracks');

    expect(itunesMock).toHaveBeenCalledTimes(1);
    expect(deezerMock).toHaveBeenCalledTimes(1);
    expect(audiusMock).toHaveBeenCalledTimes(1);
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
