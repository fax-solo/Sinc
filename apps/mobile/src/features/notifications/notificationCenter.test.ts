import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadPhase, DownloadRecord } from '../../services/library/downloadsStore';
import type { LatestRelease } from '../../services/updates/appUpdates';

const { phone, askPermission, toast } = vi.hoisted(() => ({
  phone: {
    available: () => true,
    configure: vi.fn(async () => undefined),
    showUpdateAvailable: vi.fn(async () => true),
    showDownloadResult: vi.fn(async (_result: { key: string; title: string }) => undefined),
    setDownloadQueue: vi.fn(async () => undefined),
  },
  askPermission: vi.fn(async () => undefined),
  toast: vi.fn(),
}));

vi.mock('../../services/notifications', () => ({ sincNotifications: phone }));
vi.mock('../../ui/components/Overlays', () => ({ toast }));
vi.mock('../../services/player/PlayerService', () => ({
  playerService: { addTrackSkippedListener: () => () => {} },
}));

import { nativeBridge } from '../../services/native';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { useBackupStore } from '../../services/backup/backupService';
import { usePreferencesStore } from '../preferences/preferencesStore';
import { useUpdateStore } from '../updates/updateStore';
import { initNotificationCenter } from './notificationCenter';
import { useNotificationStore } from './notificationStore';

nativeBridge.player.requestNotificationPermission = askPermission;

function song(id: string, phase: DownloadPhase, error?: string): DownloadRecord {
  return {
    jobId: `dl-${id}`,
    phase,
    error,
    progress: 0,
    createdAt: 0,
    track: { id, title: `Song ${id}`, artists: [{ name: 'A' }], durationMs: 1, providerIds: {} },
  } as unknown as DownloadRecord;
}

async function downloads(...records: DownloadRecord[]): Promise<void> {
  useDownloadsStore.setState({ downloads: records });
  await Promise.resolve();
  await Promise.resolve();
}

const release = (versionName: string): LatestRelease => ({
  versionName,
  versionCode: 1,
  apkUrl: 'https://example.com/a.apk',
  sha256: null,
  notes: null,
  publishedAt: null,
});

const bell = () => useNotificationStore.getState().notifications;

initNotificationCenter();

beforeEach(async () => {
  await downloads();
  usePreferencesStore.setState({
    notifications: { updates: true, downloads: true, imports: true },
  });
  useUpdateStore.setState({ latest: null, softStatus: 'idle' });
  useNotificationStore.setState({ notifications: [], updateShown: null });
  vi.clearAllMocks();
});

describe('downloads', () => {
  it('replaces what it said about a song with the newest result', async () => {
    await downloads(song('1', 'transfer'));
    await downloads(song('1', 'failed', 'No internet'));
    useNotificationStore.getState().markAllRead();
    await downloads(song('1', 'transfer'));
    await downloads(song('1', 'completed'));

    expect(bell()).toHaveLength(1);
    expect(bell()[0]).toMatchObject({ title: 'Download complete', read: false });
    expect(phone.showDownloadResult.mock.calls.map(([result]) => result.key)).toEqual([
      'dl-1',
      'dl-1',
    ]);
  });

  it('keeps other news when a playlist is done', async () => {
    useNotificationStore.getState().add({ id: 'imp', kind: 'import', title: 'Import', body: '' });
    const ids = Array.from({ length: 60 }, (_, index) => String(index));
    await downloads(...ids.map((id) => song(id, 'transfer')));
    for (let done = 1; done <= ids.length; done += 1) {
      await downloads(...ids.map((id, index) => song(id, index < done ? 'completed' : 'transfer')));
    }
    expect(bell().map((entry) => entry.title)).toEqual(['60 songs downloaded', 'Import']);
    expect(phone.showDownloadResult).toHaveBeenCalledTimes(1);
  });

  it('asks for permission at the first download', async () => {
    await downloads(song('1', 'queued'));
    await downloads(song('1', 'transfer'));
    expect(askPermission).toHaveBeenCalledTimes(1);
  });

  it('tells the phone how many songs are left, once per change', async () => {
    await downloads(song('1', 'queued'), song('2', 'queued'));
    await downloads(song('1', 'transfer'), song('2', 'queued'));
    await downloads(song('1', 'completed'), song('2', 'transfer'));
    expect(phone.setDownloadQueue.mock.calls).toEqual([
      [2, 'running', []],
      [1, 'running', []],
    ]);
  });

  it('stays quiet when downloads are switched off, except for a failure on screen', async () => {
    usePreferencesStore.getState().setNotificationPreference('downloads', false);
    expect(phone.configure).toHaveBeenLastCalledWith(expect.objectContaining({ downloads: false }));
    await downloads(song('1', 'transfer'));
    await downloads(song('1', 'failed'));
    expect(bell()).toEqual([]);
    expect(phone.showDownloadResult).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Download failed: Song 1', 'error');
  });

  it('does not replay a restored backup', async () => {
    useBackupStore.setState({ isRestoring: true });
    await downloads(song('1', 'transfer'));
    await downloads(song('1', 'completed'));
    useBackupStore.setState({ isRestoring: false });
    await downloads(song('1', 'completed'), song('2', 'completed'));
    expect(bell()).toEqual([]);
  });
});

describe('updates', () => {
  it('does not bring a deleted entry back', () => {
    useUpdateStore.setState({ latest: release('99.0.0'), softStatus: 'available' });
    expect(bell()).toHaveLength(1);
    useNotificationStore.getState().clear();
    useUpdateStore.setState({ downloadPercent: 5 });
    useUpdateStore.setState({ softStatus: 'checking' });
    useUpdateStore.setState({ softStatus: 'available' });
    expect(bell()).toEqual([]);
    useUpdateStore.setState({ latest: release('99.0.1') });
    expect(bell()[0]?.title).toBe('Sinc 99.0.1 is available');
  });

  it('removes entries about versions that are installed', () => {
    useNotificationStore
      .getState()
      .add({ id: 'update-0.0.1', kind: 'update', title: 'Update available', body: '' });
    useUpdateStore.setState({ softStatus: 'up-to-date' });
    expect(bell()).toEqual([]);
  });
});
