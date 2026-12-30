import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { nativeBridge } from '../native';
import { canvasStorageKey } from '../canvas/canvasIdentity';
import * as downloadsStore from '../library/downloadsStore';
import type { DownloadRecord } from '../library/downloadsStore';
import { useDownloadPreferences } from '../library/downloadPreferences';
import { isLyricsPinned, retainLyricsPins, useLyricsStore } from '../lyrics/lyricsStore';
import { useLyricsPreferences } from '../lyrics/lyricsPreferences';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  currentBackupSettings,
  normalizeBackupSettings,
  restoreBackupSettings,
} from './backupSettings';
import {
  matchRestoredFiles,
  repairRestoredDownloads,
  resetRestoreRepairForTests,
  restoreDownloadRecords,
  type RestoreFile,
} from './restoredDownloads';

const { useDownloadsStore } = downloadsStore;

function track(id: string, title = 'Intro'): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 1000,
    providerIds: {},
    explicit: false,
  };
}

function row(id: string, patch: Partial<DownloadRecord> = {}): DownloadRecord {
  return {
    jobId: `job-${id}`,
    track: track(id),
    phase: 'completed',
    progress: 100,
    createdAt: 1,
    completedAt: 2,
    localUri: `content://media/${id}`,
    publishedName: 'Intro.mp3',
    ...patch,
  };
}

function file(fileName: string, sizeBytes: number, folder = 'Music'): RestoreFile {
  return { fileName, sizeBytes, uri: `file:///storage/emulated/0/${folder}/Sinc/${fileName}` };
}

