import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalArtist } from '@sinc/shared';

const providerMocks = vi.hoisted(() => ({
  itunes: vi.fn(),
  deezer: vi.fn(),
}));

vi.mock('../../services/providers/itunes', () => ({
  itunes: { searchArtists: providerMocks.itunes },
}));
vi.mock('../../services/providers/deezer', () => ({
  deezer: { searchArtists: providerMocks.deezer },
}));

import { searchOnboardingArtists, toOnboardingArtists } from './artistSearch';

function artist(name: string, artworkUrl?: string): CanonicalArtist {
  return {
    id: `id-${name.toLowerCase()}`,
    name,
    providerIds: {},
    genres: [],
    ...(artworkUrl ? { artworkUrl } : {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('toOnboardingArtists', () => {
  it('dedupes case-insensitively and keeps the first artwork', () => {
    const result = toOnboardingArtists([
      artist('Nova'),
      artist('nova', 'https://art/nova.jpg'),
      artist('  '),
      artist('Echo', 'https://art/echo.jpg'),
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]?.name).toBe('Nova');
    expect(result[0]?.artworkUrl).toBe('https://art/nova.jpg');
    expect(result[1]?.artworkUrl).toBe('https://art/echo.jpg');
  });
});

describe('searchOnboardingArtists', () => {
  it('returns nothing (and never hits the network) for a blank query', async () => {
    await expect(searchOnboardingArtists('   ')).resolves.toEqual([]);
    expect(providerMocks.itunes).not.toHaveBeenCalled();
    expect(providerMocks.deezer).not.toHaveBeenCalled();
  });

  it('uses iTunes results first, including artwork', async () => {
    providerMocks.itunes.mockResolvedValue([artist('Nova', 'https://art/nova.jpg')]);
    const result = await searchOnboardingArtists('nova');
    expect(result).toEqual([{ id: 'id-nova', name: 'Nova', artworkUrl: 'https://art/nova.jpg' }]);
    expect(providerMocks.deezer).not.toHaveBeenCalled();
  });

  it('falls back to Deezer when iTunes fails', async () => {
    providerMocks.itunes.mockRejectedValue(new Error('offline'));
    providerMocks.deezer.mockResolvedValue([artist('Echo')]);
    const result = await searchOnboardingArtists('echo');
    expect(result).toEqual([{ id: 'id-echo', name: 'Echo' }]);
  });

  it('returns an empty list when providers answer without matches', async () => {
    providerMocks.itunes.mockResolvedValue([]);
    providerMocks.deezer.mockResolvedValue([]);
    await expect(searchOnboardingArtists('nothing')).resolves.toEqual([]);
  });

  it('rejects only when every provider failed', async () => {
    providerMocks.itunes.mockRejectedValue(new Error('itunes down'));
    providerMocks.deezer.mockRejectedValue(new Error('deezer down'));
    await expect(searchOnboardingArtists('nova')).rejects.toThrow('deezer down');
  });

  it('stops immediately when the request was aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    providerMocks.itunes.mockRejectedValue(new Error('aborted'));
    await expect(searchOnboardingArtists('nova', { signal: controller.signal })).rejects.toThrow(
      'aborted'
    );
    expect(providerMocks.deezer).not.toHaveBeenCalled();
  });

  it('passes the bounded timeout and an abortable signal to the provider', async () => {
    providerMocks.itunes.mockResolvedValue([artist('Nova')]);
    await searchOnboardingArtists('nova', { timeoutMs: 4321, limit: 7 });
    expect(providerMocks.itunes).toHaveBeenCalledWith('nova', 7, {
      signal: expect.any(AbortSignal),
      timeoutMs: 4321,
    });
  });

  it('gives up on a provider that never answers and falls back', async () => {
    vi.useFakeTimers();
    providerMocks.itunes.mockReturnValue(new Promise(() => {}));
    providerMocks.deezer.mockResolvedValue([artist('Echo')]);

    const pending = searchOnboardingArtists('nova', { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(pending).resolves.toEqual([{ id: 'id-echo', name: 'Echo' }]);
  });
});
