import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { downloader, pause, forgetNothingFound } = vi.hoisted(() => ({
  downloader: {
    available: () => true,
    repairTags: vi.fn(),
    publicCopyExists: vi.fn(),
    addProgressListener: vi.fn(),
  },
  pause: vi.fn(() => 0),
  forgetNothingFound: vi.fn(),
}));

vi.mock('../native', () => ({
  nativeBridge: {
    player: { available: () => false },
    downloader,
    yt: { available: () => true },
    downloads: { available: () => false },
  },
}));
vi.mock('../providers/ytmusic', async (original) => ({
  ...(await original<object>()),
  refusalPause: pause,
}));
vi.mock('../canvas/musicVideoCanvas', async (original) => ({
  ...(await original<object>()),
  forgetNothingFound,
}));

import { usePlayerStore } from '../player/playerStore';
import type { OptionalAssetState } from './downloadAssets';
import { useDownloadPreferences } from './downloadPreferences';
import { useDownloadsStore, type DownloadRecord } from './downloadsStore';
import {
  startVerifying,
  stopVerifying,
  useVerifyDownloads,
  verifySummary,
} from './verifyDownloads';

const place = (id: string) => `content://media/external/audio/media/${id}`;

function record(
  id: string,
  lyrics: OptionalAssetState,
  canvas: OptionalAssetState,
  patch: Partial<DownloadRecord> = {}
): DownloadRecord {
  const track: CanonicalTrack = {
    id,
    title: `Song ${id}`,
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 1000,
    providerIds: {},
    explicit: false,
  };
  return {
    jobId: `dl-${id}`,
    track,
    phase: 'completed',
    progress: 100,
    createdAt: 1,
    localUri: place(id),
    publishedUri: place(id),
    lyricsAsset: { state: lyrics },
    canvasAsset: { state: canvas },
    ...patch,
  };
}

const row = (id: string) => useDownloadsStore.getState().getDownload(id)!;
const result = () => useVerifyDownloads.getState().result!;

/** Stands in for the retry buttons, which have tests of their own. */
function retryWith(field: 'lyricsAsset' | 'canvasAsset', works: (jobId: string) => boolean) {
  return vi.fn(async (jobId: string) => {
    const state = works(jobId) ? ('downloaded' as const) : ('failed' as const);
    useDownloadsStore.setState(({ downloads }) => ({
      downloads: downloads.map((entry) =>
        entry.jobId === jobId ? { ...entry, [field]: { state } } : entry
      ),
    }));
  });
}

let lyrics: ReturnType<typeof retryWith>;
let canvas: ReturnType<typeof retryWith>;

function save(...downloads: DownloadRecord[]) {
  lyrics = retryWith('lyricsAsset', (jobId) => jobId !== 'dl-none');
  canvas = retryWith('canvasAsset', (jobId) => jobId !== 'dl-none');
  useDownloadsStore.setState({ downloads, retryLyricsAsset: lyrics, retryCanvasAsset: canvas });
}

beforeEach(() => {
  vi.clearAllMocks();
  pause.mockReturnValue(0);
  usePlayerStore.setState({ status: 'idle', queue: [], currentIndex: -1 });
  useDownloadPreferences.setState({ downloadLyrics: false, downloadCanvas: false });
  downloader.repairTags.mockResolvedValue({ status: 'ok', sizeBytes: 1 });
  downloader.publicCopyExists.mockResolvedValue(true);
});

describe('verify all songs', () => {
  it('tries again only what is missing', async () => {
    save(
      record('failed', 'failed', 'failed'),
      record('none', 'unavailable', 'unavailable'),
      record('fine', 'off', 'downloaded'),
      record('off', 'disabled', 'disabled'),
      record('queued', 'failed', 'failed', { phase: 'queued' })
    );
    await startVerifying(0);
    const jobs = [['dl-failed'], ['dl-none']];
    expect(lyrics.mock.calls).toEqual(jobs);
    expect(canvas.mock.calls).toEqual(jobs);
    // A song without a video is remembered for days; asking has to be possible.
    expect(forgetNothingFound).toHaveBeenCalledWith('none');
    expect(result()).toMatchObject({
      checked: 4,
      lyrics: 1,
      canvases: 1,
      noLyrics: 1,
      noCanvas: 1,
    });
    expect(verifySummary(result())).toBe(
      'Checked 4 songs. Added 1 Canvas, lyrics for 1 song. Still missing: 1 Canvas, lyrics for 1 song.'
    );
  });

  it('adds what was turned off back then and is on now, but nothing removed by hand', async () => {
    useDownloadPreferences.setState({ downloadLyrics: true, downloadCanvas: true });
    save(record('off', 'disabled', 'disabled'), record('removed', 'off', 'off'));
    await startVerifying(0);
    expect(lyrics.mock.calls).toEqual([['dl-off']]);
    expect(canvas.mock.calls).toEqual([['dl-off']]);
  });

  it('gets lyrics again that are marked as saved but are gone', async () => {
    save(record('lost', 'downloaded', 'off'));
    await startVerifying(0);
    expect(lyrics).toHaveBeenCalledTimes(1);
  });

  it('repairs the song info of every copy, but not while the song plays', async () => {
    const appCopy = 'file:///data/user/0/com.sinc.app/files/sinc_yt/a.ogg';
    save(
      record('a', 'off', 'off', { privateCopy: appCopy }),
      record('b', 'off', 'off'),
      record('c', 'off', 'off')
    );
    usePlayerStore.setState({ status: 'playing', queue: [row('b').track], currentIndex: 0 });
    downloader.repairTags.mockResolvedValueOnce({ status: 'fixed', sizeBytes: 99 });
    downloader.repairTags.mockResolvedValueOnce({ status: 'denied', sizeBytes: 0 });
    await startVerifying(0);
    expect(downloader.repairTags.mock.calls.map(([uris]) => uris)).toEqual([
      [place('a'), appCopy],
      [place('c')],
    ]);
    // Songs without an album would all share one cover.
    expect(downloader.repairTags.mock.calls[0]?.[1]).toMatchObject({ album: 'Song a' });
    expect(row('a').sizeBytes).toBe(99);
    expect(result()).toMatchObject({ info: 1, noInfo: 1, playing: 1 });
  });

  it('says when a file is gone and when YouTube takes a break', async () => {
    save(record('gone', 'failed', 'failed'));
    downloader.publicCopyExists.mockResolvedValue(false);
    pause.mockReturnValue(60_000 * 14);
    await startVerifying(0);
    expect(row('gone').phase).toBe('failed');
    expect(lyrics).not.toHaveBeenCalled();
    expect(verifySummary(result())).toMatch(/1 file no longer on this phone.*14 min/);
  });

  it('stops when asked and runs once at a time', async () => {
    save(record('1', 'failed', 'failed'), record('2', 'failed', 'failed'));
    lyrics.mockImplementationOnce(async () => stopVerifying());
    const first = startVerifying(0);
    await startVerifying(0);
    await first;
    expect(lyrics).toHaveBeenCalledTimes(1);
    expect(canvas).not.toHaveBeenCalled();
    expect(result().stopped).toBe('user');
  });
});
