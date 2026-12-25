import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { genreChartTracks, searchTracks } = vi.hoisted(() => ({
  genreChartTracks: vi.fn(),
  searchTracks: vi.fn(),
}));

vi.mock('../providers/deezer', () => ({ deezer: { genreChartTracks, searchTracks } }));

import { buildStarterMixes } from './homeRecommendations';
import { MOOD_POOL, NO_GENRE_CHART } from './mixSelection';

/** Genre ids that exist on Deezer and have a chart (checked 2026-12-25). */
const DEEZER_CHARTS = [
  0, 16, 84, 85, 98, 106, 113, 116, 129, 132, 144, 152, 165, 169, 197, 464, 466,
];

function pool(prefix: string): CanonicalTrack[] {
  return Array.from({ length: 20 }, (_, i) => ({
    id: `deezer:${prefix}-${i}`,
    title: `${prefix} ${i}`,
    artists: [
      { id: `${prefix}-a${i}`, name: `${prefix} artist ${i}`, providerIds: {}, genres: [] },
    ],
    durationMs: 200_000,
    providerIds: {},
    explicit: false,
  }));
}

describe('buildStarterMixes', () => {
  beforeEach(() => {
    genreChartTracks.mockReset().mockImplementation(async (id: number) => {
      return id < 0 ? [] : pool(`chart${id}`);
    });
    searchTracks.mockReset().mockImplementation(async (query: string) => pool(query));
  });

  it('builds each onboarding genre from its own Deezer chart', async () => {
    const mixes = await buildStarterMixes(undefined, {}, ['Jazz', 'Indie', 'K-Pop', 'Classical']);

    expect(genreChartTracks.mock.calls.map(([id]) => id)).toEqual([129, 85, 16, 98]);
    expect(mixes.map((mix) => mix.name)).toEqual(['Jazz', 'Indie', 'K-Pop', 'Classical']);
  });

  it('uses search, not the global chart, for a genre without a chart', async () => {
    const mixes = await buildStarterMixes(undefined, {}, ['J-Pop']);

    expect(genreChartTracks.mock.calls[0]?.[0]).toBe(NO_GENRE_CHART);
    expect(mixes[0]?.tracks[0]?.title).toMatch(/^J-Pop/);
  });

  it('only rotates moods whose chart exists', () => {
    for (const mood of MOOD_POOL) {
      expect([NO_GENRE_CHART, ...DEEZER_CHARTS]).toContain(mood.genreId);
    }
  });
});
