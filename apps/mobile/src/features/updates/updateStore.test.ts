import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateCheckResult, LatestRelease } from '../../services/updates/appUpdates';
import type { NativeUpdateProgressEvent } from '../../services/native/types';
import { nativeBridge } from '../../services/native';
import { isUpdateOffered, useUpdateStore } from './updateStore';
import { usePreferencesStore } from '../preferences/preferencesStore';
import { storage, STORAGE_KEYS } from '../../utils/storage';

const CHECKSUM = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
let capturedProgressListener: ((event: NativeUpdateProgressEvent) => void) | null = null;
const mockedUpdateAvailable = vi.fn(() => true);
const mockedDownloadApk = vi.fn();
const mockedSavedDownload = vi.fn();
const mockedInstallApk = vi.fn();
const mockedAddProgressListener = vi.fn((listener: (event: NativeUpdateProgressEvent) => void) => {
  capturedProgressListener = listener;
  return () => {};
});
const originalUpdateBridge = { ...nativeBridge.update };

const { mockedCheckUpdates, mockedNotify } = vi.hoisted(() => ({
  mockedCheckUpdates: vi.fn(),
  mockedNotify: vi.fn(),
}));

vi.mock('../../services/updates/appUpdates', async (importOriginal) => {
  const actual = await importOriginal<{ UPDATE_CHECK_COOLDOWN_MS: number }>();
  return {
    ...actual,
    checkForUpdates: mockedCheckUpdates,
  };
});

vi.mock('../../services/notifications', () => ({
  sincNotifications: {
    available: true,
    showUpdateAvailable: mockedNotify,
  },
}));

function release(overrides: Partial<LatestRelease> = {}): LatestRelease {
  return {
    versionName: '1.2.3',
    versionCode: 10203,
    apkUrl: 'https://example.com/sinc-1.2.3-10203.apk',
    sha256: CHECKSUM,
    notes: null,
    publishedAt: null,
    ...overrides,
  };
}

function softResult(overrides: Partial<UpdateCheckResult> = {}): UpdateCheckResult {
  return {
    available: false,
    latest: null,
    ...overrides,
  };
}

beforeEach(() => {
  mockedCheckUpdates.mockReset();
  mockedNotify.mockReset().mockResolvedValue(true);
  mockedUpdateAvailable.mockReset().mockReturnValue(true);
  mockedDownloadApk.mockReset();
  mockedSavedDownload.mockReset().mockResolvedValue({ state: 'none', bytes: 0 });
  mockedInstallApk.mockReset();
  Object.assign(nativeBridge.update, {
    available: mockedUpdateAvailable,
    getSavedDownload: mockedSavedDownload,
    downloadApk: mockedDownloadApk,
    installApk: mockedInstallApk,
    addProgressListener: mockedAddProgressListener,
  });
  storage.clear();
  usePreferencesStore.setState({
    notifications: { updates: true, downloads: true, imports: true },
  });
  useUpdateStore.setState({
    checked: false,
    latest: null,
    softStatus: 'idle',
    remindedFor: null,
    bannerDismissedFor: null,
    lastCheckAt: null,
    installStatus: 'idle',
    downloadPercent: 0,
    installError: null,
  });
});

afterAll(() => {
  Object.assign(nativeBridge.update, originalUpdateBridge);
});

