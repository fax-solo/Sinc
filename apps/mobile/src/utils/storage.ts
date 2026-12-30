/**
 * Storage abstraction. MMKV is the primary implementation; an in-memory
 * fallback keeps the module tree RN-free so it can be unit tested in Node.
 */

export interface KVStorage {
  getString(key: string): string | null;
  setString(key: string, value: string): void;
  remove(key: string): void;
  /** Removes many at once, and gives the space back to the phone. */
  removeAll(keys: string[]): void;
  keys(): string[];
  clear(): void;
  getObject<T>(key: string): T | null;
  setObject<T>(key: string, value: T): void;
}

export function createStorage(): KVStorage {
  try {
    // Lazy require keeps the module tree RN-free for unit tests.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { MMKV } = require('react-native-mmkv') as {
      MMKV: new (opts: { id: string }) => MMKVLike;
    };
    if (!MMKV) throw new Error('MMKV unavailable');
    const mmkv = new MMKV({ id: 'sinc-storage' });

    return {
      getString: (key) => mmkv.getString(key) ?? null,
      setString: (key, value) => mmkv.set(key, value),
      remove: (key) => mmkv.delete(key),
      removeAll: (keys) => {
        for (const key of keys) mmkv.delete(key);
        mmkv.trim();
      },
      keys: () => mmkv.getAllKeys(),
      clear: () => mmkv.clearAll(),
      getObject: <T>(key: string) => {
        const val = mmkv.getString(key);
        if (!val) return null;
        try {
          return JSON.parse(val) as T;
        } catch {
          return null;
        }
      },
      setObject: <T>(key: string, value: T) => mmkv.set(key, JSON.stringify(value)),
    };
  } catch {
    const memory = new Map<string, string>();
    return {
      getString: (key) => memory.get(key) ?? null,
      setString: (key, value) => memory.set(key, value),
      remove: (key) => memory.delete(key),
      removeAll: (keys) => keys.forEach((key) => memory.delete(key)),
      keys: () => [...memory.keys()],
      clear: () => memory.clear(),
      getObject: <T>(key: string) => {
        const val = memory.get(key);
        if (!val) return null;
        try {
          return JSON.parse(val) as T;
        } catch {
          return null;
        }
      },
      setObject: <T>(key: string, value: T) => memory.set(key, JSON.stringify(value)),
    };
  }
}

interface MMKVLike {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
  getAllKeys(): string[];
  trim(): void;
  clearAll(): void;
}

export const storage: KVStorage = createStorage();

export const STORAGE_KEYS = {
  SESSION: 'sinc.session',
  SETTINGS: 'sinc.settings',
  PLAYER: 'sinc.player',
  RECENT_SEARCHES: 'sinc.recentSearches',
  LIBRARY: 'sinc.library',
  DOWNLOADS: 'sinc.downloads',
  LYRICS: 'sinc.lyrics',
  LYRICS_OFFSETS: 'sinc.lyricsOffsets',
  LYRICS_MISSES: 'sinc.lyricsMisses',
  LYRICS_REFRESHES: 'sinc.lyricsRefreshes',
  LYRICS_PREFS: 'sinc.lyricsPrefs',
  LYRICS_SOURCES: 'sinc.lyricsSources',
  LYRICS_PINNED: 'sinc.lyricsPinned',
  DOWNLOAD_PREFS: 'sinc.downloadPrefs',
  CANVAS_SOURCES: 'sinc.canvasSources',
  SEARCH_CACHE: 'sinc.cache.search',
  HOME_CACHE: 'sinc.cache.home',
  PERSONALIZED_HOME_CACHE: 'sinc.cache.homePersonalized',
  /** How often the listener asked Home for other picks today. */
  HOME_PICKS: 'sinc.homePicks',
  LOCK: 'sinc.lock',
  ANALYTICS: 'sinc.analytics',
  UPDATES: 'sinc.updates',
  /** v2: older entries may hold a 30-second preview or another recording. */
  STREAM_CACHE: 'sinc.streamCache.v2',
  /** Which YouTube Music recording belongs to a song, so it is searched once. */
  YT_MATCHES: 'sinc.ytMatches',
  YT_CLIPS: 'sinc.ytClips',
  CANVAS_CHOICES: 'sinc.canvasChoices',
  LEGACY_STREAM_CACHE: 'sinc.streamCache',
  NOTIFICATIONS: 'sinc.notifications',
  UI_PREFS: 'sinc.uiPrefs',
  PROFILE: 'sinc.profile',
  BACKUP_INFO: 'sinc.backupInfo',
  /** How many library items this install last saved to Music/Sinc. */
  BACKUP_GUARD: 'sinc.backupGuard',
  BACKUP_INCLUDE_HISTORY: 'sinc.backupIncludeHistory',
  PERSONALIZATION: 'sinc.personalization',
  ONBOARDING: 'sinc.onboarding',
  LISTENING_JOURNAL: 'sinc.listeningJournal',
  SPOTIFY_MATCH_CACHE: 'sinc.spotifyMatchCache',
  TELEMETRY: 'sinc.telemetry',
  ACCOUNT: 'sinc.account',
  /** What this phone and the account last agreed on. */
  ACCOUNT_SYNC: 'sinc.account.sync',
  ACCOUNT_SYNCED_AT: 'sinc.account.syncedAt',
  ACCOUNT_DELETED: 'sinc.account.deleted',
  /** v2: the phone model was added, so everyone is told again. */
  INSTALL_NOTICE: 'sinc.telemetry.noticeRead.v2',
  /** Set once songs, lyrics and Canvas of a restored library are complete. */
  RESTORE_REPAIRED: 'sinc.restoreRepaired',
  RESTORE_PROMPT_DISMISSED: 'sinc.restorePromptDismissed',
  DISPLAY_PREFS: 'sinc.displayPrefs',
  CROSSFADE: 'sinc.crossfade',
} as const;
