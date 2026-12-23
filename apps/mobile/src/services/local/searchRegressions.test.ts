/**
 * Required search regression table.
 *
 * Every case runs through the real `searchCatalog` orchestration with
 * deterministic provider fixtures: no manual insertion of the expected answer
 * into the final pool.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import {
  fixtureAlbum,
  fixtureArtist,
  fixturePlaylist,
  fixtureTrack,
  mamasotaPool,
} from './searchFixtures';

function mockTrackProviders(input: {
  itunes?: CanonicalTrack[];
  deezer?: CanonicalTrack[];
  audius?: CanonicalTrack[];
}) {
  return {
    itunes: vi.spyOn(itunes, 'searchTracks').mockResolvedValue(input.itunes ?? []),
    deezer: vi.spyOn(deezer, 'searchTracks').mockResolvedValue(input.deezer ?? []),
    audius: vi.spyOn(audius, 'searchTracks').mockResolvedValue(input.audius ?? []),
  };
}

describe('required search regressions', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mamasota: the correct MamaZota recording ranks near the top', async () => {
    const pool = mamasotaPool();
    mockTrackProviders({
      deezer: pool,
      itunes: pool.filter((entry) => entry.providerIds.itunes),
    });

    const results = await searchCatalog('mamasota', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('MamaZota');
    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('Arlene MC');
  });

  it('blnding lghts: retrieves Blinding Lights through a supported correction', async () => {
    const target = fixtureTrack({ title: 'Blinding Lights', artist: 'The Weeknd' });
    const itunesMock = vi
      .spyOn(itunes, 'searchTracks')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([target]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);

    const results = await searchCatalog('blnding lghts', 'tracks', undefined, {
      vocabulary: () => ['Blinding Lights'],
    });

    expect(itunesMock.mock.calls[1]?.[0]).toBe('Blinding Lights');
    expect(results.tracks?.data[0]?.track.title).toBe('Blinding Lights');
  });

  it('after dark mr kitty: prefers the matching title and artist combination', async () => {
    mockTrackProviders({
      itunes: [fixtureTrack({ title: 'After Hours', artist: 'The Weeknd' })],
      deezer: [fixtureTrack({ title: 'After Dark', artist: 'Mr.Kitty' })],
    });

    const results = await searchCatalog('after dark mr kitty', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('After Dark');
    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('Mr.Kitty');
  });

  it('hello adele: prefers Adele over other artists with the same title', async () => {
    mockTrackProviders({
      itunes: [fixtureTrack({ title: 'Hello', artist: 'Lionel Richie' })],
      deezer: [fixtureTrack({ title: 'Hello', artist: 'Adele' })],
    });

    const results = await searchCatalog('hello adele', 'tracks');

    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('Adele');
  });

  it('hotel california: prefers the canonical recording over covers, remixes and live cuts', async () => {
    mockTrackProviders({
      deezer: [
        fixtureTrack({ title: 'Hotel California (Remix)', artist: 'DJ Edit' }),
        fixtureTrack({ title: 'Hotel California (Live)', artist: 'Eagles' }),
        fixtureTrack({ title: 'Hotel California', artist: 'Tribute Band' }),
        fixtureTrack({ title: 'Hotel California', artist: 'Eagles' }),
      ],
    });

    const results = await searchCatalog('hotel california', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('Hotel California');
    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('Eagles');
  });

  it('hotel california live: prefers a matching live version', async () => {
    mockTrackProviders({
      deezer: [
        fixtureTrack({ title: 'Hotel California', artist: 'Eagles' }),
        fixtureTrack({ title: 'Hotel California (Live)', artist: 'Eagles' }),
      ],
    });

    const results = await searchCatalog('hotel california live', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toContain('Live');
  });

  it('Halo: does not overcorrect to Hello', async () => {
    mockTrackProviders({
      deezer: [
        fixtureTrack({ title: 'Hello', artist: 'Adele', deezerRank: 900_000 }),
        fixtureTrack({ title: 'Halo', artist: 'Beyoncé', deezerRank: 100_000 }),
      ],
    });

    const results = await searchCatalog('Halo', 'tracks', undefined, {
      vocabulary: () => ['Hello'],
    });

    expect(results.tracks?.data[0]?.track.title).toBe('Halo');
    expect(results.correction).toBeUndefined();
  });

  it('عمرو دياب: surfaces the artist and relevant tracks', async () => {
    const artist = fixtureArtist('عمرو دياب');
    const track = fixtureTrack({ title: 'تملي معاك', artist: 'عمرو دياب' });
    vi.spyOn(itunes, 'searchTracks').mockResolvedValue([track]);
    vi.spyOn(deezer, 'searchTracks').mockResolvedValue([track]);
    vi.spyOn(audius, 'searchTracks').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchArtists').mockResolvedValue([artist]);
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([artist]);
    vi.spyOn(audius, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(itunes, 'searchAlbums').mockResolvedValue([fixtureAlbum('تملي معاك', 'عمرو دياب')]);
    vi.spyOn(deezer, 'searchAlbums').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchPlaylists').mockResolvedValue([
      fixturePlaylist('Amr Diab Hits', 'Sinc'),
    ]);
    vi.spyOn(audius, 'searchPlaylists').mockResolvedValue([]);

    const results = await searchCatalog('عمرو دياب', 'all', undefined, { mode: 'full' });

    expect(results.artists?.data[0]?.name).toBe('عمرو دياب');
    expect(results.tracks?.data.length).toBeGreaterThan(0);
    expect(results.topResult?.type).toBe('artist');
  });

  it('تملي معاك: retrieves the intended Arabic song', async () => {
    const target = fixtureTrack({ title: 'تملي معاك', artist: 'عمرو دياب' });
    mockTrackProviders({ deezer: [target] });

    const results = await searchCatalog('تملي معاك', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('تملي معاك');
  });

  it('tamally maak: matches transliterated metadata', async () => {
    const target = fixtureTrack({ title: 'تملي معاك', artist: 'عمرو دياب' });
    mockTrackProviders({ deezer: [target] });

    const results = await searchCatalog('tamally maak', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('تملي معاك');
    expect(results.tracks?.data[0]?.track.artists[0]?.name).toBe('عمرو دياب');
  });

  it('ام كلثوم: matches the correct artist despite alef variation', async () => {
    vi.spyOn(itunes, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([fixtureArtist('أم كلثوم')]);
    vi.spyOn(audius, 'searchArtists').mockResolvedValue([]);

    const results = await searchCatalog('ام كلثوم', 'artists');

    expect(results.artists?.data[0]?.name).toBe('أم كلثوم');
  });

  it('Amr Diab مكانك: handles mixed-script search', async () => {
    mockTrackProviders({
      deezer: [
        fixtureTrack({ title: 'يا انا يا لا', artist: 'Amr Diab' }),
        fixtureTrack({ title: 'مكانك', artist: 'Amr Diab' }),
      ],
    });

    const results = await searchCatalog('Amr Diab مكانك', 'tracks');

    expect(results.tracks?.data[0]?.track.title).toBe('مكانك');
  });

  it('USUM71924612: preserves exact identifier matching', async () => {
    const byIsrc = fixtureTrack({
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      isrc: 'USUM71924612',
    });
    const byTitle = fixtureTrack({ title: 'USUM71924612', artist: 'Somebody' });
    mockTrackProviders({ deezer: [byTitle, byIsrc] });

    const results = await searchCatalog('USUM71924612', 'tracks');

    expect(results.tracks?.data[0]?.track.isrc).toBe('USUM71924612');
    expect(results.tracks?.data[0]?.track.title).toBe('Blinding Lights');
  });
});
