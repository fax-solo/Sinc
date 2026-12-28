import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import type { NativeDownloadResult } from '../native/types';
import {
  downloadLimit,
  useDownloadsStore,
  safeFileName,
  publicFileName,
  jobIdForTrack,
  formatSpeed,
  formatYtSpeed,
  isBadDownloadDuration,
  isTransientDownloadError,
  isFingerprintError,
  isAudioMismatchError,
  isVerificationInfraError,
  isRetryableFailureCategory,
  classifyDownloadFailure,
  validateDownloadDuration,
  resetDirectSourceMissCache,
  resetDownloadQueueForTests,
  normalizePersistedDownloads,
  handleConnectionChange,
} from './downloadsStore';
import { useDownloadPreferences } from './downloadPreferences';

type MockSource = {
  url: string;
  provider: string;
  mimeType: string;
  expectedDurationMs?: number;
  permission?: unknown;
};

const {
  findArchive,
  findJamendo,
  findFma,
  findAudius,
  previewMock,
  quickMock,
  forgetMock,
  downloaderMock,
  ytMock,
  trackAnalytics,
  stageHandlers,
  withSourcePermission,
} = vi.hoisted(() => ({
  findArchive: vi.fn(
    (_track: CanonicalTrack, ..._rest: unknown[]): MockSource | null | Promise<MockSource | null> =>
      null
  ),
  findJamendo: vi.fn(
    (_track: CanonicalTrack, ..._rest: unknown[]): MockSource | null | Promise<MockSource | null> =>
      null
  ),
  findFma: vi.fn(
    (_track: CanonicalTrack, ..._rest: unknown[]): MockSource | null | Promise<MockSource | null> =>
      null
  ),
  findAudius: vi.fn(
    async (_track: CanonicalTrack, ..._rest: unknown[]): Promise<MockSource | null> => null
  ),
  // Test fixture: a mocked provider source is permitted unless a test says
  // otherwise. Permission handling itself is covered by explicit cases.
  withSourcePermission: <T extends { permission?: unknown } | null>(source: T): T =>
    source && source.permission === undefined
      ? ({ ...source, permission: { state: 'verified_permitted' } } as T)
      : source,
  previewMock: vi.fn(),
  quickMock: vi.fn(),
  forgetMock: vi.fn(),
  downloaderMock: {
    download: vi.fn((..._args: unknown[]): Promise<NativeDownloadResult> =>
      Promise.resolve({
        localUri: 'file:///sdcard/Sinc/song.mp3',
        sizeBytes: 1234,
        durationMs: 180_000,
      })
    ),
    remove: vi.fn((..._args: unknown[]): Promise<void> => Promise.resolve()),
    recover: vi.fn(),
    ack: vi.fn((..._args: unknown[]): Promise<void> => Promise.resolve()),
    republish: vi.fn(),
  },
  ytMock: {
    available: vi.fn(() => true),
    resolveStream: vi.fn(),
    resolveByQuery: vi.fn(),
    download: vi.fn(async () => ({
      localUri: 'file:///sdcard/Sinc/dl.mp3',
      durationMs: 180000,
      mimeType: 'audio/mpeg',
    })),
  },
  trackAnalytics: vi.fn(),
  stageHandlers: [] as Array<(event: { jobId: string; stage: string }) => void>,
}));

vi.mock('../providers/download-source', () => ({
  findArchiveSource: (track: CanonicalTrack, ...rest: unknown[]) =>
    Promise.resolve(findArchive(track, ...rest)).then(withSourcePermission),
  findJamendoSource: (track: CanonicalTrack, ...rest: unknown[]) =>
    Promise.resolve(findJamendo(track, ...rest)).then(withSourcePermission),
  findFmaSource: (track: CanonicalTrack, ...rest: unknown[]) =>
    Promise.resolve(findFma(track, ...rest)).then(withSourcePermission),
  findAudiusSource: (track: CanonicalTrack, ...rest: unknown[]) =>
    Promise.resolve(findAudius(track, ...rest)).then(withSourcePermission),
  searchTitle: (title: string) => title,
  extensionForDownloadSource: (source: { url: string }) => {
    const match = /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(source.url);
    return match?.[1] ?? 'mp3';
  },
}));

vi.mock('../providers/preview', () => ({
  resolvePreviewUrl: previewMock,
}));

vi.mock('../providers/ytmusic', () => ({ resolveDirect: quickMock, forgetMatch: forgetMock }));

vi.mock('../native', () => ({
  nativeBridge: {
    player: { available: () => false },
    downloader: {
      available: () => true,
      download: downloaderMock.download,
      remove: downloaderMock.remove,
      recover: downloaderMock.recover,
      ack: downloaderMock.ack,
      republish: downloaderMock.republish,
      addProgressListener: vi.fn(() => undefined),
      removeProgressListener: vi.fn(() => undefined),
    },
    yt: ytMock,
    downloads: {
      available: () => true,
      addActionListener: vi.fn(() => () => {}),
      addYtProgressListener: vi.fn(() => () => {}),
      addStageListener: (listener: (event: { jobId: string; stage: string }) => void) => {
        stageHandlers.push(listener);
        return () => {};
      },
    },
  },
}));

vi.mock('../analytics/analytics', () => ({ track: (...a: unknown[]) => trackAnalytics(...a) }));

vi.mock('../lyrics/lyricsStore', () => ({
  useLyricsStore: {
    getState: () => ({
      loadLyrics: vi.fn(async () => null),
      getCached: () => null,
      clearLyrics: vi.fn(),
    }),
  },
  pinLyrics: vi.fn(),
  unpinLyrics: vi.fn(),
}));