describe('updateStore.check (cooldown)', () => {
  it('runs on cold start when no check has happened yet', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult());

    await useUpdateStore.getState().check();

    expect(mockedCheckUpdates).toHaveBeenCalledTimes(1);
    expect(useUpdateStore.getState().checked).toBe(true);
    // A failed check must not block the next one for hours.
    expect(useUpdateStore.getState().lastCheckAt).toBeNull();
    expect(useUpdateStore.getState().softStatus).toBe('error');
  });

  it('starts the cooldown after a successful check', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ latest: release() }));

    await useUpdateStore.getState().check();

    expect(useUpdateStore.getState().lastCheckAt).not.toBeNull();
  });

  it('keeps offering a known update when a later check fails', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));
    await useUpdateStore.getState().check();
    mockedCheckUpdates.mockResolvedValue(softResult());
    await useUpdateStore.getState().check({ force: true });

    expect(useUpdateStore.getState().latest?.versionName).toBe('1.2.3');
    expect(useUpdateStore.getState().softStatus).toBe('available');
  });

  it('still offers the update after a restart inside the cooldown', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));
    await useUpdateStore.getState().check();
    const saved = storage.getString(STORAGE_KEYS.UPDATES)!;
    useUpdateStore.setState({ latest: null, softStatus: 'idle' });
    storage.setString(STORAGE_KEYS.UPDATES, saved);

    await useUpdateStore.persist.rehydrate();

    expect(useUpdateStore.getState().softStatus).toBe('available');
    expect(useUpdateStore.getState().latest?.versionName).toBe('1.2.3');
  });

  it('drops a saved release that is already installed', async () => {
    storage.setString(
      STORAGE_KEYS.UPDATES,
      JSON.stringify({ state: { latest: release({ versionName: '0.0.1' }) }, version: 0 })
    );

    await useUpdateStore.persist.rehydrate();

    expect(useUpdateStore.getState().latest).toBeNull();
    expect(useUpdateStore.getState().softStatus).toBe('idle');
  });

  it('skips within the cooldown and runs again once it has elapsed', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult());
    useUpdateStore.setState({ lastCheckAt: Date.now() });

    await useUpdateStore.getState().check();
    expect(mockedCheckUpdates).toHaveBeenCalledTimes(0);

    useUpdateStore.setState({ lastCheckAt: Date.now() - 7 * 60 * 60 * 1000 });
    await useUpdateStore.getState().check();
    expect(mockedCheckUpdates).toHaveBeenCalledTimes(1);
  });

  it('force bypasses the cooldown', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult());
    useUpdateStore.setState({ lastCheckAt: Date.now() });

    await useUpdateStore.getState().check({ force: true });

    expect(mockedCheckUpdates).toHaveBeenCalledTimes(1);
  });
});

describe('updateStore reminders', () => {
  it('marks available and notifies once per release', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));

    await useUpdateStore.getState().check();
    await useUpdateStore.getState().check({ force: true });

    expect(useUpdateStore.getState().softStatus).toBe('available');
    expect(useUpdateStore.getState().latest?.versionName).toBe('1.2.3');
    expect(useUpdateStore.getState().remindedFor).toBe('1.2.3');
    expect(mockedNotify).toHaveBeenCalledTimes(1);
    expect(mockedNotify).toHaveBeenCalledWith('1.2.3');
  });

  it('tries again while the phone blocks notifications', async () => {
    mockedNotify.mockResolvedValue(false);
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));

    await useUpdateStore.getState().check();
    expect(useUpdateStore.getState().remindedFor).toBeNull();

    mockedNotify.mockResolvedValue(true);
    await useUpdateStore.getState().check({ force: true });
    expect(useUpdateStore.getState().remindedFor).toBe('1.2.3');
  });

  it('respects the update-notification preference without burning the reminder', async () => {
    usePreferencesStore.setState({
      notifications: { updates: false, downloads: true, imports: true },
    });
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));

    await useUpdateStore.getState().check();

    expect(useUpdateStore.getState().softStatus).toBe('available');
    expect(useUpdateStore.getState().remindedFor).toBeNull();
    expect(mockedNotify).not.toHaveBeenCalled();

    usePreferencesStore.setState({
      notifications: { updates: true, downloads: true, imports: true },
    });
    await useUpdateStore.getState().check({ force: true });

    expect(useUpdateStore.getState().remindedFor).toBe('1.2.3');
    expect(mockedNotify).toHaveBeenCalledTimes(1);
  });

  it('reminds again when a newer release appears', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));
    await useUpdateStore.getState().check();
    expect(mockedNotify).toHaveBeenCalledTimes(1);

    mockedCheckUpdates.mockResolvedValue(
      softResult({ available: true, latest: release({ versionName: '2.0.0', versionCode: 20000 }) })
    );
    await useUpdateStore.getState().check({ force: true });

    expect(useUpdateStore.getState().remindedFor).toBe('2.0.0');
    expect(mockedNotify).toHaveBeenCalledTimes(2);
  });

  it('persists the reminded release to storage', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));

    await useUpdateStore.getState().check();

    const persisted = storage.getString(STORAGE_KEYS.UPDATES);
    expect(persisted).toContain('"remindedFor":"1.2.3"');
  });
});

