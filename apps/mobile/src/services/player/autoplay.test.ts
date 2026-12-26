import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { artistRadio, artistTopTracks, online } = vi.hoisted(() => ({
  artistRadio: vi.fn(),
  artistTopTracks: vi.fn(),
  online: vi.fn(),
}));
vi.mock('../providers/deezer', () => ({ deezer: { artistRadio, artistTopTracks } }));
vi.mock('../library/downloadsStore', () => ({
  isDeviceOnline: online,
  useDownloadsStore: { getState: () => ({ downloads: [] }) },
}));

import { useProfileStore } from '../../features/profile/profileStore';
import { useLibraryStore } from '../library/libraryStore';
import { similarSongsFor } from './autoplay';

function song(id: string, title = id, artist = 'Someone'): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: artist, name: artist, providerIds: {}, genres: [] }],
    durationMs: 1000,
    providerIds: {},
    explicit: false,
  };
}

const seed = song('seed', 'Seed', 'Amr Diab');

describe('similarSongsFor', () => {
  beforeEach(() => {
    artistRadio.mockReset().mockResolvedValue([song('a'), song('b')]);
    artistTopTracks.mockReset().mockResolvedValue([song('top')]);
    online.mockReset().mockResolvedValue(true);
    useProfileStore.setState({ autoplaySimilar: true });
    useLibraryStore.setState({ hiddenTrackIds: [], hiddenArtistNames: [] });
  });

  it('continues with songs similar to the last artist', async () => {
    const songs = await similarSongsFor(seed, [seed]);
    expect(artistRadio).toHaveBeenCalledWith('Amr Diab');
    expect(songs.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('asks nothing when switched off or offline', async () => {
    useProfileStore.setState({ autoplaySimilar: false });
    expect(await similarSongsFor(seed, [seed])).toEqual([]);
    useProfileStore.setState({ autoplaySimilar: true });
    online.mockResolvedValue(false);
    expect(await similarSongsFor(seed, [seed])).toEqual([]);
    expect(artistRadio).not.toHaveBeenCalled();
  });

  it('skips songs already played, even under another id, and hidden ones', async () => {
    useLibraryStore.setState({ hiddenTrackIds: ['b'], hiddenArtistNames: ['Nope'] });
    artistRadio.mockResolvedValue([
      song('other-id', 'Seed', 'Amr Diab'),
      song('b'),
      song('c', 'c', 'Nope'),
      song('d'),
    ]);
    expect((await similarSongsFor(seed, [seed])).map((entry) => entry.id)).toEqual(['d']);
  });

  it("uses the artist's own songs when they have no radio", async () => {
    artistRadio.mockResolvedValue([]);
    expect((await similarSongsFor(seed, [seed])).map((entry) => entry.id)).toEqual(['top']);
  });

  it('gives up quietly when the lookup fails', async () => {
    artistRadio.mockRejectedValue(new Error('down'));
    expect(await similarSongsFor(seed, [seed])).toEqual([]);
  });
});
