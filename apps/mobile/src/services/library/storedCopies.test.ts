import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { downloader, yt } = vi.hoisted(() => ({
  downloader: {
    available: () => true,
    download: vi.fn(),
    remove: vi.fn(async () => undefined),
    ack: vi.fn(async () => undefined),
    comparePublicCopy: vi.fn(),
    releasePrivateCopy: vi.fn(),
    publicCopyExists: vi.fn(),
    addProgressListener: vi.fn(),
  },
  yt: { available: () => true, remove: vi.fn(async () => undefined) },
}));

vi.mock('../native', () => ({
  nativeBridge: {
    player: { available: () => false },
    downloader,
    yt,
    downloads: { available: () => false },
  },
}));

import { usePlayerStore } from '../player/playerStore';
import { safeFileName, useDownloadsStore, type DownloadRecord } from './downloadsStore';
import { resetStoredCopiesForTests, tidyStoredCopies } from './storedCopies';

function track(id: string): CanonicalTrack {
  return {
    id,
    title: `Song ${id}`,
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 1000,
    providerIds: {},
    explicit: false,
  };
}

const appCopy = (id: string) => `file:///data/user/0/com.sinc.app/files/sinc_yt/${id}.m4a`;
const publicCopy = (id: string) => `content://media/external/audio/media/${id}`;

function record(id: string, patch: Partial<DownloadRecord> = {}): DownloadRecord {
  return {
    jobId: `dl-${id}`,
    track: track(id),
    phase: 'completed',
    progress: 100,
    createdAt: 1,
    provider: 'youtube',
    localUri: appCopy(id),
    publishedUri: publicCopy(id),
    publishedName: `Song ${id}.m4a`,
    ...patch,
  };
}

const save = (...downloads: DownloadRecord[]) => useDownloadsStore.setState({ downloads });
const row = (id: string) => useDownloadsStore.getState().getDownload(id);

beforeEach(() => {
  resetStoredCopiesForTests();
  vi.clearAllMocks();
  usePlayerStore.setState({ status: 'idle', queue: [], currentIndex: -1 });
  downloader.comparePublicCopy.mockImplementation(async (_local: string, uri?: string) => ({
    status: 'identical',
    uri,
  }));
  downloader.releasePrivateCopy.mockResolvedValue('removed');
});

describe('tidyStoredCopies', () => {
  it('saves the switch to the public copy before deleting the app copy', async () => {
    save(record('1'));
    downloader.releasePrivateCopy.mockImplementation(async () => {
      expect(row('1')).toMatchObject({ localUri: publicCopy('1'), privateCopy: appCopy('1') });
      return 'removed';
    });
    await tidyStoredCopies();
    expect(downloader.releasePrivateCopy).toHaveBeenCalledWith(appCopy('1'), publicCopy('1'));
    expect(row('1')).toMatchObject({ localUri: publicCopy('1'), privateCopy: undefined });
    expect(useDownloadsStore.getState().isDownloaded('1')).toBe(true);
  });

  it('handles a whole library and does not read finished songs again', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => String(i + 1));
    save(...ids.map((id) => record(id)));
    await tidyStoredCopies();
    expect(ids.every((id) => row(id)?.localUri === publicCopy(id))).toBe(true);
    await tidyStoredCopies();
    expect(downloader.comparePublicCopy).toHaveBeenCalledTimes(60);
    expect(downloader.releasePrivateCopy).toHaveBeenCalledTimes(60);
  });

  it.each(['different', 'missing', 'unavailable'])(
    'deletes nothing when the public copy is %s',
    async (status) => {
      downloader.comparePublicCopy.mockResolvedValue({ status, uri: publicCopy('1') });
      save(record('1'));
      await tidyStoredCopies();
      expect(downloader.releasePrivateCopy).not.toHaveBeenCalled();
      expect(row('1')?.localUri).toBe(appCopy('1'));
    }
  );

  it('ignores unfinished downloads and files outside the app folders', async () => {
    save(
      record('1', { phase: 'transfer' }),
      record('2', { localUri: 'file:///storage/emulated/0/Music/Sinc/Song.m4a' }),
      record('3', { publishedUri: undefined, publishedName: undefined })
    );
    await tidyStoredCopies();
    expect(downloader.comparePublicCopy).not.toHaveBeenCalled();
  });

  it('never lets two songs share one public file', async () => {
    downloader.comparePublicCopy.mockResolvedValue({ status: 'identical', uri: publicCopy('9') });
    save(record('1', { publishedUri: undefined }), record('2', { publishedUri: undefined }));
    await tidyStoredCopies();
    expect(row('1')?.localUri).toBe(publicCopy('9'));
    expect(row('2')).toMatchObject({ localUri: appCopy('2'), copiesDiffer: true });
    expect(downloader.releasePrivateCopy).toHaveBeenCalledTimes(1);
  });

  it('keeps the app copy of the playing song until playback moves on', async () => {
    save(record('1'));
    usePlayerStore.setState({ status: 'playing', queue: [track('1')], currentIndex: 0 });
    await tidyStoredCopies();
    expect(downloader.releasePrivateCopy).not.toHaveBeenCalled();
    expect(row('1')?.privateCopy).toBe(appCopy('1'));

    usePlayerStore.setState({ status: 'playing', queue: [track('5')], currentIndex: 0 });
    await tidyStoredCopies();
    expect(row('1')).toMatchObject({ localUri: publicCopy('1'), privateCopy: undefined });
  });

  it('returns to the app copy when the public one vanished before the delete', async () => {
    downloader.releasePrivateCopy.mockResolvedValue('missing');
    save(record('1'));
    await tidyStoredCopies();
    expect(row('1')).toMatchObject({ localUri: appCopy('1'), privateCopy: undefined });
  });

  it('does not bring back a song removed during the comparison', async () => {
    downloader.comparePublicCopy.mockImplementation(async (_local: string, uri?: string) => {
      save();
      return { status: 'identical', uri };
    });
    save(record('1'));
    await tidyStoredCopies();
    expect(useDownloadsStore.getState().downloads).toEqual([]);
    expect(downloader.releasePrivateCopy).not.toHaveBeenCalled();
  });

  it('removes a tidied song by its exact public file, not by a made-up name', async () => {
    save(record('1'));
    await tidyStoredCopies();
    await useDownloadsStore.getState().removeDownload('dl-1');
    expect(yt.remove).toHaveBeenCalledWith(safeFileName(track('1')), 'Song 1.m4a', publicCopy('1'));
    expect(useDownloadsStore.getState().downloads).toEqual([]);
  });
});