describe('updateStore.checkSoft', () => {
  it('always runs (manual) and reports up to date', async () => {
    mockedCheckUpdates.mockResolvedValue(
      softResult({ available: false, latest: release({ versionName: '0.0.9', versionCode: 9 }) })
    );

    await useUpdateStore.getState().checkSoft();

    expect(mockedCheckUpdates).toHaveBeenCalledTimes(1);
    expect(useUpdateStore.getState().softStatus).toBe('up-to-date');
  });

  it('does not re-enter while a check is already running', async () => {
    let resolveSoft!: (value: UpdateCheckResult) => void;
    mockedCheckUpdates.mockImplementation(
      () => new Promise<UpdateCheckResult>((resolve) => (resolveSoft = resolve))
    );

    const first = useUpdateStore.getState().checkSoft();
    expect(useUpdateStore.getState().softStatus).toBe('checking');

    const second = useUpdateStore.getState().checkSoft();

    resolveSoft(softResult());

    await Promise.all([first, second]);
    expect(mockedCheckUpdates).toHaveBeenCalledTimes(1);
  });

  it('marks error when no release info is reachable', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult());

    await useUpdateStore.getState().checkSoft();

    expect(useUpdateStore.getState().softStatus).toBe('error');
    expect(useUpdateStore.getState().latest).toBeNull();
  });
});

describe('updateStore.dismissBanner', () => {
  it('remembers dismissal for the current release', async () => {
    mockedCheckUpdates.mockResolvedValue(softResult({ available: true, latest: release() }));
    await useUpdateStore.getState().check();

    useUpdateStore.getState().dismissBanner();

    expect(useUpdateStore.getState().bannerDismissedFor).toBe('1.2.3');
  });

  it('does nothing when no release is known', () => {
    useUpdateStore.getState().dismissBanner();
    expect(useUpdateStore.getState().bannerDismissedFor).toBeNull();
  });
});

