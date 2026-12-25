/**
 * App-update state. The latest GitHub release is the single source of truth
 * (there is no backend in the local app). New builds are surfaced three ways:
 * - `softStatus`/`latest`: the "Update available" badge, About screen, and
 *   the dismissible in-app banner.
 * - A once-per-release Android notification (tracked via `remindedFor` so we
 *   never nag about the same build twice, but do remind again for a newer one).
 * - Manual "Check again" in the About & updates screen (always bypasses the
 *   automatic cooldown).
 *
 * Installing an update happens in-app: the native updater downloads the APK
 * with progress, verifies its SHA-256 checksum, and hands the verified file to
 * Android's package installer so it installs over the existing app (keeping
 * all app data).
 *
 * Automatic checks run on cold start and when the app returns to foreground,
 * gated by a cooldown so the unauthenticated GitHub API (60 req/hr) is never
 * abused. All failures resolve to a quiet "error" state — update reminders
 * must never disturb playback.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { config } from '../../app/config';
import {
  APP_VERSION,
  isVersionOlder,
  checkForUpdates,
  UPDATE_CHECK_COOLDOWN_MS,
  type LatestRelease,
} from '../../services/updates/appUpdates';
import { sincNotifications } from '../../services/notifications';
import { nativeBridge } from '../../services/native';
import { usePreferencesStore } from '../preferences/preferencesStore';
import { STORAGE_KEYS, storage } from '../../utils/storage';

export type SoftUpdateStatus = 'idle' | 'checking' | 'available' | 'up-to-date' | 'error';

export type UpdateInstallStatus =
  'idle' | 'downloading' | 'verifying' | 'installing' | 'downloaded' | 'needs-permission' | 'error';

interface UpdateState {
  /** True once at least one check has completed (boot is no longer blocked on it). */
  checked: boolean;
  latest: LatestRelease | null;
  softStatus: SoftUpdateStatus;
  /** Latest release version we have already pushed a notification for. */
  remindedFor: string | null;
  /** Latest release version whose in-app banner the user dismissed. */
  bannerDismissedFor: string | null;
  /** Timestamp of the last automatic check, for the cooldown. */
  lastCheckAt: number | null;
  /** In-app APK download + installer progress. Session-only, never persisted. */
  installStatus: UpdateInstallStatus;
  /** Download progress 0..100, or -1 while the size is unknown. */
  downloadPercent: number;
  installError: string | null;
  /** Automatic check; only runs while the cooldown has elapsed unless forced. */
  check: (opts?: { force?: boolean }) => Promise<void>;
  /** Manual check from the About screen; always runs, never double-fires. */
  checkSoft: () => Promise<void>;
  dismissBanner: () => void;
  /** Downloads + verifies the latest APK, then opens Android's installer. */
  startUpdate: () => Promise<void>;
  /** Opens the installer for an already verified download (e.g. after granting permission). */
  installUpdate: () => Promise<void>;
  /** Called when the app returns to the foreground (e.g. back from the installer). */
  handleForeground: () => void;
  resetInstallState: () => void;
}

function isDownloadBusy(status: UpdateInstallStatus): boolean {
  return status === 'downloading' || status === 'verifying' || status === 'installing';
}

let progressListenerBound = false;

function ensureUpdateProgressListener(): void {
  if (progressListenerBound || !nativeBridge.update.available()) return;
  progressListenerBound = true;
  nativeBridge.update.addProgressListener((event) => {
    const state = useUpdateStore.getState();
    if (state.installStatus !== 'downloading' && state.installStatus !== 'verifying') {
      return;
    }
    if (event.phase === 'downloading') {
      useUpdateStore.setState({
        installStatus: 'downloading',
        downloadPercent:
          typeof event.percent === 'number' && event.percent >= 0
            ? Math.min(99, Math.round(event.percent))
            : -1,
      });
    } else if (event.phase === 'verifying') {
      useUpdateStore.setState({
        installStatus: 'verifying',
        downloadPercent: 100,
        installError: null,
      });
    }
  });
}

function updateErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'CHECKSUM_MISMATCH') {
    return 'The update failed SHA-256 verification and was not installed.';
  }
  if (code === 'UPDATE_URL_INVALID') {
    return 'The update download link is missing.';
  }
  if (code === 'CHECKSUM_INVALID') {
    return 'This release has no valid verification checksum, so it was not installed.';
  }
  const message = error instanceof Error ? error.message.trim() : '';
  return message || 'Could not download the update. Please try again.';
}

function isNewerThanApp(release: LatestRelease | null | undefined): boolean {
  return (
    typeof release?.versionName === 'string' && isVersionOlder(APP_VERSION, release.versionName)
  );
}