beforeEach(() => {
  storage.clear();
  resetRestoreRepairForTests();
  retainLyricsPins([]);
  useLyricsStore.setState({ cache: {}, offsets: {}, loading: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  useDownloadsStore.setState({ downloads: [], downloadedIds: new Set(), pausedIds: new Set() });
  useLyricsPreferences.getState().reset();
  useDownloadPreferences.getState().reset();
});

describe('matchRestoredFiles', () => {
  it('gives songs with the same title their own file', () => {
    const files = [file('Intro.mp3', 10), file('Intro (1).mp3', 20)];
    const found = matchRestoredFiles(
      [row('b', { sizeBytes: 20 }), row('a', { sizeBytes: 10 })],
      files
    );
    expect(found.get('job-a')?.fileName).toBe('Intro.mp3');
    expect(found.get('job-b')?.fileName).toBe('Intro (1).mp3');
  });

  it('never gives one file to two songs, also when it was scanned twice', () => {
    const only = file('Intro.mp3', 10);
    const found = matchRestoredFiles([row('a'), row('b')], [only, { ...only }]);
    expect(found.size).toBe(1);
  });

  it('finds a song without a stored name by title and size only', () => {
    const lost = row('a', { publishedName: undefined, sizeBytes: 10 });
    expect(matchRestoredFiles([lost], [file('Intro.m4a', 10)]).size).toBe(1);
    expect(matchRestoredFiles([lost], [file('Intro.m4a', 11)]).size).toBe(0);
  });
});

describe('restoreDownloadRecords', () => {
  it('marks a Canvas as wanted again, because its file did not survive', () => {
    const [restored] = restoreDownloadRecords(
      [row('a', { canvasUri: 'file:///old.mp4', canvasAsset: { state: 'downloaded' } })],
      [],
      [file('Intro.mp3', 10)]
    );
    expect(restored).toMatchObject({ phase: 'completed', canvasAsset: { state: 'waiting' } });
    expect(restored?.canvasUri).toBeUndefined();
  });

  it('keeps a Canvas the user removed removed', () => {
    const [restored] = restoreDownloadRecords(
      [row('a', { canvasAsset: { state: 'off' } })],
      [],
      [file('Intro.mp3', 10)]
    );
    expect(restored?.canvasAsset?.state).toBe('off');
  });

  it('keeps songs this install already has', () => {
    const here = row('a', { localUri: 'file:///data/user/0/x/files/sinc_yt/a.webm' });
    const newer = row('new', { localUri: 'content://media/9' });
    const result = restoreDownloadRecords([row('a')], [here, newer], []);
    expect(result).toEqual([here, newer]);
  });

  it('leaves a download that never worked alone', () => {
    const failed = row('a', {
      phase: 'failed',
      completedAt: undefined,
      localUri: undefined,
      error: 'No source',
    });
    expect(restoreDownloadRecords([failed], [], [])[0]).toMatchObject({
      phase: 'failed',
      error: 'No source',
    });
  });
});

describe('repairRestoredDownloads', () => {
  const calls = {
    downloadTrack: vi.fn(async () => undefined),
    retryLyricsAsset: vi.fn(async () => undefined),
    retryCanvasAsset: vi.fn(async () => undefined),
  };

  function seed(downloads: DownloadRecord[]): void {
    useDownloadsStore.setState({
      ...calls,
      downloads,
      downloadedIds: downloadsStore.deriveDownloadedIds(downloads),
    });
  }

  beforeEach(() => {
    for (const call of Object.values(calls)) call.mockClear();
    vi.spyOn(nativeBridge.backup, 'available').mockReturnValue(true);
    vi.spyOn(nativeBridge.canvas!, 'available').mockReturnValue(true);
    vi.spyOn(nativeBridge.canvas!, 'list').mockResolvedValue([]);
  });

  it('repairs a library an older version restored', async () => {
    const error = 'The backed-up audio file was not found on this device. Download it again.';
    const missing = { phase: 'failed', localUri: undefined, publishedName: undefined } as const;
    const kept = row('kept', { canvasAsset: { state: 'downloaded' } });
    seed([
      row('dead', {
        canvasUri: 'file:///old.mp4',
        canvasAsset: { state: 'downloaded' },
        lyricsAsset: { state: 'downloaded' },
      }),
      kept,
      row('found', { ...missing, error, sizeBytes: 7 }),
      row('gone', { ...missing, error, sizeBytes: 8 }),
    ]);
    vi.spyOn(nativeBridge.canvas!, 'list').mockResolvedValue([
      { key: canvasStorageKey(kept.track), localUri: 'file:///k.mp4', sizeBytes: 1 } as never,
    ]);
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([
      { ...file('Intro (3).mp3', 7), sizeBytes: 7, lastModified: 1 },
    ]);

    await repairRestoredDownloads(0);

    const phases = useDownloadsStore.getState().downloads.map((record) => record.phase);
    expect(phases).toEqual(['completed', 'completed', 'completed', 'queued']);
    expect(calls.downloadTrack).toHaveBeenCalledTimes(1);
    expect(calls.downloadTrack).toHaveBeenCalledWith(track('gone'), expect.anything());
    expect(calls.retryCanvasAsset.mock.calls).toEqual([['job-dead']]);
    expect(calls.retryLyricsAsset.mock.calls).toEqual([['job-dead']]);
    expect(storage.getString(STORAGE_KEYS.RESTORE_REPAIRED)).toBe('1');
  });

  it('protects restored lyrics instead of fetching them again', async () => {
    seed([row('a', { lyricsAsset: { state: 'downloaded' } })]);
    useLyricsStore.setState({
      cache: { a: { trackId: 'a', provider: 'x', synced: false, lines: [], plain: 'la' } },
    });
    await repairRestoredDownloads(0);
    expect(isLyricsPinned('a')).toBe(true);
    expect(calls.retryLyricsAsset).not.toHaveBeenCalled();
  });

  it('downloads nothing while the folders cannot be read', async () => {
    const error =
      'Could not verify the backed-up audio file on this device. Allow storage access and download it again.';
    seed([row('a', { phase: 'failed', localUri: undefined, error })]);
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockRejectedValue(new Error('denied'));
    await repairRestoredDownloads(0);
    expect(calls.downloadTrack).not.toHaveBeenCalled();
    expect(storage.getString(STORAGE_KEYS.RESTORE_REPAIRED)).toBeNull();
  });
});

describe('backup settings', () => {
  it('brings lyrics, Canvas and download choices back', () => {
    useLyricsPreferences.getState().setPlayerCanvas(false);
    useDownloadPreferences.getState().setAudioQuality('low');
    const saved = JSON.parse(JSON.stringify(currentBackupSettings())) as unknown;
    useLyricsPreferences.getState().reset();
    useDownloadPreferences.getState().reset();
    restoreBackupSettings(normalizeBackupSettings(saved));
    expect(useLyricsPreferences.getState().playerCanvas).toBe(false);
    expect(useDownloadPreferences.getState().audioQuality).toBe('low');
  });

  it('drops unknown keys and impossible values', () => {
    expect(
      normalizeBackupSettings({
        lyrics: { fontSize: 'huge', autoScroll: false, evil: 1 },
        crossfade: { enabled: true, seconds: 90, style: 'soft' },
      })
    ).toEqual({
      lyrics: { autoScroll: false },
      downloads: {},
      display: {},
      crossfade: { enabled: true, style: 'soft' },
    });
    expect(normalizeBackupSettings(undefined)).toEqual({
      lyrics: {},
      downloads: {},
      display: {},
      crossfade: {},
    });
  });
});