describe('updateStore in-app install', () => {
  it('downloads with progress, verifies, and opens the system installer', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    let resolveDownload!: (value: {
      success: boolean;
      path: string;
      sizeBytes: number;
      sha256: string;
      onScreen: boolean;
    }) => void;
    mockedDownloadApk.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        })
    );
    mockedInstallApk.mockResolvedValue({ started: true, needsPermission: false });

    const pending = useUpdateStore.getState().startUpdate();

    expect(useUpdateStore.getState().installStatus).toBe('downloading');
    expect(mockedDownloadApk).toHaveBeenCalledWith(
      'https://example.com/sinc-1.2.3-10203.apk',
      CHECKSUM,
      '1.2.3'
    );
    expect(capturedProgressListener).not.toBeNull();

    capturedProgressListener?.({
      phase: 'downloading',
      bytesDownloaded: 512,
      bytesTotal: 1024,
      percent: 50,
    });
    expect(useUpdateStore.getState().downloadPercent).toBe(50);

    capturedProgressListener?.({
      phase: 'verifying',
      bytesDownloaded: 1024,
      bytesTotal: 1024,
      percent: 100,
    });
    expect(useUpdateStore.getState().installStatus).toBe('verifying');

    resolveDownload({
      success: true,
      path: '/cache/updates/sinc-1.2.3.apk',
      sizeBytes: 1024,
      sha256: CHECKSUM,
      onScreen: true,
    });
    await pending;

    expect(mockedInstallApk).toHaveBeenCalledTimes(1);
    expect(useUpdateStore.getState().installStatus).toBe('installing');
    expect(useUpdateStore.getState().installError).toBeNull();
  });

  it('handles the unknown-sources permission step without re-downloading', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedDownloadApk.mockResolvedValue({
      success: true,
      path: '/cache/updates/sinc-1.2.3.apk',
      sizeBytes: 1024,
      sha256: CHECKSUM,
      onScreen: true,
    });
    mockedInstallApk
      .mockResolvedValueOnce({ started: false, needsPermission: true })
      .mockResolvedValueOnce({ started: true, needsPermission: false });

    await useUpdateStore.getState().startUpdate();

    expect(useUpdateStore.getState().installStatus).toBe('needs-permission');
    expect(mockedDownloadApk).toHaveBeenCalledTimes(1);

    await useUpdateStore.getState().startUpdate();

    expect(mockedDownloadApk).toHaveBeenCalledTimes(1);
    expect(mockedInstallApk).toHaveBeenCalledTimes(2);
    expect(useUpdateStore.getState().installStatus).toBe('installing');
  });

  it('reports a checksum mismatch and does not open the installer', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedDownloadApk.mockRejectedValue(
      Object.assign(new Error('checksum mismatch'), { code: 'CHECKSUM_MISMATCH' })
    );

    await useUpdateStore.getState().startUpdate();

    expect(mockedInstallApk).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().installStatus).toBe('error');
    expect(useUpdateStore.getState().installError).toMatch(/SHA-256 verification/i);
  });

  it('refuses to install a release without a published checksum', async () => {
    useUpdateStore.setState({ latest: release({ sha256: null }), softStatus: 'available' });

    await useUpdateStore.getState().startUpdate();

    expect(mockedDownloadApk).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().installStatus).toBe('error');
    expect(useUpdateStore.getState().installError).toMatch(/verification checksum/i);
  });

  it('keeps the verified download when the installer fails to open', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedDownloadApk.mockResolvedValue({
      success: true,
      path: '/cache/updates/sinc-1.2.3.apk',
      sizeBytes: 1024,
      sha256: CHECKSUM,
      onScreen: true,
    });
    mockedInstallApk.mockRejectedValue(new Error('No activity available'));

    await useUpdateStore.getState().startUpdate();

    expect(useUpdateStore.getState().installStatus).toBe('downloaded');
    expect(useUpdateStore.getState().installError).toBe('No activity available');

    mockedInstallApk.mockResolvedValueOnce({ started: true, needsPermission: false });
    await useUpdateStore.getState().installUpdate();
    expect(useUpdateStore.getState().installStatus).toBe('installing');
    expect(useUpdateStore.getState().installError).toBeNull();
  });

  it('reports when the native updater is unavailable', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedUpdateAvailable.mockReturnValue(false);

    await useUpdateStore.getState().startUpdate();

    expect(useUpdateStore.getState().installStatus).toBe('error');
    expect(useUpdateStore.getState().installError).toMatch(/unavailable/i);
  });

  it('returns to a retryable state when the cached APK is gone', async () => {
    useUpdateStore.setState({
      latest: release(),
      softStatus: 'available',
      installStatus: 'downloaded',
    });
    mockedInstallApk.mockRejectedValue(
      Object.assign(new Error('No downloaded update is ready. Download the update again.'), {
        code: 'NO_UPDATE_FILE',
      })
    );

    await useUpdateStore.getState().installUpdate();

    expect(useUpdateStore.getState().installStatus).toBe('error');
    expect(useUpdateStore.getState().installError).toMatch(/Download the update again/);

    // "Try again" starts a fresh download instead of reopening an empty installer.
    mockedDownloadApk.mockResolvedValue({
      success: true,
      path: '/cache/updates/sinc-1.2.3.apk',
      sizeBytes: 1024,
      sha256: CHECKSUM,
      onScreen: true,
    });
    mockedInstallApk.mockResolvedValueOnce({ started: true, needsPermission: false });
    await useUpdateStore.getState().startUpdate();
    expect(mockedDownloadApk).toHaveBeenCalledTimes(1);
  });

  it('clears the transient installing state when returning from the installer', () => {
    useUpdateStore.setState({ installStatus: 'installing' });

    useUpdateStore.getState().handleForeground();

    expect(useUpdateStore.getState().installStatus).toBe('downloaded');
    expect(useUpdateStore.getState().installError).toBeNull();
  });

  it('leaves other states untouched when returning to the foreground', () => {
    useUpdateStore.setState({ installStatus: 'downloading', downloadPercent: 42 });

    useUpdateStore.getState().handleForeground();

    expect(useUpdateStore.getState().installStatus).toBe('downloading');
    expect(useUpdateStore.getState().downloadPercent).toBe(42);
  });
});