export const useUpdateStore = create<UpdateState>()(
  persist(
    (set, get) => {
      /** Resolves false when the check failed and nothing new is known. */
      const applyCheck = async (): Promise<boolean> => {
        const result = await checkForUpdates();
        const latest = result.latest;
        if (!latest) {
          // Offline or a GitHub hiccup: keep offering the update already found.
          set({ softStatus: isNewerThanApp(get().latest) ? 'available' : 'error' });
          return false;
        }
        const previousVersion = get().latest?.versionName ?? null;
        const nextVersion = latest.versionName;
        const resetInstall =
          previousVersion !== nextVersion && !isDownloadBusy(get().installStatus);
        set({
          latest,
          softStatus: result.available ? 'available' : 'up-to-date',
          ...(resetInstall
            ? { installStatus: 'idle' as const, downloadPercent: 0, installError: null }
            : null),
        });
        if (
          result.available &&
          get().remindedFor !== latest.versionName &&
          usePreferencesStore.getState().notifications.updates
        ) {
          set({ remindedFor: latest.versionName });
          void sincNotifications.showUpdateAvailable(
            latest.versionName,
            config.githubReleasePageUrl
          );
        }
        return true;
      };

      const installUpdate = async (): Promise<void> => {
        if (!nativeBridge.update.available()) {
          set({
            installStatus: 'error',
            installError: 'In-app updates are unavailable on this build.',
          });
          return;
        }
        set({ installStatus: 'installing', installError: null });
        try {
          const result = await nativeBridge.update.installApk();
          if (result.started) {
            set({ installStatus: 'installing', installError: null });
          } else if (result.needsPermission) {
            set({ installStatus: 'needs-permission', installError: null });
          } else {
            set({
              installStatus: 'downloaded',
              installError: 'Could not open the package installer.',
            });
          }
        } catch (error) {
          const code = (error as { code?: unknown } | null)?.code;
          const message = error instanceof Error ? error.message.trim() : '';
          if (code === 'NO_UPDATE_FILE') {
            // The cached APK vanished (cache eviction or cleanup between
            // download and install). Reset to the retryable error state so the
            // next tap downloads again instead of reopening an empty installer.
            set({
              installStatus: 'error',
              downloadPercent: 0,
              installError: message || 'The downloaded update is gone. Download it again.',
            });
            return;
          }
          set({
            installStatus: 'downloaded',
            installError: message || 'Could not open the package installer.',
          });
        }
      };

      return {
        checked: false,
        latest: null,
        softStatus: 'idle',
        remindedFor: null,
        bannerDismissedFor: null,
        lastCheckAt: null,
        installStatus: 'idle',
        downloadPercent: 0,
        installError: null,

        check: async ({ force = false } = {}) => {
          if (get().softStatus === 'checking') return;
          const { lastCheckAt } = get();
          if (!force && lastCheckAt && Date.now() - lastCheckAt < UPDATE_CHECK_COOLDOWN_MS) {
            return;
          }
          set({ checked: true, softStatus: 'checking' });
          // A failed check must not start the cooldown.
          if (await applyCheck()) set({ lastCheckAt: Date.now() });
        },

        checkSoft: async () => {
          if (get().softStatus === 'checking') return;
          set({ checked: true, softStatus: 'checking' });
          const succeeded = await applyCheck();
          // A manual check also resets the automatic-check cooldown; otherwise
          // the next foreground would immediately hit GitHub again.
          if (succeeded) set({ lastCheckAt: Date.now() });
        },

        dismissBanner: () => {
          const latest = get().latest;
          if (latest) set({ bannerDismissedFor: latest.versionName });
        },

        startUpdate: async () => {
          const state = get();
          if (isDownloadBusy(state.installStatus)) return;
          if (state.installStatus === 'downloaded' || state.installStatus === 'needs-permission') {
            await installUpdate();
            return;
          }
          const latest = state.latest;
          if (!latest) {
            set({
              installStatus: 'error',
              installError: 'No update information is available yet.',
            });
            return;
          }
          if (!latest.sha256) {
            set({
              installStatus: 'error',
              installError:
                "This release has no verification checksum, so it can't be installed in-app.",
            });
            return;
          }
          if (!nativeBridge.update.available()) {
            set({
              installStatus: 'error',
              installError: 'In-app updates are unavailable on this build.',
            });
            return;
          }

          ensureUpdateProgressListener();
          set({ installStatus: 'downloading', downloadPercent: 0, installError: null });
          try {
            await nativeBridge.update.downloadApk(latest.apkUrl, latest.sha256, latest.versionName);
            if (get().installStatus === 'downloading' || get().installStatus === 'verifying') {
              set({ installStatus: 'downloaded', downloadPercent: 100 });
            }
            await installUpdate();
          } catch (error) {
            set({
              installStatus: 'error',
              downloadPercent: 0,
              installError: updateErrorMessage(error),
            });
          }
        },

        installUpdate,

        handleForeground: () => {
          // Coming back from the system installer means it was cancelled or
          // already finished (a successful in-place update restarts the app).
          // Clear the transient state so the install button becomes usable.
          if (get().installStatus === 'installing') {
            set({ installStatus: 'downloaded', installError: null });
          }
        },

        resetInstallState: () =>
          set({ installStatus: 'idle', downloadPercent: 0, installError: null }),
      };
    },
    {
      name: STORAGE_KEYS.UPDATES,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      // Survives restarts so we don't re-notify/re-banner the same release and
      // keep the check cooldown across sessions. Transient download/install
      // progress is intentionally session-only.
      partialize: (state) => ({
        remindedFor: state.remindedFor,
        bannerDismissedFor: state.bannerDismissedFor,
        lastCheckAt: state.lastCheckAt,
        latest: state.latest,
      }),
      // The cooldown outlives a restart, so the release it found must as well.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<UpdateState>;
        const available = isNewerThanApp(saved.latest);
        return {
          ...current,
          ...saved,
          latest: available ? (saved.latest ?? null) : null,
          softStatus: available ? 'available' : current.softStatus,
        };
      },
    }
  )
);