function track(id: string, opts?: { permission?: boolean }): CanonicalTrack {
  return {
    id,
    title: `Track ${id}`,
    artists: [{ id: `a-${id}`, name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 180000,
    artworkUrl: undefined,
    providerIds: { itunes: id },
    explicit: false,
    // Fixture default for engine-path tests: this catalog row declares a
    // permissive license. Pass `{ permission: false }` to exercise denial.
    ...(opts?.permission === false
      ? {}
      : { providerMetadata: { downloadLicense: 'https://creativecommons.org/licenses/by/4.0/' } }),
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Holds each native transfer open so the scheduler can be observed. */
function holdDirectDownloads(): Map<string, Deferred<NativeDownloadResult>> {
  const gates = new Map<string, Deferred<NativeDownloadResult>>();
  downloaderMock.download.mockImplementation((...args: unknown[]) => {
    const jobId = args[0] as string;
    const gate = deferred<NativeDownloadResult>();
    gates.set(jobId, gate);
    return gate.promise;
  });
  return gates;
}

function completeDownload(gates: Map<string, Deferred<NativeDownloadResult>>, jobId: string): void {
  const gate = gates.get(jobId);
  if (!gate) throw new Error(`No held download for ${jobId}`);
  gate.resolve({
    localUri: `file:///data/sinc_downloads/${jobId}.mp3`,
    sizeBytes: 4321,
    durationMs: 180_000,
  });
}

function emitStage(jobId: string, stage: string): void {
  for (const handler of stageHandlers) handler({ jobId, stage });
}

function resetStore() {
  useDownloadsStore.setState({
    downloads: [],
    downloadedIds: new Set<string>(),
    pausedIds: new Set<string>(),
  });
}

beforeEach(() => {
  useDownloadPreferences.setState({ atOnce: 2 });
  resetDownloadQueueForTests();
  resetStore();
  resetDirectSourceMissCache();
  findArchive.mockReset();
  findJamendo.mockReset();
  findFma.mockReset();
  previewMock.mockReset();
  forgetMock.mockReset();
  quickMock.mockReset();
  quickMock.mockRejectedValue(new Error('no certain match'));
  previewMock.mockResolvedValue(null);
  downloaderMock.download.mockReset();
  downloaderMock.download.mockImplementation(async () => ({
    localUri: 'file:///sdcard/Sinc/song.mp3',
    sizeBytes: 1234,
    durationMs: 180_000,
  }));
  downloaderMock.remove.mockReset();
  downloaderMock.remove.mockImplementation(async () => undefined);
  downloaderMock.recover.mockReset();
  downloaderMock.recover.mockResolvedValue(null);
  downloaderMock.ack.mockReset();
  downloaderMock.ack.mockImplementation(async () => undefined);
  downloaderMock.republish.mockReset();
  downloaderMock.republish.mockResolvedValue(null);
  ytMock.available.mockClear();
  ytMock.download.mockClear();
  trackAnalytics.mockClear();
});

describe('download file names', () => {
  it('keeps the source container instead of forcing .mp3', () => {
    const t = track('itunes:names');
    expect(safeFileName(t, 'ogg')).toMatch(/\.ogg$/);
    expect(publicFileName(t, 'flac')).toBe('Track itunes names.flac');
    expect(safeFileName(t, 'mp4')).toMatch(/\.mp4$/);
  });
});

describe('downloadsStore (local)', () => {
  it('downloads through a direct Archive source via the native downloader', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));

    const record = useDownloadsStore.getState().getDownload('itunes:1');
    expect(record?.phase).toBe('completed');
    expect(record?.provider).toBe('archive');
    expect(record?.localUri).toBe('file:///sdcard/Sinc/song.mp3');
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().isDownloaded('itunes:1')).toBe(true);
    expect(trackAnalytics).toHaveBeenCalledWith('download:complete', 'itunes:1', expect.anything());
  });

  it('names and tags a direct download with its real container', async () => {
    const t = {
      ...track('itunes:ogg'),
      artworkUrl: 'https://images.test/cover.jpg',
    };
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.ogg',
      provider: 'archive',
      mimeType: 'audio/ogg',
    });
    downloaderMock.download.mockResolvedValueOnce({
      localUri: 'file:///data/sinc_downloads/song.ogg',
      sizeBytes: 4321,
      durationMs: 180_000,
      mimeType: 'audio/ogg',
      publishedName: 'Track itunes:ogg.ogg',
    });

    await useDownloadsStore.getState().downloadTrack(t);

    const call = downloaderMock.download.mock.calls[0] as unknown as [
      string,
      string,
      unknown,
      string,
      { publicFileName?: string; artworkUrl?: string },
      boolean,
    ];
    expect(call[3]).toBe(safeFileName(t, 'ogg'));
    expect(call[4].publicFileName).toBe(publicFileName(t, 'ogg'));
    expect(call[4].artworkUrl).toBe('https://images.test/cover.jpg');
    expect(useDownloadsStore.getState().getDownload(t.id)?.publishedName).toBe(
      'Track itunes:ogg.ogg'
    );
  });

  it('falls back to the on-device yt-dlp engine without any direct source', async () => {
    findArchive.mockResolvedValueOnce(null);
    findJamendo.mockResolvedValueOnce(null);
    findFma.mockResolvedValueOnce(null);
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));

    const record = useDownloadsStore.getState().getDownload('itunes:1');
    expect(record?.phase).toBe('completed');
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    const called = ytMock.download.mock.calls[0] as unknown as [
      string,
      string,
      string,
      number,
      unknown,
    ];
    expect(called[0]).toBe(jobIdForTrack(track('itunes:1')));
    expect(called[1]).toContain('Artist');
    expect(called[1]).toContain('Track itunes:1');
    expect(called[2]).toBe(safeFileName(track('itunes:1')));
  });

  it('ignores unverified provider URLs and resolves by strict search instead', async () => {
    const t = track('youtube:1');
    t.providerIds.soundcloud = 'https://soundcloud.com/a/b';
    findArchive.mockResolvedValueOnce(null);
    await useDownloadsStore.getState().downloadTrack(t);

    const called = ytMock.download.mock.calls[0] as unknown as [
      string,
      string,
      string,
      number,
      unknown,
    ];
    // A catalog provider id can point at a cover/re-upload; the engine must
    // search and validate the candidate instead of downloading it blindly.
    expect(called[1]).toContain('Artist');
    expect(called[1]).toContain('Track youtube:1');
    expect(called[4]).toBeNull();
  });

  it('does not duplicate in-flight downloads', async () => {
    const t = track('itunes:9');
    findArchive.mockImplementation(async () => null);
    const first = useDownloadsStore.getState().downloadTrack(t);
    void useDownloadsStore.getState().downloadTrack(t);
    await first;
    const full = useDownloadsStore.getState().downloads;
    expect(full.filter((d) => d.track.id === 'itunes:9')).toHaveLength(1);
  });

  describe('the quick lookup', () => {
    const found = {
      uri: 'https://rr1.googlevideo.com/videoplayback?clen=5&mime=audio%2Fmp4',
      videoId: 'abcdefghijk',
      quality: 'high',
      provider: 'youtube-music',
    };
    const addressOf = (call: number) => (ytMock.download.mock.calls as unknown[][])[call]?.[4];

    it('downloads what it finds without asking the archives', async () => {
      quickMock.mockResolvedValueOnce(found);
      await useDownloadsStore.getState().downloadTrack(track('itunes:quick'));

      expect(addressOf(0)).toBe(`${found.uri}#source=abcdefghijk`);
      expect(findArchive).not.toHaveBeenCalled();
      expect(useDownloadsStore.getState().getDownload('itunes:quick')?.phase).toBe('completed');
    });

    it('lets the tool search when its find is the wrong recording', async () => {
      quickMock.mockResolvedValue(found);
      ytMock.download.mockRejectedValueOnce(
        Object.assign(new Error('AUDIO_MISMATCH'), { code: 'AUDIO_MISMATCH' })
      );
      await useDownloadsStore.getState().downloadTrack(track('itunes:quick-wrong'));

      expect(ytMock.download).toHaveBeenCalledTimes(2);
      expect(addressOf(1)).toBeNull();
      expect(quickMock).toHaveBeenCalledTimes(1);
      expect(forgetMock).toHaveBeenCalledWith('itunes:quick-wrong');
    });

    it('stays out of downloads that may not use it', async () => {
      await useDownloadsStore
        .getState()
        .downloadTrack(track('itunes:quick-no'), { allowEngine: false });
      expect(quickMock).not.toHaveBeenCalled();
    });

    it('waits for slow archives only when nothing else has the song', async () => {
      vi.useFakeTimers();
      try {
        const slow = deferred<MockSource | null>();
        findArchive.mockReturnValueOnce(slow.promise);
        ytMock.download.mockRejectedValueOnce(
          new Error('No downloadable source was found for this track')
        );
        const pending = useDownloadsStore.getState().downloadTrack(track('itunes:slow-archive'));
        await vi.advanceTimersByTimeAsync(3_000);
        expect(ytMock.download).toHaveBeenCalledTimes(1);
        slow.resolve({
          url: 'https://archive.org/download/x/late.mp3',
          provider: 'archive',
          mimeType: 'audio/mpeg',
        });
        await vi.advanceTimersByTimeAsync(0);
        await pending;
        expect(useDownloadsStore.getState().getDownload('itunes:slow-archive')?.provider).toBe(
          'archive'
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('sources, connection and recovery', () => {
    const rejected = (code: string) => Object.assign(new Error('refused'), { code });
    const row = (id: string) => useDownloadsStore.getState().getDownload(id);

    it('tries up to two more uploads after a refused one', async () => {
      ytMock.download
        .mockRejectedValueOnce(rejected('AUDIO_MISMATCH'))
        .mockRejectedValueOnce(rejected('SOURCE_REJECTED'));
      await useDownloadsStore.getState().downloadTrack(track('itunes:third'));
      expect(ytMock.download).toHaveBeenCalledTimes(3);
      expect(row('itunes:third')?.phase).toBe('completed');
    });

    it('stops after three refused uploads', async () => {
      for (let i = 0; i < 3; i += 1) {
        ytMock.download.mockRejectedValueOnce(rejected('SOURCE_REJECTED'));
      }
      await useDownloadsStore.getState().downloadTrack(track('itunes:none'));
      expect(ytMock.download).toHaveBeenCalledTimes(3);
      expect(row('itunes:none')).toMatchObject({
        phase: 'failed',
        failureCategory: 'DURATION_MISMATCH',
      });
    });

    it('downloads without the preview when its provider is down, and says so', async () => {
      previewMock.mockRejectedValue(rejected('PREVIEW_FETCH_FAILED'));
      await useDownloadsStore.getState().downloadTrack(track('itunes:no-preview'));
      expect(previewMock).toHaveBeenCalledTimes(2);
      expect(row('itunes:no-preview')).toMatchObject({
        phase: 'completed',
        verificationStatus: 'unverified',
        verificationReason: expect.stringContaining('could not be reached'),
      });
    });

    it('gives up on unreachable lookups while the device is online', async () => {
      const id = 'itunes:unreachable';
      for (let i = 0; i < 6; i += 1) {
        ytMock.download.mockRejectedValueOnce(
          new Error('Network was unreachable during the source lookup')
        );
      }
      await useDownloadsStore.getState().downloadTrack(track(id));
      for (let i = 0; i < 5; i += 1) {
        expect(row(id)).toMatchObject({ phase: 'source', networkWaits: i + 1 });
        await useDownloadsStore.getState().resumeWaiting();
      }
      expect(row(id)?.phase).toBe('failed');
      expect(row(id)?.error).toMatch(/check your internet/i);
      expect(ytMock.download).toHaveBeenCalledTimes(6);

      // A tap starts over instead of failing on the spent count.
      await useDownloadsStore.getState().retryDownload(row(id)!.jobId);
      expect(row(id)?.phase).toBe('completed');
    });

    it('resumes a download paused by lost Wi-Fi, also after a restart', async () => {
      const id = 'itunes:wifi';
      findArchive.mockResolvedValue({
        url: 'https://archive.org/download/x/wifi.mp3',
        provider: 'archive',
        mimeType: 'audio/mpeg',
      });
      const gates = holdDirectDownloads();
      const first = useDownloadsStore.getState().downloadTrack(track(id));
      await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(1));
      const { jobId } = row(id)!;
      try {
        await handleConnectionChange({ isConnected: false });
        expect(useDownloadsStore.getState().pausedIds.has(jobId)).toBe(true);
        expect(row(id)?.pausedForPolicy).toBe(true);
        gates.get(jobId)!.reject(rejected('DOWNLOAD_CANCELLED'));
        await first;

        // Restart: only what was persisted survives.
        const saved = normalizePersistedDownloads(
          JSON.parse(JSON.stringify(useDownloadsStore.getState().downloads))
        );
        resetDownloadQueueForTests();
        useDownloadsStore.setState({ downloads: saved, pausedIds: new Set([jobId]) });
        await useDownloadsStore.getState().resumeInFlight();
        expect(downloaderMock.download).toHaveBeenCalledTimes(1);

        const resumed = handleConnectionChange({ isConnected: true, type: 'wifi' });
        await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
        // The old partial file cannot be trusted after a restart.
        expect(downloaderMock.download.mock.calls[1]?.[5]).toBe(false);
        completeDownload(gates, jobId);
        await resumed;
        expect(row(id)?.phase).toBe('completed');
        expect(row(id)?.pausedForPolicy).toBeUndefined();
      } finally {
        await handleConnectionChange({ isConnected: true, type: 'wifi' });
      }
    });

    it('never resumes a download the user paused', async () => {
      const t = track('itunes:user-pause');
      const jobId = jobIdForTrack(t);
      useDownloadsStore.setState({
        downloads: [{ jobId, track: t, phase: 'transfer', progress: 5, createdAt: 1 }],
        pausedIds: new Set([jobId]),
      });
      await handleConnectionChange({ isConnected: false });
      await handleConnectionChange({ isConnected: true, type: 'wifi' });
      await useDownloadsStore.getState().resumeInFlight();
      expect(useDownloadsStore.getState().pausedIds.has(jobId)).toBe(true);
      expect(ytMock.download).not.toHaveBeenCalled();
    });

    it('saves lyrics and Canvas for a download recovered after a crash', async () => {
      const t = track('itunes:recovered');
      useDownloadsStore.setState({
        downloads: [
          {
            jobId: jobIdForTrack(t),
            track: t,
            phase: 'publishing',
            progress: 99,
            createdAt: 1,
            requestedAssets: { lyrics: true, canvas: true },
            lyricsAsset: { state: 'waiting' },
            canvasAsset: { state: 'waiting' },
          },
        ],
      });
      downloaderMock.recover.mockResolvedValueOnce({ localUri: 'file:///x.mp3', sizeBytes: 1 });
      await useDownloadsStore.getState().resumeInFlight();
      await vi.waitFor(() => {
        expect(row(t.id)?.lyricsAsset?.state).toBe('failed');
        expect(row(t.id)?.canvasAsset?.state).toBe('unavailable');
      });
      expect(row(t.id)?.phase).toBe('completed');
    });
  });

  it('caps concurrent transfers at two and marks overflow as queued', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockImplementation(async (candidate: CanonicalTrack) => ({
      url: `https://archive.org/download/${candidate.id}.mp3`,
      provider: 'archive',
      mimeType: 'audio/mpeg',
    }));
    const tracks = ['queue-a', 'queue-b', 'queue-c'].map((id) => track(id));
    const pending = tracks.map((candidate) =>
      useDownloadsStore.getState().downloadTrack(candidate)
    );

    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    expect(useDownloadsStore.getState().getDownload('queue-a')?.phase).toBe('transfer');
    expect(useDownloadsStore.getState().getDownload('queue-b')?.phase).toBe('transfer');
    expect(useDownloadsStore.getState().getDownload('queue-c')?.phase).toBe('queued');

    completeDownload(gates, jobIdForTrack(tracks[0]));
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(3));
    expect(useDownloadsStore.getState().getDownload('queue-c')?.phase).toBe('transfer');

    completeDownload(gates, jobIdForTrack(tracks[1]));
    completeDownload(gates, jobIdForTrack(tracks[2]));
    await Promise.all(pending);
    expect(useDownloadsStore.getState().downloads.every((d) => d.phase === 'completed')).toBe(true);
  });

  it('starts more songs at once as soon as the setting allows it', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockImplementation(async (candidate: CanonicalTrack) => ({
      url: `https://archive.org/download/${candidate.id}.mp3`,
      provider: 'archive',
      mimeType: 'audio/mpeg',
    }));
    const tracks = ['more-a', 'more-b', 'more-c', 'more-d', 'more-e'].map((id) => track(id));
    const pending = tracks.map((candidate) =>
      useDownloadsStore.getState().downloadTrack(candidate)
    );
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    useDownloadPreferences.getState().setAtOnce(4);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(4));
    expect(useDownloadsStore.getState().getDownload('more-e')?.phase).toBe('queued');
    for (const one of tracks.slice(0, 4)) completeDownload(gates, jobIdForTrack(one));
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(5));
    completeDownload(gates, jobIdForTrack(tracks[4]));
    await Promise.all(pending);
  });

  it('lets other songs download while refused ones wait, and asks for less', async () => {
    vi.useFakeTimers();
    try {
      useDownloadPreferences.setState({ atOnce: 4 });
      findArchive.mockResolvedValue(null);
      const refusals = new Set(['wait-a', 'wait-b', 'wait-c', 'wait-d'].map((id) => track(id).id));
      const refused = new Set(
        ['wait-a', 'wait-b', 'wait-c', 'wait-d'].map((id) => jobIdForTrack(track(id)))
      );
      let running = 0;
      let mostLater = 0;
      ytMock.download.mockImplementation(async (...args: unknown[]) => {
        const jobId = String(args[0]);
        if (refused.delete(jobId)) {
          throw Object.assign(new Error('HTTP Error 403'), { code: 'SOURCE_REFUSED' });
        }
        running += 1;
        mostLater = Math.max(mostLater, running);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        running -= 1;
        return { localUri: `file:///x/${jobId}.m4a`, durationMs: 180_000, mimeType: 'audio/mp4' };
      });
      const others = ['next-a', 'next-b', 'next-c'];
      const pending = [...refusals, ...others].map((id) =>
        useDownloadsStore.getState().downloadTrack(track(id))
      );
      // Long before the refused ones may try again.
      await vi.advanceTimersByTimeAsync(20_000);
      const phase = (id: string) => useDownloadsStore.getState().getDownload(id)?.phase;
      expect(others.map(phase)).toEqual(['completed', 'completed', 'completed']);
      expect([...refusals].map(phase)).toEqual(['source', 'source', 'source', 'source']);
      expect(mostLater).toBe(2);
      expect(downloadLimit()).toBe(2);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await Promise.all(pending);
      expect([...refusals].every((id) => phase(id) === 'completed')).toBe(true);
      expect(mostLater).toBe(2);
      expect(downloadLimit()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps every overflow download queued instead of failing it', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockImplementation(async (candidate: CanonicalTrack) => ({
      url: `https://archive.org/download/${candidate.id}.mp3`,
      provider: 'archive',
      mimeType: 'audio/mpeg',
    }));
    const tracks = ['overflow-a', 'overflow-b', 'overflow-c', 'overflow-d', 'overflow-e'].map(
      (id) => track(id)
    );
    const pending = tracks.map((candidate) =>
      useDownloadsStore.getState().downloadTrack(candidate)
    );

    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    const records = useDownloadsStore.getState().downloads;
    expect(records.filter((record) => record.phase === 'transfer')).toHaveLength(2);
    expect(records.filter((record) => record.phase === 'queued')).toHaveLength(3);
    expect(records.filter((record) => record.phase === 'failed')).toHaveLength(0);

    const queued = records.filter((record) => record.phase === 'queued');
    for (const record of queued) {
      await useDownloadsStore.getState().cancelDownload(record.jobId);
    }
    for (const record of records.filter((record) => record.phase === 'transfer')) {
      completeDownload(gates, record.jobId);
    }
    await Promise.all(pending);

    expect(useDownloadsStore.getState().downloads.filter((d) => d.phase === 'failed')).toHaveLength(
      0
    );
  });

  it('reports post-transfer stages monotonically and ignores stale events', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/staged.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    const t = track('itunes:staged');
    const pending = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(1));
    const jobId = jobIdForTrack(t);

    useDownloadsStore.setState((state) => ({
      downloads: state.downloads.map((d) =>
        d.jobId === jobId ? { ...d, attempts: 2, retryAt: Date.now() + 15_000 } : d
      ),
    }));
    emitStage(jobId, 'processing');
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('processing');
    expect(useDownloadsStore.getState().getDownload(t.id)?.attempts).toBe(0);
    expect(useDownloadsStore.getState().getDownload(t.id)?.retryAt).toBeUndefined();
    emitStage(jobId, 'tagging');
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('tagging');
    emitStage(jobId, 'validating');
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('validating');
    // Late, duplicate and malformed events must not move the row backwards.
    emitStage(jobId, 'tagging');
    emitStage(jobId, 'processing');
    emitStage(jobId, 'not-a-stage');
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('validating');

    // A re-resolved engine transfer resets the stage sequence for this job.
    useDownloadsStore.getState().setPhaseTransfer(jobId);
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('transfer');
    emitStage(jobId, 'processing');
    emitStage(jobId, 'tagging');
    emitStage(jobId, 'validating');
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('validating');

    completeDownload(gates, jobId);
    await pending;
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
    emitStage(jobId, 'validating');
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('starts a user tap before an earlier bulk import', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockImplementation(async (candidate: CanonicalTrack) => ({
      url: `https://archive.org/download/${candidate.id}.mp3`,
      provider: 'archive',
      mimeType: 'audio/mpeg',
    }));
    const [activeA, activeB, bulk, userTap] = ['prio-a', 'prio-b', 'prio-bulk', 'prio-user'].map(
      (id) => track(id)
    );
    const pending = [
      useDownloadsStore.getState().downloadTrack(activeA),
      useDownloadsStore.getState().downloadTrack(activeB),
    ];
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));

    pending.push(useDownloadsStore.getState().downloadTrack(bulk, { priority: 'bulk' }));
    pending.push(useDownloadsStore.getState().downloadTrack(userTap));
    await vi.waitFor(() => {
      expect(useDownloadsStore.getState().getDownload(bulk.id)?.phase).toBe('queued');
      expect(useDownloadsStore.getState().getDownload(userTap.id)?.phase).toBe('queued');
    });

    completeDownload(gates, jobIdForTrack(activeA));
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(3));
    const thirdJobId = downloaderMock.download.mock.calls[2][0] as string;
    expect(thirdJobId).toBe(jobIdForTrack(userTap));
    expect(useDownloadsStore.getState().getDownload(bulk.id)?.phase).toBe('queued');

    completeDownload(gates, jobIdForTrack(activeB));
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(4));
    expect(downloaderMock.download.mock.calls[3][0]).toBe(jobIdForTrack(bulk));

    completeDownload(gates, jobIdForTrack(userTap));
    completeDownload(gates, jobIdForTrack(bulk));
    await Promise.all(pending);
    expect(useDownloadsStore.getState().getDownload(userTap.id)?.phase).toBe('completed');
    expect(useDownloadsStore.getState().getDownload(bulk.id)?.phase).toBe('completed');
  });

  it('falls back to the on-device engine for bulk imports when no direct source exists', async () => {
    const t = track('itunes:bulk-engine-fallback');
    findArchive.mockResolvedValue(null);

    await useDownloadsStore.getState().downloadTrack(t, { priority: 'bulk' });

    expect(ytMock.download).toHaveBeenCalledTimes(1);
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.requestType).toBe('bulk');
    expect(record?.allowEngine).toBe(true);
    expect(record?.phase).toBe('completed');
  });

  it('discloses the on-device engine fallback for an individual download', async () => {
    const t = track('itunes:individual-engine');
    findArchive.mockResolvedValue(null);
    const gate = deferred<{ localUri: string; durationMs: number; mimeType: string }>();
    ytMock.download.mockImplementationOnce(() => gate.promise);

    const pending = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => expect(ytMock.download).toHaveBeenCalledTimes(1));
    const waiting = useDownloadsStore.getState().getDownload(t.id);
    expect(waiting?.allowEngine).toBe(true);
    expect(waiting?.provider).toBe('youtube');
    expect(waiting?.error).toMatch(/on-device engine/);

    gate.resolve({
      localUri: 'file:///sdcard/Sinc/individual.mp3',
      durationMs: 180_000,
      mimeType: 'audio/mpeg',
    });
    await pending;
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('keeps an explicit no-engine policy when Retry All retries a bulk failure', async () => {
    const t = track('itunes:bulk-retry-all');
    findArchive.mockResolvedValue(null);
    await useDownloadsStore.getState().downloadTrack(t, { priority: 'bulk', allowEngine: false });
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('failed');

    await useDownloadsStore.getState().retryDownload(jobIdForTrack(t), { allowEngine: false });

    expect(ytMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('failed');
    expect(record?.error).toMatch(/Bulk downloads do not use the on-device engine/);
  });

  it('keeps the bulk no-fallback policy across restart', async () => {
    const t = track('itunes:bulk-restart');
    useDownloadsStore.setState({
      downloads: [
        {
          jobId: jobIdForTrack(t),
          track: t,
          phase: 'source',
          progress: 0,
          createdAt: Date.now(),
          allowEngine: false,
        },
      ],
    });
    findArchive.mockResolvedValue(null);

    await useDownloadsStore.getState().resumeInFlight();

    expect(ytMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('failed');
    expect(record?.error).toMatch(/Bulk downloads do not use the on-device engine/);
  });

  it('cancels a queued download before it reaches the native bridge', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockImplementation(async (candidate: CanonicalTrack) => ({
      url: `https://archive.org/download/${candidate.id}.mp3`,
      provider: 'archive',
      mimeType: 'audio/mpeg',
    }));
    const tracks = ['cancel-q-a', 'cancel-q-b', 'cancel-q-c'].map((id) => track(id));
    const first = useDownloadsStore.getState().downloadTrack(tracks[0]);
    const second = useDownloadsStore.getState().downloadTrack(tracks[1]);
    const third = useDownloadsStore.getState().downloadTrack(tracks[2]);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    const queued = useDownloadsStore.getState().getDownload(tracks[2].id)!;
    expect(queued.phase).toBe('queued');

    await useDownloadsStore.getState().cancelDownload(queued.jobId);
    await third;
    expect(useDownloadsStore.getState().getDownload(tracks[2].id)).toBeUndefined();
    expect(downloaderMock.download).toHaveBeenCalledTimes(2);

    completeDownload(gates, jobIdForTrack(tracks[0]));
    completeDownload(gates, jobIdForTrack(tracks[1]));
    await Promise.all([first, second]);
  });

  it('waits for canceled-job cleanup before starting a re-download', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/recleanup.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    const t = track('itunes:recleanup');
    const jobId = jobIdForTrack(t);
    const first = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(1));

    const removeGate = deferred<void>();
    downloaderMock.remove.mockImplementationOnce(() => removeGate.promise);
    const canceled = useDownloadsStore.getState().cancelDownload(jobId);
    await vi.waitFor(() => expect(downloaderMock.remove).toHaveBeenCalledTimes(1));

    gates
      .get(jobId)!
      .reject(Object.assign(new Error('Download cancelled'), { code: 'DOWNLOAD_CANCELLED' }));
    await first;

    const second = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() =>
      expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('queued')
    );
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);

    removeGate.resolve(undefined);
    await canceled;
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    completeDownload(gates, jobId);
    await second;
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('keeps a paused queued download out of the scheduler until resumed', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockImplementation(async (candidate: CanonicalTrack) => ({
      url: `https://archive.org/download/${candidate.id}.mp3`,
      provider: 'archive',
      mimeType: 'audio/mpeg',
    }));
    const tracks = ['pause-q-a', 'pause-q-b', 'pause-q-c'].map((id) => track(id));
    const first = useDownloadsStore.getState().downloadTrack(tracks[0]);
    const second = useDownloadsStore.getState().downloadTrack(tracks[1]);
    const third = useDownloadsStore.getState().downloadTrack(tracks[2]);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    const queued = useDownloadsStore.getState().getDownload(tracks[2].id)!;
    expect(queued.phase).toBe('queued');

    await useDownloadsStore.getState().pauseDownload(queued.jobId);
    await third;
    expect(useDownloadsStore.getState().pausedIds.has(queued.jobId)).toBe(true);

    completeDownload(gates, jobIdForTrack(tracks[0]));
    await vi.waitFor(() =>
      expect(useDownloadsStore.getState().getDownload(tracks[1].id)?.phase).toBe('transfer')
    );
    expect(downloaderMock.download).toHaveBeenCalledTimes(2);

    const resumed = useDownloadsStore.getState().resumeDownload(queued.jobId);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(3));
    expect(useDownloadsStore.getState().getDownload(tracks[2].id)?.phase).toBe('transfer');

    completeDownload(gates, jobIdForTrack(tracks[1]));
    completeDownload(gates, jobIdForTrack(tracks[2]));
    await Promise.all([first, second, resumed]);
    expect(useDownloadsStore.getState().getDownload(tracks[2].id)?.phase).toBe('completed');
  });

  it('removes a completed download and its file', async () => {
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockResolvedValueOnce({
      localUri: 'file:///sdcard/Sinc/song.mp3',
      sizeBytes: 1234,
      durationMs: 180_000,
      publishedName: 'Track itunes 1.mp3',
      publishedUri: 'content://media/external/audio/media/42',
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));
    const record = useDownloadsStore.getState().getDownload('itunes:1')!;

    await useDownloadsStore.getState().removeDownload(record.jobId);
    expect(useDownloadsStore.getState().getDownload('itunes:1')).toBeUndefined();
    // Exact MediaStore identity is passed through so cleanup cannot delete a
    // different song that happens to share the title.
    expect(downloaderMock.remove).toHaveBeenCalledWith(
      record.jobId,
      'song.mp3',
      'Track itunes 1.mp3',
      'content://media/external/audio/media/42'
    );
  });

  it('rejects a direct download whose probed duration is wrong', () => {
    expect(isBadDownloadDuration(30_000, null)).toBe(true); // preview-length
    // A missing probe is metadata unavailable, not proof of a bad file: it is
    // published as unverified instead of being deleted and redownloaded.
    expect(isBadDownloadDuration(0, 180_000)).toBe(false);
    expect(validateDownloadDuration(0, 180_000).status).toBe('validation_unverified');
    expect(validateDownloadDuration(0, 180_000).reason).toBe('metadata_unavailable');
    expect(isBadDownloadDuration(180_000, undefined)).toBe(false);
    expect(isBadDownloadDuration(180_000, 180_000)).toBe(false);
    expect(isBadDownloadDuration(174_000, 175_000)).toBe(false); // 1s intro difference
    expect(isBadDownloadDuration(30_000, 180_000)).toBe(true); // 0.17x of expected
    expect(isBadDownloadDuration(198_000, 210_000)).toBe(true); // 12s off a 3:30 track
    expect(isBadDownloadDuration(500_000, 180_000)).toBe(true); // 2.8x of expected
    expect(isBadDownloadDuration(25 * 60 * 1000, null)).toBe(true); // 25min song?
    expect(isBadDownloadDuration(10 * 60 * 1000, null)).toBe(false);
  });

  it('falls through to yt-dlp when a direct source downloads a bad-length file', async () => {
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      expectedDurationMs: 180_000,
    });
    downloaderMock.download.mockResolvedValueOnce({
      localUri: 'file:///sdcard/Sinc/song.mp3',
      sizeBytes: 999,
      durationMs: 30_000, // probed: a preview/compilation segment, not the song
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));

    expect(downloaderMock.remove).toHaveBeenCalledTimes(1); // bad file cleaned up
    expect(ytMock.download).toHaveBeenCalledTimes(1); // fell through to the engine
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('completed');
  });

  it('falls through to yt-dlp when the native layer rejects the direct file length', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/wrong-song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      expectedDurationMs: 180_000,
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error('Downloaded file does not match the requested track length'), {
        code: 'DOWNLOAD_UNVERIFIED',
      })
    );
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));

    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('completed');
  });

  it('records verification honestly instead of assuming a completed file was verified', async () => {
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/verify.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockResolvedValueOnce({
      localUri: 'file:///sdcard/Sinc/verify-a.mp3',
      sizeBytes: 100,
      durationMs: 180_000,
      verificationStatus: 'verified',
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:verified'));
    expect(useDownloadsStore.getState().getDownload('itunes:verified')?.verificationStatus).toBe(
      'verified'
    );

    downloaderMock.download.mockResolvedValueOnce({
      localUri: 'file:///sdcard/Sinc/verify-b.mp3',
      sizeBytes: 100,
      durationMs: 180_000,
      // Older/partial native results omit the field: unverified, not verified.
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:unverified'));
    expect(useDownloadsStore.getState().getDownload('itunes:unverified')?.verificationStatus).toBe(
      'unverified'
    );
  });

  it('passes the trusted catalog preview to the direct and engine tiers', async () => {
    previewMock.mockResolvedValueOnce('https://preview.test/track.m4a');
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:preview-direct'));
    expect(downloaderMock.download.mock.calls[0][4]).toMatchObject({
      previewUrl: 'https://preview.test/track.m4a',
    });

    resetStore();
    findArchive.mockResolvedValueOnce(null);
    findJamendo.mockResolvedValueOnce(null);
    findFma.mockResolvedValueOnce(null);
    previewMock.mockResolvedValueOnce('https://preview.test/track2.m4a');
    await useDownloadsStore.getState().downloadTrack(track('itunes:preview-engine'));
    const called = ytMock.download.mock.calls[0] as unknown[];
    expect(called[11]).toBe('https://preview.test/track2.m4a');
  });

  it('falls through to yt-dlp when the direct audio fails fingerprint verification', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/wrong-recording.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error('Downloaded audio does not match the selected recording'), {
        code: 'DOWNLOAD_FINGERPRINT_MISMATCH',
      })
    );
    await useDownloadsStore.getState().downloadTrack(track('itunes:fingerprint-direct'));

    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload('itunes:fingerprint-direct')?.phase).toBe(
      'completed'
    );
  });

  it('retries the engine once without the rejected direct source after a fingerprint mismatch', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/wrong-recording.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error(''), { code: 'DOWNLOAD_FINGERPRINT_MISMATCH' })
    );
    ytMock.download
      .mockRejectedValueOnce(
        Object.assign(new Error(''), { code: 'DOWNLOAD_FINGERPRINT_MISMATCH' })
      )
      .mockResolvedValueOnce({
        localUri: 'file:///sdcard/Sinc/right.mp3',
        durationMs: 180_000,
        mimeType: 'audio/mpeg',
      });

    await useDownloadsStore.getState().downloadTrack(track('itunes:fingerprint-retry'));

    // The direct source is not searched or downloaded again; the engine gets
    // one fresh resolution and succeeds.
    expect(findArchive).toHaveBeenCalledTimes(1);
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).toHaveBeenCalledTimes(2);
    expect(useDownloadsStore.getState().getDownload('itunes:fingerprint-retry')?.phase).toBe(
      'completed'
    );
  });

  it('classifies fingerprint rejections from both the code and the message', () => {
    expect(
      isFingerprintError(Object.assign(new Error(''), { code: 'DOWNLOAD_FINGERPRINT_MISMATCH' }))
    ).toBe(true);
    expect(isFingerprintError(new Error('Could not verify DOWNLOAD_FINGERPRINT_UNAVAILABLE'))).toBe(
      true
    );
    expect(isFingerprintError(new Error('HTTP_500'))).toBe(false);
    expect(isFingerprintError(Object.assign(new Error(''), { code: 'HTTP_401' }))).toBe(false);
  });

  it('separates an audio mismatch from preview/decode infrastructure failures', () => {
    expect(isAudioMismatchError(Object.assign(new Error(''), { code: 'AUDIO_MISMATCH' }))).toBe(
      true
    );
    expect(
      isAudioMismatchError(Object.assign(new Error(''), { code: 'PREVIEW_FETCH_FAILED' }))
    ).toBe(false);
    expect(
      isVerificationInfraError(Object.assign(new Error(''), { code: 'PREVIEW_FETCH_FAILED' }))
    ).toBe(true);
    expect(
      isVerificationInfraError(
        Object.assign(new Error(''), { code: 'DOWNLOAD_AUDIO_DECODE_FAILED' })
      )
    ).toBe(true);
    expect(isVerificationInfraError(Object.assign(new Error(''), { code: 'AUDIO_MISMATCH' }))).toBe(
      false
    );
  });

  it('falls back to yt-dlp when the direct source transfer fails with an HTTP error', async () => {
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error('HTTP_401'), { code: 'HTTP_401' })
    );
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));

    // The file host rejected the url, so the engine tier must rescue the job.
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('completed');
  });

  it('falls back to yt-dlp when the bridge error carries the status in code with an empty message', async () => {
    // RN bridge rejects carry `code: 'HTTP_401'` and an EMPTY message.
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error(''), { code: 'HTTP_401' })
    );
    await useDownloadsStore.getState().downloadTrack(track('itunes:empty-message'));

    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload('itunes:empty-message')?.phase).toBe(
      'completed'
    );
  });

  it('parks the job instead of failing when the link collapses during the engine lookup', async () => {
    // Flapping Wi-Fi: DNS/route gone — the engine lookup can't run, which is
    // not a verdict about the track. The job must wait, not die.
    findArchive.mockResolvedValue(null);
    findJamendo.mockResolvedValue(null);
    findFma.mockResolvedValue(null);
    ytMock.download.mockRejectedValueOnce(
      new Error('Network was unreachable during the source lookup')
    );
    await useDownloadsStore.getState().downloadTrack(track('itunes:park'));

    const row = useDownloadsStore.getState().getDownload('itunes:park');
    expect(row?.phase).toBe('source');
    expect(row?.error).toBe('Waiting for connection…');
    expect(row?.phase).not.toBe('failed');

    // Regression: Pause must work on parked rows (no active worker) — the
    // old activeJobs guard made the button a dead no-op while the park
    // poller kept reviving the job against the user's wishes.
    await useDownloadsStore.getState().pauseDownload(row!.jobId);
    expect(useDownloadsStore.getState().pausedIds.has(row!.jobId)).toBe(true);

    // And resume brings it back.
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().resumeDownload(row!.jobId);
    expect(useDownloadsStore.getState().getDownload('itunes:park')?.phase).toBe('completed');
  });

  it('resumes a direct transfer from the original URL instead of re-searching', async () => {
    const sourceA = {
      url: 'https://archive.org/download/a/a.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      expectedDurationMs: 180_000,
    };
    findArchive.mockResolvedValueOnce(sourceA);
    downloaderMock.download.mockRejectedValueOnce(
      new Error('network unreachable during direct transfer')
    );

    await useDownloadsStore.getState().downloadTrack(track('itunes:resume-direct'));
    const row = useDownloadsStore.getState().getDownload('itunes:resume-direct');
    expect(row?.phase).toBe('source');
    expect(row?.error).toBe('Waiting for connection…');
    expect(findArchive).toHaveBeenCalledTimes(1);

    await useDownloadsStore.getState().pauseDownload(row!.jobId);
    // If the provider were searched again it would return a different upload;
    // the resume must keep appending to the part from the original URL.
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/b/b.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      expectedDurationMs: 180_000,
    });
    await useDownloadsStore.getState().resumeDownload(row!.jobId);

    expect(findArchive).toHaveBeenCalledTimes(1);
    const secondCall = downloaderMock.download.mock.calls[1] as unknown as [
      string,
      string,
      unknown,
      unknown,
      unknown,
      boolean,
    ];
    expect(secondCall[1]).toBe(sourceA.url);
    expect(secondCall[5]).toBe(true);
    expect(useDownloadsStore.getState().getDownload('itunes:resume-direct')?.phase).toBe(
      'completed'
    );
  });

  it('removeDownload drops the row and cleans native files', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().downloadTrack(track('itunes:rm'));
    expect(useDownloadsStore.getState().isDownloaded('itunes:rm')).toBe(true);

    await useDownloadsStore.getState().removeDownload(jobIdForTrack(track('itunes:rm')));
    expect(downloaderMock.remove).toHaveBeenCalled();
    expect(useDownloadsStore.getState().getDownload('itunes:rm')).toBeUndefined();
    expect(useDownloadsStore.getState().isDownloaded('itunes:rm')).toBe(false);
  });

  it('removeDownload is a no-op for unknown job ids', async () => {
    await expect(
      useDownloadsStore.getState().removeDownload('missing-job')
    ).resolves.toBeUndefined();
  });

  it('cancelDownload cleans up a job that never produced a localUri', async () => {
    const t = track('itunes:cancel-partial');
    let rejectDownload: ((error: Error) => void) | undefined;
    downloaderMock.download.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectDownload = reject;
        })
    );
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });

    const pending = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => {
      expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('transfer');
    });
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.localUri).toBeUndefined();

    await useDownloadsStore.getState().cancelDownload(record!.jobId);

    // Cancelling only killed the native process before; the .part and the
    // never-published private file were left behind with no record pointing
    // at them.
    expect(downloaderMock.remove).toHaveBeenCalledWith(
      record!.jobId,
      safeFileName(t),
      // Nothing was published; do not guess a MediaStore name and risk
      // deleting a different song with the same title.
      undefined,
      undefined
    );
    expect(useDownloadsStore.getState().getDownload(t.id)).toBeUndefined();

    rejectDownload?.(
      Object.assign(new Error('Download cancelled'), { code: 'DOWNLOAD_CANCELLED' })
    );
    await pending;
  });

  it('does not mark a native user-cancel as a failed download', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error('Download cancelled'), { code: 'DOWNLOAD_CANCELLED' })
    );

    await useDownloadsStore.getState().downloadTrack(track('itunes:cancel'));

    // The notification action event may arrive after the native rejection;
    // the row must stay resumable rather than flip to failed.
    expect(useDownloadsStore.getState().getDownload('itunes:cancel')?.phase).not.toBe('failed');
    expect(trackAnalytics).not.toHaveBeenCalledWith(
      'download:failed',
      'itunes:cancel',
      expect.anything()
    );
  });

  it('marks failures permanent and reports them', async () => {
    findArchive.mockResolvedValueOnce(null);
    ytMock.available.mockReturnValueOnce(false).mockReturnValueOnce(false);
    await useDownloadsStore.getState().downloadTrack(track('itunes:1'));
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('failed');
    expect(trackAnalytics).toHaveBeenCalledWith('download:failed', 'itunes:1', expect.anything());
  });

  it('classifies transient vs definitive transfer errors', () => {
    expect(isTransientDownloadError(new Error('yt-dlp timed out'))).toBe(true);
    expect(isTransientDownloadError(new Error('Failed to connect to server'))).toBe(true);
    expect(isTransientDownloadError(new Error('Connection reset by peer'))).toBe(true);
    expect(isTransientDownloadError(new Error('HTTP_500'))).toBe(true);
    expect(isTransientDownloadError(new Error('HTTP_503'))).toBe(true);
    expect(isTransientDownloadError(new Error('HTTP_403'))).toBe(false);
    expect(isTransientDownloadError(new Error('HTTP_404'))).toBe(false);
    expect(
      isTransientDownloadError(new Error('No downloadable source was found for this track'))
    ).toBe(false);
  });

  it('reads the HTTP status from a code-only bridge rejection', () => {
    // RN bridge rejections carry the status in `code` and an empty message.
    expect(isTransientDownloadError(Object.assign(new Error(''), { code: 'HTTP_503' }))).toBe(true);
    expect(isTransientDownloadError(Object.assign(new Error(''), { code: 'HTTP_429' }))).toBe(true);
    expect(isTransientDownloadError(Object.assign(new Error(''), { code: 'HTTP_401' }))).toBe(
      false
    );
  });

  it('does not complete a download when native publication fails', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/publish-fail.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(new Error('Could not publish to Music/Sinc'), { code: 'PUBLISH_FAILED' })
    );

    await useDownloadsStore.getState().downloadTrack(track('itunes:publish-fail'));

    const record = useDownloadsStore.getState().getDownload('itunes:publish-fail');
    expect(record?.phase).toBe('failed');
    expect(record?.error).toMatch(/publish/i);
    expect(useDownloadsStore.getState().isDownloaded('itunes:publish-fail')).toBe(false);
    expect(ytMock.download).not.toHaveBeenCalled();
  });

  it('retries a 5xx direct transfer on the same source instead of falling back', async () => {
    vi.useFakeTimers();
    try {
      findArchive.mockResolvedValueOnce({
        url: 'https://archive.org/download/x/flaky.mp3',
        provider: 'archive',
        mimeType: 'audio/mpeg',
      });
      downloaderMock.download
        .mockRejectedValueOnce(Object.assign(new Error(''), { code: 'HTTP_503' }))
        .mockResolvedValueOnce({
          localUri: 'file:///sdcard/Sinc/flaky.mp3',
          sizeBytes: 1234,
          durationMs: 180_000,
        });

      const pending = useDownloadsStore.getState().downloadTrack(track('itunes:flaky'));
      await vi.advanceTimersByTimeAsync(0);
      const waiting = useDownloadsStore.getState().getDownload('itunes:flaky');
      expect(waiting?.attempts).toBe(1);
      expect(waiting?.error).toMatch(/Retrying in \d+s/);

      await vi.advanceTimersByTimeAsync(2_000);
      await pending;

      expect(downloaderMock.download).toHaveBeenCalledTimes(2);
      expect(findArchive).toHaveBeenCalledTimes(1);
      expect(ytMock.download).not.toHaveBeenCalled();
      expect(useDownloadsStore.getState().getDownload('itunes:flaky')?.phase).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cache a provider outage as a definitive direct-source miss', async () => {
    vi.useFakeTimers();
    try {
      findArchive
        .mockRejectedValueOnce(new Error('Provider request failed (503)'))
        .mockResolvedValueOnce({
          url: 'https://archive.org/download/x/recovered.mp3',
          provider: 'archive',
          mimeType: 'audio/mpeg',
        });
      findJamendo.mockResolvedValue(null);
      findFma.mockResolvedValue(null);

      const pending = useDownloadsStore
        .getState()
        .downloadTrack(track('itunes:provider-outage'), { allowEngine: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(useDownloadsStore.getState().getDownload('itunes:provider-outage')?.attempts).toBe(1);

      await vi.advanceTimersByTimeAsync(2_000);
      await pending;

      expect(findArchive).toHaveBeenCalledTimes(2);
      expect(useDownloadsStore.getState().getDownload('itunes:provider-outage')?.phase).toBe(
        'completed'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a preview fetch failure distinctly and never as AUDIO_MISMATCH', async () => {
    vi.useFakeTimers();
    try {
      findArchive.mockResolvedValue({
        url: 'https://archive.org/download/x/song.mp3',
        provider: 'archive',
        mimeType: 'audio/mpeg',
      });
      downloaderMock.download.mockRejectedValue(
        Object.assign(new Error(''), { code: 'PREVIEW_FETCH_FAILED' })
      );

      const pending = useDownloadsStore.getState().downloadTrack(track('itunes:preview-fail'));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(15_000);
      await pending;

      const record = useDownloadsStore.getState().getDownload('itunes:preview-fail');
      expect(record?.phase).toBe('failed');
      expect(record?.error).toMatch(/catalog preview/i);
      expect(record?.error).not.toMatch(/does not match|mismatch/i);
      expect(record?.verificationStatus).not.toBe('verified');
      // A preview/CDN failure must not silently switch tiers.
      expect(ytMock.download).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('repairs a completed row that has no file instead of treating it as downloaded', async () => {
    const t = track('itunes:repair');
    useDownloadsStore.setState({
      downloads: [
        {
          jobId: jobIdForTrack(t),
          track: t,
          phase: 'completed',
          progress: 100,
          createdAt: Date.now(),
          requestType: 'individual',
          allowEngine: true,
        },
      ],
      downloadedIds: new Set(),
    });
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/repair.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });

    await useDownloadsStore.getState().downloadTrack(t);

    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('completed');
    expect(record?.localUri).toBeTruthy();
    expect(useDownloadsStore.getState().isDownloaded(t.id)).toBe(true);
  });

  it('allows explicit allowEngine: true on a bulk download', async () => {
    const t = track('itunes:bulk-allow-engine');
    findArchive.mockResolvedValue(null);

    await useDownloadsStore.getState().downloadTrack(t, {
      priority: 'bulk',
      allowEngine: true,
    });

    expect(ytMock.download).toHaveBeenCalledTimes(1);
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.requestType).toBe('bulk');
    expect(record?.allowEngine).toBe(true);
  });

  it('allows engine fallback on a legacy row when allowEngine is not explicitly false', async () => {
    const t = track('itunes:legacy-policy');
    useDownloadsStore.setState({
      downloads: [
        {
          jobId: jobIdForTrack(t),
          track: t,
          phase: 'source',
          progress: 0,
          createdAt: Date.now(),
        },
      ],
    });
    findArchive.mockResolvedValue(null);

    await useDownloadsStore.getState().resumeInFlight();

    expect(ytMock.download).toHaveBeenCalledTimes(1);
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.requestType).toBe('bulk');
    expect(record?.allowEngine).toBe(true);
    expect(record?.phase).toBe('completed');
  });

  it('waits longer and looks the song up again when YouTube refuses it', async () => {
    vi.useFakeTimers();
    try {
      findArchive.mockResolvedValue(null);
      ytMock.download
        .mockRejectedValueOnce(
          Object.assign(new Error('yt-dlp exit 1: HTTP Error 403: Forbidden'), {
            code: 'SOURCE_REFUSED',
          })
        )
        .mockResolvedValueOnce({
          localUri: 'file:///sdcard/Sinc/dl.mp3',
          durationMs: 180_000,
          mimeType: 'audio/mpeg',
        });

      const pending = useDownloadsStore.getState().downloadTrack(track('itunes:refused'));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(ytMock.download).toHaveBeenCalledTimes(1);
      expect(useDownloadsStore.getState().getDownload('itunes:refused')?.error).toMatch(
        /YouTube is busy/
      );

      await vi.advanceTimersByTimeAsync(30_000);
      await pending;
      expect(ytMock.download).toHaveBeenCalledTimes(2);
      // Never continues from the refused address.
      expect((ytMock.download.mock.calls as unknown[][])[1]?.[6]).toBe(false);
      expect(useDownloadsStore.getState().getDownload('itunes:refused')?.phase).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-retries a transient transfer error and resumes from the part', async () => {
    vi.useFakeTimers();
    try {
      findArchive.mockResolvedValue(null); // no direct source → yt path
      ytMock.download.mockRejectedValueOnce(new Error('yt-dlp timed out')).mockResolvedValueOnce({
        localUri: 'file:///sdcard/Sinc/dl.mp3',
        durationMs: 180_000,
        mimeType: 'audio/mpeg',
      });
      const pending = useDownloadsStore.getState().downloadTrack(track('itunes:1'));
      await vi.advanceTimersByTimeAsync(0);
      const waiting = useDownloadsStore.getState().getDownload('itunes:1');
      expect(waiting?.attempts).toBe(1);
      expect(waiting?.retryAt).toBeGreaterThan(Date.now());
      expect(waiting?.error).toMatch(/Retrying in \d+s/);

      await vi.advanceTimersByTimeAsync(2_000); // first backoff window
      await pending;

      expect(ytMock.download).toHaveBeenCalledTimes(2);
      // The retry continues from the surviving `.part` rather than restarting.
      const secondCall = ytMock.download.mock.calls[1] as unknown[];
      expect(secondCall[6]).toBe(true);
      expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors a persisted retry deadline after a restart', async () => {
    vi.useFakeTimers();
    try {
      const t = track('itunes:restart-backoff');
      const jobId = jobIdForTrack(t);
      const now = Date.now();
      useDownloadsStore.setState({
        downloads: [
          {
            jobId,
            track: t,
            phase: 'source',
            progress: 0,
            createdAt: now,
            attempts: 1,
            retryAt: now + 5_000,
            allowEngine: true,
            error: 'Retrying in 5s…',
          },
        ],
      });
      findArchive.mockResolvedValue(null);
      ytMock.download.mockResolvedValue({
        localUri: 'file:///sdcard/Sinc/restart.mp3',
        durationMs: 180_000,
        mimeType: 'audio/mpeg',
      });

      await useDownloadsStore.getState().resumeInFlight();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(ytMock.download).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await vi.runAllTimersAsync();
      expect(ytMock.download).toHaveBeenCalledTimes(1);
      const record = useDownloadsStore.getState().getDownload(t.id);
      expect(record?.phase).toBe('completed');
      expect(record?.attempts).toBe(0);
      expect(record?.retryAt).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the persisted retry budget after a restart mid-transfer', async () => {
    vi.useFakeTimers();
    try {
      const t = track('itunes:restart-budget');
      const jobId = jobIdForTrack(t);
      useDownloadsStore.setState({
        downloads: [
          {
            jobId,
            track: t,
            phase: 'source',
            progress: 0,
            createdAt: Date.now(),
            attempts: 1,
            allowEngine: true,
          },
        ],
      });
      findArchive.mockResolvedValue(null);
      ytMock.download.mockRejectedValueOnce(new Error('yt-dlp timed out')).mockResolvedValueOnce({
        localUri: 'file:///sdcard/Sinc/restart-budget.mp3',
        durationMs: 180_000,
        mimeType: 'audio/mpeg',
      });

      const pending = useDownloadsStore
        .getState()
        .downloadTrack(t, { resumePart: false, priority: 'resume' });
      await vi.advanceTimersByTimeAsync(0);
      const waiting = useDownloadsStore.getState().getDownload(t.id);
      expect(waiting?.attempts).toBe(2);
      expect(waiting?.retryAt).toBeGreaterThan(Date.now());
      expect(waiting?.error).toMatch(/Retrying in \d+s/);

      await vi.advanceTimersByTimeAsync(5_000);
      await pending;
      expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('retryDownload re-runs a failed job', async () => {
    const t = track('itunes:1');
    findArchive.mockResolvedValue(null);
    ytMock.available.mockReturnValue(false);
    await useDownloadsStore.getState().downloadTrack(t);
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('failed');

    ytMock.available.mockReturnValue(true);
    await useDownloadsStore.getState().retryDownload(jobIdForTrack(t));
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('completed');
  });

  it('increments the attempt generation so stale reports are identifiable', async () => {
    const t = track('itunes:generation');
    findArchive.mockResolvedValue(null);
    ytMock.available.mockReturnValue(false);
    await useDownloadsStore.getState().downloadTrack(t);
    const first = useDownloadsStore.getState().getDownload('itunes:generation');
    expect(first?.phase).toBe('failed');
    expect(first?.attemptGeneration).toBe(1);

    ytMock.available.mockReturnValue(true);
    await useDownloadsStore.getState().retryDownload(jobIdForTrack(t));
    const second = useDownloadsStore.getState().getDownload('itunes:generation');
    expect(second?.phase).toBe('completed');
    expect(second?.attemptGeneration).toBe(2);
  });

  it('formats transfer speeds for display', () => {
    expect(formatSpeed(null)).toBeNull();
    expect(formatSpeed(0)).toBeNull();
    expect(formatSpeed(512)).toBe('512 B/s');
    expect(formatSpeed(214 * 1024)).toBe('214 KiB/s');
    expect(formatSpeed(234.5 * 1024)).toBe('235 KiB/s');
    expect(formatSpeed(3.2 * 1024 * 1024)).toBe('3.2 MiB/s');
  });

  it('normalizes yt-dlp speed tokens for display', () => {
    expect(formatYtSpeed(null)).toBeNull();
    expect(formatYtSpeed('214.55KiB/s')).toBe('215 KiB/s');
    expect(formatYtSpeed('1.23 MiB/s')).toBe('1.2 MiB/s');
    expect(formatYtSpeed('512 B/s')).toBe('512 B/s');
    expect(formatYtSpeed('garbage')).toBe('garbage');
  });

  it('resumeWaiting is a no-op with nothing parked', async () => {
    await useDownloadsStore.getState().resumeWaiting();
    expect(useDownloadsStore.getState().downloads).toHaveLength(0);
  });

  it('resumes an active download after the native pause settles', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/active-pause.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    const t = track('itunes:active-pause');
    const first = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(1));
    const row = useDownloadsStore.getState().getDownload(t.id)!;
    const gate = gates.get(row.jobId);
    expect(gate).toBeDefined();

    await useDownloadsStore.getState().pauseDownload(row.jobId);
    expect(useDownloadsStore.getState().pausedIds.has(row.jobId)).toBe(true);
    gate!.reject(Object.assign(new Error('Download cancelled'), { code: 'DOWNLOAD_CANCELLED' }));
    await first;

    const resumed = useDownloadsStore.getState().resumeDownload(row.jobId);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    completeDownload(gates, row.jobId);
    await resumed;
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('reconciles a native publication instead of restarting an in-flight row', async () => {
    const t = track('itunes:native-recovered');
    const jobId = jobIdForTrack(t);
    useDownloadsStore.setState({
      downloads: [
        {
          jobId,
          track: t,
          phase: 'transfer',
          progress: 90,
          createdAt: Date.now(),
          requestType: 'individual',
          allowEngine: true,
        },
      ],
    });
    downloaderMock.recover.mockResolvedValueOnce({
      localUri: 'file:///data/sinc_downloads/recovered.mp3',
      sizeBytes: 4321,
      publishedName: 'Track itunes native recovered.mp3',
      publishedUri: 'content://media/external/audio/media/77',
      verificationStatus: 'unverified',
    });

    await useDownloadsStore.getState().resumeInFlight();

    expect(downloaderMock.download).not.toHaveBeenCalled();
    expect(findArchive).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('completed');
    expect(record?.localUri).toBe('file:///data/sinc_downloads/recovered.mp3');
    expect(record?.publishedUri).toBe('content://media/external/audio/media/77');
    expect(record?.verificationStatus).toBe('unverified');
    expect(downloaderMock.ack).toHaveBeenCalledWith(jobId);
  });

  it('migrates persisted rows conservatively and drops malformed/duplicate ones', () => {
    const legacyBulk = track('itunes:persist-bulk');
    const legacyIndividual = track('itunes:persist-individual');
    const rows = normalizePersistedDownloads([
      null,
      'not-a-record',
      { jobId: 'bad-phase', track: legacyBulk, phase: 'nonsense', createdAt: 1 },
      {
        jobId: jobIdForTrack(legacyBulk),
        track: legacyBulk,
        phase: 'source',
        progress: 0,
        createdAt: 100,
      },
      {
        jobId: jobIdForTrack(legacyBulk),
        track: legacyBulk,
        phase: 'completed',
        progress: 100,
        createdAt: 200,
        localUri: 'file:///data/song.mp3',
      },
      {
        jobId: jobIdForTrack(legacyIndividual),
        track: legacyIndividual,
        phase: 'failed',
        progress: 0,
        createdAt: 300,
        allowEngine: true,
      },
    ]);

    expect(rows).toHaveLength(2);
    const bulk = rows.find((row) => row.track.id === legacyBulk.id)!;
    // The usable completed duplicate wins, but a legacy row with no explicit
    // engine opt-in is still conservatively bulk.
    expect(bulk.phase).toBe('completed');
    expect(bulk.localUri).toBe('file:///data/song.mp3');
    expect(bulk.requestType).toBe('bulk');
    expect(bulk.allowEngine).toBe(true);

    const individual = rows.find((row) => row.track.id === legacyIndividual.id)!;
    expect(individual.requestType).toBe('individual');
    expect(individual.allowEngine).toBe(true);
  });

  it('resumes a persisted queued job on the next launch without stale parts', async () => {
    const t = track('itunes:1');
    useDownloadsStore.setState({
      downloads: [
        { jobId: jobIdForTrack(t), track: t, phase: 'queued', progress: 0, createdAt: Date.now() },
      ],
    });
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().resumeInFlight();
    expect(useDownloadsStore.getState().getDownload('itunes:1')?.phase).toBe('completed');
    // A new process cannot prove which source produced the old partial, so it
    // must start a fresh transfer instead of appending new bytes to it.
    const call = downloaderMock.download.mock.calls[0] as unknown[];
    expect(call[5]).toBe(false);
  });

  it('does not download a completed song again', async () => {
    const t = track('itunes:already-done');
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/already-done.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().downloadTrack(t);
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);

    await useDownloadsStore.getState().downloadTrack(t);
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(findArchive).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('treats missing duration metadata as unverified, never as a redownload', async () => {
    const t = track('itunes:metadata-missing');
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/metadata.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      expectedDurationMs: 180_000,
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(
        new Error(
          JSON.stringify({
            status: 'validation_failed',
            reason: 'ffprobe_failure',
            fileReadable: true,
            hasAudioStream: true,
            validationPolicy: 'duration_tolerance_v2',
          })
        ),
        { code: 'DOWNLOAD_UNVERIFIED' }
      )
    );

    await useDownloadsStore.getState().downloadTrack(t);

    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('failed');
    expect(record?.failureCategory).toBe('METADATA_UNAVAILABLE');
    expect(record?.error).toMatch(/metadata/i);
  });

  it('reconciles an already published file after a metadata failure instead of redownloading', async () => {
    const t = track('itunes:metadata-recovered');
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/metadata-recovered.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      expectedDurationMs: 180_000,
    });
    downloaderMock.download.mockRejectedValueOnce(
      Object.assign(
        new Error(
          JSON.stringify({
            reason: 'ffprobe_failure',
            fileReadable: true,
            hasAudioStream: true,
          })
        ),
        { code: 'DOWNLOAD_UNVERIFIED' }
      )
    );
    downloaderMock.recover.mockResolvedValueOnce({
      localUri: 'file:///data/sinc_downloads/recovered-metadata.mp3',
      sizeBytes: 4321,
      publishedUri: 'content://media/external/audio/media/91',
      verificationStatus: 'unverified',
    });

    await useDownloadsStore.getState().downloadTrack(t);

    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(ytMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('completed');
    expect(record?.localUri).toBe('file:///data/sinc_downloads/recovered-metadata.mp3');
    expect(record?.publishedUri).toBe('content://media/external/audio/media/91');
  });

  it('bounds verification retries and never loops forever', async () => {
    vi.useFakeTimers();
    try {
      const t = track('itunes:verify-loop');
      findArchive.mockResolvedValue({
        url: 'https://archive.org/download/x/verify-loop.mp3',
        provider: 'archive',
        mimeType: 'audio/mpeg',
      });
      downloaderMock.download.mockRejectedValue(
        Object.assign(new Error(''), { code: 'PREVIEW_FETCH_FAILED' })
      );

      const pending = useDownloadsStore.getState().downloadTrack(t);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3_000);
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;

      // One transfer + exactly one verification retry.
      expect(downloaderMock.download).toHaveBeenCalledTimes(2);
      const record = useDownloadsStore.getState().getDownload(t.id);
      expect(record?.phase).toBe('failed');
      expect(record?.failureCategory).toBe('VERIFICATION_FAILED');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let a stale attempt overwrite a newer successful attempt', async () => {
    const gates = holdDirectDownloads();
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/stale.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    const t = track('itunes:stale');
    const first = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(1));
    const row = useDownloadsStore.getState().getDownload(t.id)!;

    await useDownloadsStore.getState().pauseDownload(row.jobId);
    gates.get(row.jobId)!.resolve({
      localUri: 'file:///data/sinc_downloads/stale.mp3',
      sizeBytes: 100,
      durationMs: 180_000,
    });
    await first;

    // The old attempt settled after the pause; it must not mark the row done.
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).not.toBe('completed');

    const resumed = useDownloadsStore.getState().resumeDownload(row.jobId);
    await vi.waitFor(() => expect(downloaderMock.download).toHaveBeenCalledTimes(2));
    completeDownload(gates, row.jobId);
    await resumed;
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('keeps concurrent queued downloads independent', async () => {
    findArchive.mockResolvedValue({
      url: 'https://archive.org/download/x/concurrent.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    const first = track('itunes:concurrent-a');
    const second = track('itunes:concurrent-b');
    downloaderMock.download.mockImplementation(async (...args: unknown[]) => ({
      localUri: `file:///data/sinc_downloads/${String(args[0])}.mp3`,
      sizeBytes: 100,
      durationMs: 180_000,
    }));

    await Promise.all([
      useDownloadsStore.getState().downloadTrack(first),
      useDownloadsStore.getState().downloadTrack(second),
    ]);

    expect(useDownloadsStore.getState().getDownload(first.id)?.phase).toBe('completed');
    expect(useDownloadsStore.getState().getDownload(second.id)?.phase).toBe('completed');
    expect(downloaderMock.download).toHaveBeenCalledTimes(2);
  });

  it('does not automatically download again after a publication failure', async () => {
    vi.useFakeTimers();
    try {
      findArchive.mockResolvedValueOnce({
        url: 'https://archive.org/download/x/publish-once.mp3',
        provider: 'archive',
        mimeType: 'audio/mpeg',
      });
      downloaderMock.download.mockRejectedValueOnce(
        Object.assign(new Error('Could not publish to Music/Sinc'), {
          code: 'PUBLISH_FAILED',
        })
      );

      const pending = useDownloadsStore.getState().downloadTrack(track('itunes:publish-once'));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60_000);
      await pending;

      const record = useDownloadsStore.getState().getDownload('itunes:publish-once');
      expect(record?.phase).toBe('failed');
      expect(record?.failureCategory).toBe('PUBLICATION_FAILED');
      // Exactly one transfer: a publication verdict must not loop.
      expect(downloaderMock.download).toHaveBeenCalledTimes(1);
      expect(ytMock.download).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed publication from the kept file instead of downloading again', async () => {
    const t = track('itunes:republish');
    const jobId = jobIdForTrack(t);
    useDownloadsStore.setState({
      downloads: [
        {
          jobId,
          track: t,
          phase: 'failed',
          progress: 0,
          createdAt: Date.now(),
          failureCategory: 'PUBLICATION_FAILED',
          error: 'Unsupported MIME type audio/webm',
          requestType: 'individual',
          allowEngine: true,
        },
      ],
      downloadedIds: new Set(),
    });
    downloaderMock.republish.mockResolvedValueOnce({
      localUri: 'file:///data/sinc_downloads/republished.ogg',
      sizeBytes: 4321,
      publishedName: 'Track itunes republish.ogg',
      publishedUri: 'content://media/external/audio/media/123',
      verificationStatus: 'unverified',
    });

    await useDownloadsStore.getState().retryDownload(jobId);

    expect(downloaderMock.republish).toHaveBeenCalledWith(jobId);
    // No new transfer: the audio was already on disk.
    expect(downloaderMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('completed');
    expect(record?.publishedUri).toBe('content://media/external/audio/media/123');
    expect(record?.localUri).toBe('file:///data/sinc_downloads/republished.ogg');
  });

  it('starts a real download again only when nothing is left to republish', async () => {
    const t = track('itunes:republish-gone');
    const jobId = jobIdForTrack(t);
    useDownloadsStore.setState({
      downloads: [
        {
          jobId,
          track: t,
          phase: 'failed',
          progress: 0,
          createdAt: Date.now(),
          failureCategory: 'PUBLICATION_FAILED',
          requestType: 'individual',
          allowEngine: true,
        },
      ],
      downloadedIds: new Set(),
    });
    downloaderMock.republish.mockResolvedValueOnce(null);
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/again.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });

    await useDownloadsStore.getState().retryDownload(jobId);

    expect(downloaderMock.republish).toHaveBeenCalledWith(jobId);
    expect(downloaderMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('refuses an arbitrary URL import whose download permission is not established', async () => {
    await useDownloadsStore
      .getState()
      .importFromUrl('https://example.com/watch?v=abc', 'My Import');

    // A user-supplied link is not proof of download rights.
    expect(ytMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore
      .getState()
      .downloads.find((entry) => entry.track.title === 'My Import');
    expect(record?.phase).toBe('failed');
    expect(record?.failureCategory).toBe('DOWNLOAD_PERMISSION_UNKNOWN');
    expect(record?.error).toMatch(/permission/i);
  });

  it('rejects a non-http import link before queueing', async () => {
    await expect(
      useDownloadsStore.getState().importFromUrl('ftp://example.com/a.mp3')
    ).rejects.toThrow(/http/i);
    expect(ytMock.download).not.toHaveBeenCalled();
  });

  it('falls through to the engine when a direct source has unknown permission', async () => {
    const t = track('itunes:perm-unknown', { permission: false });
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/unknown.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      permission: { state: 'unknown', reason: 'no license declared' },
    });

    await useDownloadsStore.getState().downloadTrack(t);

    // Direct source is not downloaded (permission unknown), but the yt-dlp
    // engine tier is tried for an individual download.
    expect(downloaderMock.download).not.toHaveBeenCalled();
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('completed');
  });

  it('takes another source when an archive copy may not be downloaded', async () => {
    const t = track('itunes:perm-denied', { permission: false });
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/denied.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      permission: { state: 'not_permitted', reason: 'all rights reserved' },
    });

    await useDownloadsStore.getState().downloadTrack(t);

    expect(downloaderMock.download).not.toHaveBeenCalled();
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    expect(useDownloadsStore.getState().getDownload(t.id)?.phase).toBe('completed');
  });

  it('allows the engine tier when permission is undeclared (not explicitly denied)', async () => {
    const t = track('itunes:engine-no-permission', { permission: false });
    findArchive.mockResolvedValueOnce(null);

    await useDownloadsStore.getState().downloadTrack(t);

    // Unknown permission is not an explicit denial, so the engine is tried.
    expect(ytMock.download).toHaveBeenCalledTimes(1);
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('completed');
  });

  it('blocks the engine tier when permission is explicitly restricted', async () => {
    // A CC BY-NC license evaluates to verified_restricted: explicit denial.
    const t = {
      ...track('itunes:engine-restricted', { permission: false }),
      providerMetadata: { downloadLicense: 'https://creativecommons.org/licenses/by-nc/4.0/' },
    };
    findArchive.mockResolvedValueOnce(null);

    await useDownloadsStore.getState().downloadTrack(t);

    expect(ytMock.download).not.toHaveBeenCalled();
    const record = useDownloadsStore.getState().getDownload(t.id);
    expect(record?.phase).toBe('failed');
    expect(record?.failureCategory).toBe('DOWNLOAD_NOT_PERMITTED');
  });

  it('keeps a legacy completed download accessible without revalidating permission', () => {
    const legacyTrack = track('itunes:legacy');
    const [record] = normalizePersistedDownloads([
      {
        jobId: 'dl-legacy',
        track: legacyTrack,
        phase: 'completed',
        progress: 100,
        createdAt: 1,
        localUri: 'file:///sdcard/Sinc/legacy.mp3',
      },
    ]);
    expect(record?.phase).toBe('completed');
    expect(record?.localUri).toBe('file:///sdcard/Sinc/legacy.mp3');
    // Old rows carry no permission and are not re-downloaded or hidden.
    expect(record?.permission).toBeUndefined();
  });

  it('restores a valid permission but drops an invalid one instead of granting it', () => {
    const base = {
      jobId: 'dl-perm',
      track: track('itunes:perm'),
      phase: 'completed',
      progress: 100,
      createdAt: 1,
      localUri: 'file:///sdcard/Sinc/perm.mp3',
    };
    const [valid] = normalizePersistedDownloads([
      { ...base, permission: { state: 'verified_permitted', license: 'cc-by' } },
    ]);
    expect(valid?.permission?.state).toBe('verified_permitted');

    const [invalid] = normalizePersistedDownloads([
      { ...base, permission: { state: 'totally_fine' } },
    ]);
    expect(invalid?.permission).toBeUndefined();
  });

  it('passes the verified permission and license to the native downloader', async () => {
    const t = track('itunes:native-permission');
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/permitted.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
      permission: {
        state: 'verified_permitted',
        license: 'https://creativecommons.org/licenses/by/4.0/',
      },
    });

    await useDownloadsStore.getState().downloadTrack(t);

    const metadata = (downloaderMock.download.mock.calls[0] as unknown[])[4] as Record<
      string,
      unknown
    >;
    expect(metadata.downloadPermission).toBe('verified_permitted');
    expect(metadata.downloadLicense).toBe('https://creativecommons.org/licenses/by/4.0/');
  });

  it('passes the declared engine permission to the native engine', async () => {
    const t = track('itunes:engine-permitted');
    findArchive.mockResolvedValueOnce(null);

    await useDownloadsStore.getState().downloadTrack(t);

    const args = ytMock.download.mock.calls[0] as unknown[];
    expect(args[args.length - 2]).toBe('verified_permitted');
    expect(args[args.length - 1]).toBe('https://creativecommons.org/licenses/by/4.0/');
  });

  it('classifies failures and only retries categories a retry can fix', () => {
    expect(classifyDownloadFailure(Object.assign(new Error(''), { code: 'PUBLISH_FAILED' }))).toBe(
      'PUBLICATION_FAILED'
    );
    expect(
      classifyDownloadFailure(
        Object.assign(new Error('{"reason":"invalid_audio","fileReadable":false}'), {
          code: 'DOWNLOAD_UNVERIFIED',
        })
      )
    ).toBe('FILE_UNREADABLE');
    expect(
      classifyDownloadFailure(
        Object.assign(new Error('{"reason":"invalid_audio","hasAudioStream":false}'), {
          code: 'DOWNLOAD_UNVERIFIED',
        })
      )
    ).toBe('NO_AUDIO_STREAM');
    expect(
      classifyDownloadFailure(
        Object.assign(new Error('{"reason":"truncated_file"}'), { code: 'DOWNLOAD_UNVERIFIED' })
      )
    ).toBe('DURATION_MISMATCH');
    expect(
      classifyDownloadFailure(
        Object.assign(new Error('{"reason":"ffprobe_failure"}'), { code: 'DOWNLOAD_UNVERIFIED' })
      )
    ).toBe('METADATA_UNAVAILABLE');
    expect(classifyDownloadFailure(Object.assign(new Error(''), { code: 'HTTP_503' }))).toBe(
      'DOWNLOAD_FAILED'
    );
    expect(classifyDownloadFailure(new Error('write failed: No space left on device'))).toBe(
      'STORAGE_FULL'
    );
    expect(classifyDownloadFailure(Object.assign(new Error(''), { code: 'STORAGE_FULL' }))).toBe(
      'STORAGE_FULL'
    );
    expect(isRetryableFailureCategory('DOWNLOAD_FAILED')).toBe(true);
    expect(isRetryableFailureCategory('METADATA_UNAVAILABLE')).toBe(false);
    expect(isRetryableFailureCategory('DURATION_MISMATCH')).toBe(false);
    expect(isRetryableFailureCategory('PUBLICATION_FAILED')).toBe(false);
    expect(isRetryableFailureCategory('STORAGE_FULL')).toBe(false);
    expect(isRetryableFailureCategory('HTTP_RATE_LIMITED')).toBe(true);
    expect(isRetryableFailureCategory('DOWNLOAD_PERMISSION_UNKNOWN')).toBe(false);
    // A permission failure is permanent, never a transient network blip.
    const permissionError = Object.assign(new Error('could not establish permission'), {
      code: 'DOWNLOAD_PERMISSION_UNKNOWN',
    });
    expect(classifyDownloadFailure(permissionError)).toBe('DOWNLOAD_PERMISSION_UNKNOWN');
    expect(isTransientDownloadError(permissionError)).toBe(false);
    expect(classifyDownloadFailure(Object.assign(new Error(''), { code: 'HTTP_429' }))).toBe(
      'HTTP_RATE_LIMITED'
    );
    expect(classifyDownloadFailure(Object.assign(new Error(''), { code: 'HTTP_404' }))).toBe(
      'SOURCE_UNAVAILABLE'
    );
    expect(classifyDownloadFailure(new Error('Software caused connection abort'))).toBe(
      'NETWORK_INTERRUPTED'
    );
    expect(isRetryableFailureCategory('NETWORK_INTERRUPTED')).toBe(true);
  });
});

describe('optional offline assets', () => {
  beforeEach(() => {
    useDownloadPreferences.getState().reset();
  });

  async function downloadOne(id: string) {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    await useDownloadsStore.getState().downloadTrack(track(id));
    const record = useDownloadsStore.getState().getDownload(id);
    if (!record) throw new Error('download record missing');
    return record;
  }

  const assetSettled = (state?: string) =>
    state != null && state !== 'waiting' && state !== 'downloading' && state !== 'verifying';

  /** Extras run after the audio queue slot is released; wait for them. */
  async function waitForAssets(id: string) {
    await vi.waitFor(() => {
      const record = useDownloadsStore.getState().getDownload(id);
      if (!assetSettled(record?.lyricsAsset?.state) || !assetSettled(record?.canvasAsset?.state)) {
        throw new Error('optional assets still running');
      }
    });
    return useDownloadsStore.getState().getDownload(id)!;
  }

  it('keeps the audio completed when lyrics and Canvas cannot be saved', async () => {
    await downloadOne('itunes:assets-fail');
    const record = await waitForAssets('itunes:assets-fail');
    expect(record.phase).toBe('completed');
    expect(record.localUri).toBeTruthy();
    // Lyrics resolution failed (no document); Canvas has no authorized source.
    expect(record.lyricsAsset?.state).toBe('failed');
    expect(record.canvasAsset?.state).toBe('unavailable');
    expect(useDownloadsStore.getState().isDownloaded(record.track.id)).toBe(true);
  });

  it('retries optional assets without transferring the audio again', async () => {
    const record = await downloadOne('itunes:assets-retry');
    await waitForAssets('itunes:assets-retry');
    const transfers = downloaderMock.download.mock.calls.length;
    await useDownloadsStore.getState().retryLyricsAsset(record.jobId);
    await useDownloadsStore.getState().retryCanvasAsset(record.jobId);
    const after = useDownloadsStore.getState().getDownload(record.track.id);
    expect(downloaderMock.download.mock.calls.length).toBe(transfers);
    expect(after?.phase).toBe('completed');
    expect(after?.localUri).toBe(record.localUri);
  });

  it('removes an optional asset without removing the audio', async () => {
    const record = await downloadOne('itunes:assets-remove');
    await waitForAssets('itunes:assets-remove');
    await useDownloadsStore.getState().removeCanvasAsset(record.jobId);
    const after = useDownloadsStore.getState().getDownload(record.track.id);
    expect(after?.phase).toBe('completed');
    expect(after?.localUri).toBe(record.localUri);
    expect(after?.canvasAsset?.state).toBe('off');
    expect(after?.canvasUri).toBeUndefined();
  });

  it('honors disabled settings for future downloads only', async () => {
    useDownloadPreferences.setState({ downloadLyrics: false, downloadCanvas: false });
    await downloadOne('itunes:assets-disabled');
    const record = await waitForAssets('itunes:assets-disabled');
    expect(record.requestedAssets).toEqual({ lyrics: false, canvas: false });
    expect(record.lyricsAsset?.state).toBe('disabled');
    expect(record.canvasAsset?.state).toBe('disabled');
    // Audio is untouched by the extras being off.
    expect(record.phase).toBe('completed');
  });

  it('normalizes interrupted optional work on restart without reopening audio', () => {
    const t = track('itunes:assets-restart');
    const rows = normalizePersistedDownloads([
      {
        jobId: jobIdForTrack(t),
        track: t,
        phase: 'completed',
        progress: 100,
        localUri: 'file:///data/sinc_downloads/song.mp3',
        sizeBytes: 1234,
        createdAt: 1,
        lyricsAsset: { state: 'downloading' },
        canvasAsset: { state: 'verifying' },
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.phase).toBe('completed');
    expect(rows[0]?.localUri).toBe('file:///data/sinc_downloads/song.mp3');
    expect(rows[0]?.lyricsAsset?.state).toBe('failed');
    expect(rows[0]?.canvasAsset?.state).toBe('failed');
  });
});

describe('download settings snapshot', () => {
  beforeEach(() => {
    useDownloadPreferences.getState().reset();
  });

  it('does not change a running download when settings change', async () => {
    findArchive.mockResolvedValueOnce({
      url: 'https://archive.org/download/x/song.mp3',
      provider: 'archive',
      mimeType: 'audio/mpeg',
    });
    const gates = holdDirectDownloads();
    const t = track('itunes:assets-snapshot');
    const pending = useDownloadsStore.getState().downloadTrack(t);
    await vi.waitFor(() => {
      if (!gates.has(jobIdForTrack(t))) throw new Error('transfer not started');
    });
    // The user turns the extras off while the audio is still transferring.
    useDownloadPreferences.setState({ downloadLyrics: false, downloadCanvas: false });
    completeDownload(gates, jobIdForTrack(t));
    await pending;

    const record = useDownloadsStore.getState().getDownload(t.id);
    // The record kept the policy it was created with...
    expect(record?.requestedAssets).toEqual({ lyrics: true, canvas: true });
    expect(record?.lyricsAsset?.state).not.toBe('disabled');
    expect(record?.canvasAsset?.state).not.toBe('disabled');
    // ...and the new policy applies to the next download only.
    expect(useDownloadPreferences.getState().downloadLyrics).toBe(false);
  });
});