describe('updateStore resume', () => {
  const finished = {
    success: true,
    path: '/cache/updates/sinc-1.2.3.apk',
    sizeBytes: 1000,
    sha256: CHECKSUM,
    onScreen: true,
  };

  it('goes on with a started download and shows what is saved', async () => {
    useUpdateStore.setState({ latest: release({ sizeBytes: 1000 }), softStatus: 'available' });
    mockedSavedDownload.mockResolvedValue({ state: 'partial', bytes: 430 });
    let finish!: (value: typeof finished) => void;
    mockedDownloadApk.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    mockedInstallApk.mockResolvedValue({ started: true, needsPermission: false });

    const pending = useUpdateStore.getState().resumeUpdate();
    await vi.waitFor(() => expect(mockedDownloadApk).toHaveBeenCalledTimes(1));
    expect(useUpdateStore.getState().installStatus).toBe('downloading');
    expect(useUpdateStore.getState().downloadPercent).toBe(43);

    // The server has not told the size yet: the number must not jump away.
    capturedProgressListener?.({
      phase: 'waiting',
      bytesDownloaded: 430,
      bytesTotal: 0,
      percent: -1,
    });
    expect(useUpdateStore.getState().downloadPercent).toBe(43);
    expect(useUpdateStore.getState().installError).toMatch(/saved/);

    finish(finished);
    await pending;
    expect(mockedInstallApk).toHaveBeenCalledTimes(1);
  });

  it('starts nothing the user never started', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    await useUpdateStore.getState().resumeUpdate();
    expect(mockedDownloadApk).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().installStatus).toBe('idle');
  });

  it('offers a finished download without fetching it again', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedSavedDownload.mockResolvedValue({ state: 'ready', bytes: 1000 });
    await useUpdateStore.getState().resumeUpdate();
    expect(mockedDownloadApk).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().installStatus).toBe('downloaded');
  });

  it('waits with the installer when the download ends in the background', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedDownloadApk.mockResolvedValue({ ...finished, onScreen: false });
    await useUpdateStore.getState().startUpdate();
    expect(mockedInstallApk).not.toHaveBeenCalled();
    expect(useUpdateStore.getState().installStatus).toBe('downloaded');
  });

  it('goes back to the start after Cancel in the notification', async () => {
    useUpdateStore.setState({ latest: release(), softStatus: 'available' });
    mockedDownloadApk.mockRejectedValue(
      Object.assign(new Error('stopped'), { code: 'UPDATE_CANCELLED' })
    );
    await useUpdateStore.getState().startUpdate();
    expect(useUpdateStore.getState().installStatus).toBe('idle');
    expect(useUpdateStore.getState().installError).toBeNull();
  });

  it('keeps the card on screen while a check runs', () => {
    const latest = release();
    expect(isUpdateOffered({ latest, softStatus: 'checking', installStatus: 'downloading' })).toBe(
      true
    );
    expect(isUpdateOffered({ latest, softStatus: 'up-to-date', installStatus: 'idle' })).toBe(
      false
    );
  });
});
