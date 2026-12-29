import { NativeModules } from 'react-native';

/**
 * Bridge to the phone's notifications (SincNotificationsModule.kt). Does
 * nothing where they do not exist, such as in the browser and in tests, so
 * callers need no checks of their own.
 */

/** Why no song may be downloading although some are left. */
export type DownloadQueueState = 'running' | 'retrying' | 'offline' | 'wifi';

export interface NotificationChoices {
  /** The version that runs, so that it is never announced. */
  version: string;
  /** Where the daily check finds the newest release. */
  feed: string;
  updates: boolean;
  downloads: boolean;
}

export interface DownloadResult {
  /** The job of a single song: starting it again takes the card away. */
  key: string;
  title: string;
  text: string;
  artist?: string;
  artworkUrl?: string;
}

export interface NativeNotificationsModule {
  available(): boolean;
  configure(choices: NotificationChoices): Promise<void>;
  /** Says once that a release is out; false while notifications are off. */
  showUpdateAvailable(versionName: string): Promise<boolean>;
  showDownloadResult(result: DownloadResult): Promise<void>;
  /** `waiting` holds the jobs that go on by themselves once there is a connection. */
  setDownloadQueue(left: number, state: DownloadQueueState, waiting: string[]): Promise<void>;
  /** Whether Sinc may show notifications at all. */
  enabled(): Promise<boolean>;
  /** Opens the phone's own page with Sinc's notifications. */
  openSettings(): Promise<void>;
}

const unavailable: NativeNotificationsModule = {
  available: () => false,
  configure: async () => undefined,
  showUpdateAvailable: async () => false,
  showDownloadResult: async () => undefined,
  setDownloadQueue: async () => undefined,
  enabled: async () => true,
  openSettings: async () => undefined,
};

function createNotifications(): NativeNotificationsModule {
  const module = NativeModules.SincNotifications;
  if (!module) return unavailable;
  return {
    available: () => true,
    configure: ({ version, feed, updates, downloads }) =>
      module.configure(version, feed, updates, downloads),
    showUpdateAvailable: (versionName) => module.showUpdateAvailable(versionName),
    showDownloadResult: ({ key, title, text, artist, artworkUrl }) =>
      module.showDownloadResult(key, title, text, artist ?? null, artworkUrl ?? null),
    setDownloadQueue: (left, state, waiting) => module.setDownloadQueue(left, state, waiting),
    enabled: () => module.enabled(),
    openSettings: () => module.openSettings(),
  };
}

export const sincNotifications: NativeNotificationsModule = createNotifications();
