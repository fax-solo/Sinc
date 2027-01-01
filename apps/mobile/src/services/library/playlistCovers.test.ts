import { beforeEach, describe, expect, it, vi } from 'vitest';

const { backup, off } = vi.hoisted(() => ({
  off: { available: () => false },
  backup: {
    available: () => true,
    readPlaylistCover: vi.fn(async (uri: string): Promise<string | null> => `bytes of ${uri}`),
    restorePlaylistCover: vi.fn(async (): Promise<string | null> => 'file:///new/cover.jpg'),
    keepPlaylistCovers: vi.fn(async () => undefined),
  },
}));

vi.mock('../native', () => ({
  nativeBridge: { backup, player: off, yt: off, downloader: off, downloads: off, canvas: off },
}));

import { toShared } from '../online/sharedPlaylists';
import { accountDocs, playlistKey } from '../online/accountDocs';
import { useLibraryStore, type LocalPlaylist } from './libraryStore';
import { readPlaylistCovers, restorePlaylistCovers, tidyPlaylistCovers } from './playlistCovers';

const list = (id: string, coverArtworkUrl?: string): LocalPlaylist => ({
  id,
  name: id,
  coverArtworkUrl,
  tracks: [],
  createdAt: 1,
  updatedAt: 1,
});
const own = list('own', 'file:///old/cover.jpg');
const web = list('web', 'https://pictures.test/1.jpg');

beforeEach(() => {
  vi.clearAllMocks();
  useLibraryStore.setState({ playlists: [own, web, list('none')] });
});

describe('pictures from the phone', () => {
  it('go into a backup and come back as new files', async () => {
    const covers = await readPlaylistCovers([own, web]);
    expect(covers).toEqual({ own: 'bytes of file:///old/cover.jpg' });
    const restored = await restorePlaylistCovers([own, web], covers);
    expect(restored.map((item) => item.coverArtworkUrl)).toEqual([
      'file:///new/cover.jpg',
      web.coverArtworkUrl,
    ]);
  });

  it('give way to the automatic cover when the backup lacks them', async () => {
    const [restored] = await restorePlaylistCovers([own], {});
    expect(restored?.coverArtworkUrl).toBeUndefined();
  });

  it('are deleted once no playlist shows them', () => {
    tidyPlaylistCovers();
    expect(backup.keepPlaylistCovers).toHaveBeenCalledWith([own.coverArtworkUrl]);
  });

  it('never leave the phone with a link or the account, which keep the others', async () => {
    expect(toShared(own, 'Me').cover).toBeUndefined();
    expect(toShared(web, 'Me').cover).toBe(web.coverArtworkUrl);
    const body = (await accountDocs.read(playlistKey('own'))) ?? '';
    expect(body).not.toContain('file:');
    // Another phone renamed it: the picture here stays.
    await accountDocs.write(playlistKey('own'), body.replace('"name":"own"', '"name":"new"'));
    expect(useLibraryStore.getState().playlists[0]).toMatchObject({
      name: 'new',
      coverArtworkUrl: own.coverArtworkUrl,
    });
  });
});
