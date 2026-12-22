import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storage } from '../utils/storage';
import { getCachedHome, getCachedSearch, setCachedHome, setCachedSearch } from './resultCache';
import type { HomeFeed, SearchResults } from './music';

function feed(): HomeFeed {
  return { popularTracks: [], newAlbums: [], topPlaylists: [], topArtists: [], starterMixes: [] };
}

function emptyMeta() {
  return { page: 1, limit: 25, total: 0, totalPages: 1, hasMore: false };
}

function complete(marker = 'complete'): SearchResults {
  return {
    tracks: {
      data: [
        {
          track: {
            id: `itunes:${marker}`,
            title: marker,
            artists: [],
            durationMs: 1,
            providerIds: { itunes: marker },
            explicit: false,
          },
          score: 100,
        },
      ],
      meta: emptyMeta(),
    },
  };
}

function partial(marker = 'partial'): SearchResults {
  return { ...complete(marker), partial: true };
}

beforeEach(() => {
  // In-memory storage fallback is used in tests; clear all keys between runs.
  storage.clear();
});

describe('resultCache', () => {
  it('round-trips search results with a timestamp', () => {
    setCachedSearch('bloodline', 'tracks', { tracks: { data: [], meta: emptyMeta() } });
    const cached = getCachedSearch('bloodline', 'tracks');
    expect(cached).not.toBeNull();
    expect(cached?.data.tracks).toBeDefined();
    expect(typeof cached?.at).toBe('number');
  });

  it('returns null for an uncached search', () => {
    expect(getCachedSearch('never-searched', 'all')).toBeNull();
  });

  it('keeps search entries distinct per type', () => {
    setCachedSearch('bloodline', 'all', { tracks: { data: [], meta: emptyMeta() } });
    setCachedSearch('bloodline', 'albums', { albums: { data: [], meta: emptyMeta() } });
    expect(getCachedSearch('bloodline', 'all')?.data.tracks).toBeDefined();
    expect(getCachedSearch('bloodline', 'albums')?.data.albums).toBeDefined();
  });

  it('caches complete results', () => {
    setCachedSearch('complete-query', 'tracks', complete());
    expect(getCachedSearch('complete-query', 'tracks')?.data.tracks?.data[0]?.track.title).toBe(
      'complete'
    );
  });

  it('never caches a total provider outage', () => {
    setCachedSearch('outage', 'tracks', {
      ...complete('outage'),
      allProvidersFailed: true,
    });
    expect(getCachedSearch('outage', 'tracks')).toBeNull();
  });

  it('keeps partial results readable when there is nothing better', () => {
    setCachedSearch('partial-only', 'tracks', partial());
    expect(getCachedSearch('partial-only', 'tracks')?.data.partial).toBe(true);
  });

  it('never lets a partial refresh overwrite a complete entry', () => {
    setCachedSearch('upgrade', 'tracks', complete('good'));
    setCachedSearch('upgrade', 'tracks', partial('thin'));
    const cached = getCachedSearch('upgrade', 'tracks');
    expect(cached?.data.partial).toBeUndefined();
    expect(cached?.data.tracks?.data[0]?.track.title).toBe('good');
  });

  it('replaces a partial entry with a complete one', () => {
    setCachedSearch('recover', 'tracks', partial('thin'));
    setCachedSearch('recover', 'tracks', complete('full'));
    const cached = getCachedSearch('recover', 'tracks');
    expect(cached?.data.partial).toBeUndefined();
    expect(cached?.data.tracks?.data[0]?.track.title).toBe('full');
  });

  it('never collides live and full entries for the same query and type', () => {
    setCachedSearch('same-query', 'all', partial('live'), 'live');
    setCachedSearch('same-query', 'all', complete('full'), 'full');
    expect(getCachedSearch('same-query', 'all', 'live')?.data.tracks?.data[0]?.track.title).toBe(
      'live'
    );
    expect(getCachedSearch('same-query', 'all', 'full')?.data.tracks?.data[0]?.track.title).toBe(
      'full'
    );
  });

  it('expires entries after the TTL so they refresh', () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    setCachedSearch('expiring', 'tracks', complete());
    now += 16 * 60_000;
    expect(getCachedSearch('expiring', 'tracks')).toBeNull();
    vi.restoreAllMocks();
  });

  it('evicts the oldest search entries beyond the cap', () => {
    for (let i = 0; i < 30; i += 1) {
      setCachedSearch(`query-${i}`, 'all', { tracks: { data: [], meta: emptyMeta() } });
    }
    expect(getCachedSearch('query-0', 'all')).toBeNull();
    expect(getCachedSearch('query-29', 'all')).not.toBeNull();
  });

  it('round-trips the home feed', () => {
    const home = { ...feed(), popularTracks: [] as never[] };
    setCachedHome(home);
    expect(getCachedHome()?.data).toEqual(home);
  });
});
