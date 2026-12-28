/** Rails built from the listener's artists use the by-artist lookups. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalAlbum, CanonicalTrack } from '@sinc/shared';

const fake = vi.hoisted(() => ({
  searchTracks: vi.fn(),
  genreChartTracks: vi.fn(),
  chartTracks: vi.fn(),
  chartArtists: vi.fn(),
  chartPlaylists: vi.fn(),
  artistTopTracks: vi.fn(),
  artistRadio: vi.fn(),
  relatedArtists: vi.fn(),
  artistReleases: vi.fn(),
  genreForArtist: vi.fn(),
}));
vi.mock('../providers/deezer', () => ({ deezer: fake }));
vi.mock('../providers/itunes', () => ({
  itunes: { findArtist: async () => null, searchAlbums: async () => [] },
}));

import type { ArtistAffinity } from './affinity';
import { buildLocalEvidence, buildPersonalizedSections } from './homeRecommendations';

const NOW = new Date(2026, 11, 26, 12).getTime();

function songs(artist: string, count: number, label = 'Song'): CanonicalTrack[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `deezer:${artist}-${label}-${i}`,
    title: `${label} ${artist} ${i}`,
    artists: [{ id: artist, name: artist, providerIds: {}, genres: [] }],
    durationMs: 200_000,
    providerIds: {},
    explicit: false,
  }));
}

function album(title: string, releaseDate: string): CanonicalAlbum {
  return {
    id: `deezer:${title}`,
    title,
    artist: { id: 'x', name: 'Amr Diab', providerIds: {}, genres: [] },
    releaseDate,
    trackCount: 1,
    providerIds: {},
    type: 'album',
  };
}

const affinity: ArtistAffinity[] = [
  { name: 'Amr Diab', score: 3, evidence: 20, recency: 1, familiar: true },
];

async function sections() {
  return buildPersonalizedSections(affinity, undefined, buildLocalEvidence(NOW), 0.5);
}

describe("rails from the listener's artists", () => {
  beforeEach(() => {
    for (const mock of Object.values(fake)) mock.mockReset().mockResolvedValue([]);
    fake.genreForArtist.mockResolvedValue(12);
    fake.artistTopTracks.mockImplementation(async (name: string) => songs(name, 20, 'Hit'));
    fake.artistRadio.mockResolvedValue([
      ...songs('Amr Diab', 10, 'Radio'),
      ...Array.from({ length: 30 }, (_, i) => songs(`Similar ${i}`, 1, 'Radio')).flat(),
    ]);
  });

  it('never searches songs with the unsupported artist:"name" syntax', async () => {
    await sections();
    for (const [query] of fake.searchTracks.mock.calls) expect(query).not.toMatch(/artist:/);
  });

  it('fills the genre mix with similar songs and names it after the real genre', async () => {
    const mixes = (await sections()).flatMap((s) => (s.kind === 'mixes' ? s.mixes : []));
    const daily = mixes.find((mix) => mix.kind === 'daily');
    expect(daily?.name).toMatch(/Arabic/);
    expect(daily?.tracks.length).toBeGreaterThan(15);
    expect(fake.genreChartTracks).not.toHaveBeenCalled();
  });

  it('shows only releases of the last months, newest first', async () => {
    fake.artistReleases.mockResolvedValue([
      album('Announced', '2027-02-01'),
      album('Yesterday', '2026-12-25'),
      album('Autumn', '2026-10-01'),
      album('Classic', '1996-01-01'),
    ]);
    const rail = (await sections()).find((s) => s.title === 'New releases for you');
    expect(rail?.kind === 'albums' && rail.albums.map((a) => a.title)).toEqual([
      'Yesterday',
      'Autumn',
    ]);
  });

  it('leaves the new releases rail out when there are none', async () => {
    fake.artistReleases.mockResolvedValue([album('Classic', '1996-01-01')]);
    expect((await sections()).some((s) => s.title === 'New releases for you')).toBe(false);
  });
});
