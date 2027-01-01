import { useCanvasChoices } from '../canvas/canvasChoices';
import { create } from 'zustand';
import { AppState, type AppStateStatus } from 'react-native';
import { nativeBridge } from '../native';
import type { BackupStoragePermissionStatus } from '../native/types';
import { useLibraryStore } from '../library/libraryStore';
import {
  readPlaylistCovers,
  restorePlaylistCovers,
  tidyPlaylistCovers,
} from '../library/playlistCovers';
import {
  deriveDownloadedIds,
  normalizePersistedDownloads,
  useDownloadsStore,
} from '../library/downloadsStore';
import { useDownloadPreferences } from '../library/downloadPreferences';
import { useCrossfade } from '../player/crossfade';
import { useLyricsPreferences } from '../lyrics/lyricsPreferences';
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { useAuthStore } from '../../features/auth/authStore';
import {
  DEFAULT_PROFILE,
  useProfileStore,
  type UserProfileData,
} from '../../features/profile/profileStore';
import { usePreferencesStore } from '../../features/preferences/preferencesStore';
import { useSearchStore } from '../../features/search/searchStore';
import { useNotificationStore } from '../../features/notifications/notificationStore';
import {
  usePersonalizationStore,
  withPersonalizationSyncSuppressed,
} from '../local/personalizationStore';
import { useLyricsStore } from '../lyrics/lyricsStore';
import { listeningJournal } from '../history/listeningJournal';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  BACKUP_VERSION,
  normalizeBackupPayload,
  normalizeCustomAvatar,
  pickProfileFields,
  type BackupCustomAvatar,
  type BackupProfile,
  type BackupState,
  type RestoreSummary,
  type SincBackupPayload,
} from './backupPayload';
import { currentBackupSettings, restoreBackupSettings } from './backupSettings';
import {
  continueRestoreRepair,
  pendingRestoredDownloads,
  protectRestoredLyrics,
  restoreDownloadRecords,
  scanRestoreFiles,
  startRestoreRepair,
} from './restoredDownloads';
import { useAccountStore } from '../online/accountStore';
export * from './backupPayload';

const initialBackupInfo = storage.getObject<{
  time: number;
  path: string;
  sizeBytes: number;
}>(STORAGE_KEYS.BACKUP_INFO);

export const useBackupStore = create<BackupState>((set) => ({
  isSaving: false,
  isRestoring: false,
  lastBackupTime: initialBackupInfo?.time ?? null,
  lastBackupPath: initialBackupInfo?.path ?? null,
  lastBackupSizeBytes: initialBackupInfo?.sizeBytes ?? null,
  autoBackupEnabled: true,
  lastRestoreSummary: null,
  restoreNotice: null,
  setLastBackupInfo: (info) => {
    storage.setObject(STORAGE_KEYS.BACKUP_INFO, info);
    set({
      lastBackupTime: info.time,
      lastBackupPath: info.path,
      lastBackupSizeBytes: info.sizeBytes,
    });
  },
  setAutoBackupEnabled: (enabled) => set({ autoBackupEnabled: enabled }),
  setRestoreNotice: (notice) => set({ restoreNotice: notice }),
  clearRestoreNotice: () => set({ restoreNotice: null }),
}));

export type BackupPromptMode = 'permission' | 'picker';

interface BackupPromptState {
  visible: boolean;
  mode: BackupPromptMode | null;
  showPermission: () => void;
  showPicker: () => void;
  hide: () => void;
}

/**
 * First-run restore prompt state. The actual modal lives in the UI layer
 * (`RestorePromptHost`) so this service stays free of React Native UI code
 * and can be unit-tested in Node.
 */
export const useBackupPromptStore = create<BackupPromptState>((set) => ({
  visible: false,
  mode: null,
  showPermission: () => set({ visible: true, mode: 'permission' }),
  showPicker: () => set({ visible: true, mode: 'picker' }),
  hide: () => set({ visible: false, mode: null }),
}));

// ---- Build / save / read ---------------------------------------------------

/** Small enough for any backup, and without the place a photo was taken. */
const BACKUP_PHOTO_SIZE = 1024;

async function readAvatarForBackup(): Promise<BackupCustomAvatar | null> {
  try {
    const base64 = await nativeBridge.backup.readAvatarThumbnail?.(BACKUP_PHOTO_SIZE);
    return base64 ? { base64, mimeType: 'image/jpeg' } : null;
  } catch (error) {
    console.warn('Could not read custom avatar for backup:', error);
    return null;
  }
}

/**
 * Whether backups include listening history (taste events + journal). On by
 * default so a reinstall restores the full experience; users can turn it off
 * to keep their listening data on this device only.
 */
export function backupIncludesHistory(): boolean {
  return storage.getString(STORAGE_KEYS.BACKUP_INCLUDE_HISTORY) !== '0';
}

export function setBackupIncludesHistory(include: boolean): void {
  storage.setString(STORAGE_KEYS.BACKUP_INCLUDE_HISTORY, include ? '1' : '0');
  // The file on the phone must follow, also when nothing else changes.
  unsavedChanges = true;
}

/**
 * Builds the complete v2 payload ready for serialization and saving. Every
 * persisted user datastore is included explicitly; security/lock keys are not.
 */
export function buildBackupPayload(
  customAvatar: BackupCustomAvatar | null = null,
  playlistCovers: Record<string, string> = {}
): SincBackupPayload {
  const includeHistory = backupIncludesHistory();
  const library = useLibraryStore.getState();
  const downloadsState = useDownloadsStore.getState();
  const auth = useAuthStore.getState();
  const profileState = useProfileStore.getState();
  const lyricsState = useLyricsStore.getState();
  const preferencesState = usePreferencesStore.getState();
  const personalizationState = usePersonalizationStore.getState();
  const searchState = useSearchStore.getState();
  const notificationState = useNotificationStore.getState();
  const analyticsRaw = storage.getObject<{ enabled?: unknown }>(STORAGE_KEYS.ANALYTICS);

  const profile: BackupProfile = {
    id: auth.user?.id ?? 'local',
    ...pickProfileFields(profileState),
  };

  return {
    version: BACKUP_VERSION,
    createdAt: Date.now(),
    profile,
    customAvatar: normalizeCustomAvatar(customAvatar),
    favoriteTracks: library.favoriteTracks ?? [],
    recentlyPlayed: library.recentlyPlayed ?? [],
    followedArtists: library.followedArtists ?? [],
    followedAlbums: library.followedAlbums ?? [],
    playlists: library.playlists ?? [],
    playlistCovers,
    recentlyPlayedPlaylistIds: library.recentlyPlayedPlaylistIds ?? [],
    playStats: library.playStats ?? {},
    skipStats: library.skipStats ?? {},
    artistPlayStats: library.artistPlayStats ?? {},
    thumbsUp: library.thumbsUp ?? {},
    thumbsDown: library.thumbsDown ?? {},
    hiddenTrackIds: library.hiddenTrackIds ?? [],
    hiddenArtistNames: library.hiddenArtistNames ?? [],
    discoveryPreference: library.discoveryPreference ?? 0.5,
    // Every row, also one whose file is missing or still on its way: leaving it
    // out would lose the song for good with the next automatic save.
    downloads: downloadsState.downloads ?? [],
    lyrics: {
      cache: lyricsState.cache ?? {},
      offsets: lyricsState.offsets ?? {},
      misses: storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {},
    },
    canvasChoices: useCanvasChoices.getState().choices,
    preferences: {
      notifications: {
        updates: preferencesState.notifications?.updates ?? true,
        downloads: preferencesState.notifications?.downloads ?? true,
        imports: preferencesState.notifications?.imports ?? true,
      },
    },
    settings: currentBackupSettings(),
    personalization: {
      enabled: personalizationState.enabled,
      discoveryMode: personalizationState.discoveryMode,
      discoveryPreference: personalizationState.discoveryPreference,
      events: includeHistory ? (personalizationState.events ?? []) : [],
      initialFavoriteGenres: personalizationState.initialFavoriteGenres ?? [],
      initialFavoriteArtists: personalizationState.initialFavoriteArtists ?? [],
      onboardingCompleted: personalizationState.onboardingCompleted,
    },
    journal: includeHistory ? listeningJournal.exportRecords() : [],
    recentSearches: includeHistory ? (searchState.recentSearches ?? []) : [],
    notifications: notificationState.notifications ?? [],
    analytics: {
      enabled: typeof analyticsRaw?.enabled === 'boolean' ? analyticsRaw.enabled : false,
    },
  };
}

export interface BackupSaveOutcome {
  success: boolean;
  path?: string;
  sizeBytes?: number;
  cancelled?: boolean;
  errorCode?: string;
}

function errorCodeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Hands the backup to `write`. One that is too big to be read again is written
 * without the lyrics that can be found again: first those of songs that are not
 * downloaded, then all of them.
 */
async function writeBackup<T>(
  write: (json: string) => Promise<T>
): Promise<{ result: T; payload: SincBackupPayload }> {
  const payload = buildBackupPayload(
    await readAvatarForBackup(),
    await readPlaylistCovers(useLibraryStore.getState().playlists)
  );
  const downloaded = new Set(payload.downloads.map((record) => record.track.id));
  const lyricsToKeep = [() => true, (id: string) => downloaded.has(id), () => false];
  for (let attempt = 0; ; attempt += 1) {
    const cache = Object.fromEntries(
      Object.entries(payload.lyrics.cache).filter(([id]) => lyricsToKeep[attempt](id))
    );
    try {
      // No indentation: with word-timed lyrics it can triple the file.
      const json = JSON.stringify({ ...payload, lyrics: { ...payload.lyrics, cache } });
      return { result: await write(json), payload };
    } catch (error) {
      if (errorCodeOf(error) !== 'BACKUP_TOO_LARGE' || attempt + 1 >= lyricsToKeep.length) {
        throw error;
      }
    }
  }
}

function backupSaved(result: { path: string; timestamp: number; sizeBytes: number }) {
  useBackupStore.getState().setLastBackupInfo({
    time: result.timestamp || Date.now(),
    path: result.path,
    sizeBytes: result.sizeBytes,
  });
  return { success: true, path: result.path, sizeBytes: result.sizeBytes };
}

async function saveNow(everyCopy: boolean): Promise<BackupSaveOutcome> {
  // Half of the library may still be the old one.
  if (useBackupStore.getState().isRestoring) return { success: false };
  useBackupStore.setState({ isSaving: true });
  unsavedChanges = false;
  try {
    const { result, payload } = await writeBackup((json) =>
      nativeBridge.backup.saveBackup(json, everyCopy)
    );
    if (!result.success) {
      unsavedChanges = true;
      return { success: false };
    }
    rememberSavedBackup(payload);
    return backupSaved(result);
  } catch (error) {
    unsavedChanges = true;
    console.warn('saveBackupToDevice failed:', error);
    const errorCode = errorCodeOf(error);
    return { success: false, ...(errorCode ? { errorCode } : null) };
  } finally {
    useBackupStore.setState({ isSaving: false });
  }
}

/** False once everything is in the backup file. */
let unsavedChanges = true;
let saving: Promise<BackupSaveOutcome> | null = null;
let nextSave: Promise<BackupSaveOutcome> | null = null;
let nextSaveEveryCopy = false;

/** One save at a time. Whoever asks during a save shares the one after it. */
function save(everyCopy: boolean): Promise<BackupSaveOutcome> {
  if (!saving) {
    saving = saveNow(everyCopy).finally(() => {
      saving = null;
    });
    return saving;
  }
  nextSaveEveryCopy ||= everyCopy;
  nextSave ??= saving.then(() => {
    const every = nextSaveEveryCopy;
    nextSave = null;
    nextSaveEveryCopy = false;
    return save(every);
  });
  return nextSave;
}

/**
 * Saves current profile, library, preferences and history to persistent phone
 * storage (Music/Sinc).
 */
export async function saveBackupToDevice(): Promise<BackupSaveOutcome> {
  return nativeBridge.backup.available() ? save(true) : { success: false };
}

/**
 * SAF fallback: saves the backup through Android's document picker when direct
 * Music/Sinc access is unavailable.
 */
export async function saveBackupWithPicker(): Promise<BackupSaveOutcome> {
  if (!nativeBridge.backup.available()) {
    return { success: false };
  }

  useBackupStore.setState({ isSaving: true });
  try {
    const { result } = await writeBackup((json) => nativeBridge.backup.saveBackupWithPicker(json));
    return result.success
      ? backupSaved(result)
      : { success: false, cancelled: Boolean(result.cancelled) };
  } catch (error) {
    console.warn('saveBackupWithPicker failed:', error);
    const errorCode = errorCodeOf(error);
    return { success: false, ...(errorCode ? { errorCode } : null) };
  } finally {
    useBackupStore.setState({ isSaving: false });
  }
}

/** The phone holds up to this many copies, see SincBackupModule. */
const BACKUP_COPIES = 4;

/** The newest copy that still works. `found` says whether there was any file. */
async function readBestCopy(): Promise<{ found: boolean; payload: SincBackupPayload | null }> {
  for (let copy = 0; copy < BACKUP_COPIES; copy += 1) {
    const result = await nativeBridge.backup.readBackup(copy);
    if (!result.exists) return { found: copy > 0, payload: null };
    try {
      const payload = result.data ? normalizeBackupPayload(JSON.parse(result.data)) : null;
      if (payload) return { found: true, payload };
    } catch {
      // Damaged; an older copy may be fine.
    }
  }
  return { found: true, payload: null };
}

/**
 * Reads persistent backup from phone storage and migrates it to v2.
 */
export async function readBackupFromDevice(): Promise<SincBackupPayload | null> {
  if (!nativeBridge.backup.available()) {
    return null;
  }

  try {
    return (await readBestCopy()).payload;
  } catch (error) {
    console.warn('readBackupFromDevice failed:', error);
    return null;
  }
}

export interface BackupPickerReadResult {
  cancelled: boolean;
  payload: SincBackupPayload | null;
  error?: string;
}

/**
 * SAF fallback: lets the user pick a backup JSON file from anywhere on the
 * device and returns its normalized payload.
 */
export async function readBackupFromPicker(): Promise<BackupPickerReadResult> {
  if (!nativeBridge.backup.available()) {
    return { cancelled: true, payload: null };
  }
  try {
    const result = await nativeBridge.backup.pickBackupFile();
    if (!result.selected || !result.data) {
      return { cancelled: true, payload: null };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(result.data);
    } catch {
      return {
        cancelled: false,
        payload: null,
        error: 'That file is not a valid Sinc backup.',
      };
    }
    const payload = normalizeBackupPayload(raw);
    if (!payload) {
      return {
        cancelled: false,
        payload: null,
        error: 'That file is not a supported Sinc backup.',
      };
    }
    return { cancelled: false, payload };
  } catch (error) {
    const message = error instanceof Error ? error.message.trim() : '';
    return {
      cancelled: false,
      payload: null,
      error: message || 'Could not read the selected backup file.',
    };
  }
}

// ---- Storage access --------------------------------------------------------

export async function getBackupStorageAccess(): Promise<BackupStoragePermissionStatus | null> {
  if (!nativeBridge.backup.available()) return null;
  try {
    const status = await nativeBridge.backup.getStoragePermissionStatus();
    if (!status || typeof status.granted !== 'boolean') return null;
    return status;
  } catch {
    // Older native builds or test bridges may not expose the probe; callers
    // fall back to attempting the operation directly.
    return null;
  }
}

export async function requestBackupStorageAccess(): Promise<boolean> {
  if (!nativeBridge.backup.available()) return false;
  try {
    const result = await nativeBridge.backup.requestStoragePermission();
    return Boolean(result?.granted);
  } catch (error) {
    console.warn('requestBackupStorageAccess failed:', error);
    return false;
  }
}

export function formatRestoreSummary(summary: RestoreSummary): string {
  const parts: string[] = [];
  if (summary.favoriteTracks > 0) parts.push(`${summary.favoriteTracks} liked songs`);
  if (summary.playlists > 0) parts.push(`${summary.playlists} playlists`);
  if (summary.downloads > 0) parts.push(`${summary.downloads} downloads`);
  const restored =
    parts.length === 0
      ? 'Your Sinc profile and settings were restored'
      : `Restored ${parts.join(', ')} and your settings`;
  const pending = summary.downloadsPending;
  if (pending === 0) return restored;
  return `${restored}. ${pending} missing ${pending === 1 ? 'song is' : 'songs are'} downloading again.`;
}

async function restoreCustomAvatarFromBackup(
  payload: SincBackupPayload
): Promise<string | undefined> {
  if (!payload.customAvatar?.base64 || !nativeBridge.backup.available()) return undefined;
  try {
    const uri = await nativeBridge.backup.restoreCustomAvatar(payload.customAvatar.base64);
    return uri ?? undefined;
  } catch (error) {
    console.warn('Could not restore custom avatar:', error);
    return undefined;
  }
}

// ---- Restore ---------------------------------------------------------------

/**
 * Restores all supported user state from a backup payload, verifying and
 * reconnecting downloaded files in Music/Sinc. Accepts v1 and v2 payloads; v1
 * is migrated in memory first. Lock/biometric state is never read or written.
 */
export async function restoreFromBackup(
  rawPayload: unknown,
  options: { announce?: boolean } = {}
): Promise<boolean> {
  const payload = normalizeBackupPayload(rawPayload);
  if (!payload) {
    if (options.announce !== false) {
      useBackupStore.setState({
        restoreNotice: {
          message: 'The backup file is missing or in an unsupported format.',
          tone: 'error',
        },
      });
    }
    return false;
  }
  const announce = options.announce !== false;

  useBackupStore.setState({ isRestoring: true });
  try {
    // 1. Reconnect downloads. App storage is wiped on uninstall, so an old
    // private path never proves that a file still exists. Songs survive through
    // their published copy; the ones that are gone are downloaded again.
    // The name of a Canvas file depends on what was chosen for its song.
    useCanvasChoices.getState().restore(payload.canvasChoices);
    const files = await scanRestoreFiles();
    const restoredDownloads = normalizePersistedDownloads(
      restoreDownloadRecords(payload.downloads, useDownloadsStore.getState().downloads, files)
    );
    const restoredDownloadIds = deriveDownloadedIds(restoredDownloads);

    // Update downloads store without triggering resumeInFlight side effects.
    useDownloadsStore.setState({
      downloads: restoredDownloads,
      downloadedIds: restoredDownloadIds,
      pausedIds: new Set<string>(),
    });

    const playlists = await restorePlaylistCovers(payload.playlists, payload.playlistCovers);

    // 2. Restore library data, rebuilding lookup sets and suppressing the
    // personalization listener so restore does not synthesize new events.
    withPersonalizationSyncSuppressed(() => {
      useLibraryStore.setState({
        favoriteTracks: payload.favoriteTracks,
        favoriteIds: new Set(payload.favoriteTracks.map((t) => t.id)),
        recentlyPlayed: payload.recentlyPlayed,
        followedArtists: payload.followedArtists,
        followedArtistIds: new Set(payload.followedArtists.map((a) => a.id)),
        followedAlbums: payload.followedAlbums,
        followedAlbumIds: new Set(payload.followedAlbums.map((a) => a.id)),
        playlists,
        recentlyPlayedPlaylistIds: payload.recentlyPlayedPlaylistIds,
        playStats: payload.playStats,
        skipStats: payload.skipStats,
        artistPlayStats: payload.artistPlayStats,
        thumbsUp: payload.thumbsUp,
        thumbsDown: payload.thumbsDown,
        hiddenTrackIds: payload.hiddenTrackIds,
        hiddenArtistNames: payload.hiddenArtistNames,
        discoveryPreference: payload.discoveryPreference,
      });
    });

    tidyPlaylistCovers();

    // 3. Restore profile + custom avatar file.
    const restoredAvatarUri = await restoreCustomAvatarFromBackup(payload);
    const legacyAvatarUri = payload.profile.customAvatarUri;
    const customAvatarUri =
      restoredAvatarUri ??
      (legacyAvatarUri && /^https?:\/\//i.test(legacyAvatarUri) ? legacyAvatarUri : undefined);
    const profileData: UserProfileData = {
      ...pickProfileFields(payload.profile),
      customAvatarUri,
    };
    // Whoever is signed in keeps the name of the account.
    const account = useAccountStore.getState().username;
    if (account) profileData.username = account;
    storage.setObject(STORAGE_KEYS.PROFILE, profileData);
    useProfileStore.setState(profileData);
    if (profileData.username) {
      useAuthStore.setState((s) => ({
        user: {
          ...s.user,
          username: profileData.username,
        },
      }));
    }

    // 4. Restore lyrics cache, sync offsets, and negative-cache misses.
    useLyricsStore.setState({
      cache: payload.lyrics.cache,
      offsets: payload.lyrics.offsets,
    });
    storage.setObject(STORAGE_KEYS.LYRICS, payload.lyrics.cache);
    storage.setObject(STORAGE_KEYS.LYRICS_OFFSETS, payload.lyrics.offsets);
    storage.setObject(STORAGE_KEYS.LYRICS_MISSES, payload.lyrics.misses);
    protectRestoredLyrics();

    // 5. Restore notification, lyrics, Canvas and download preferences.
    usePreferencesStore.setState({
      notifications: payload.preferences.notifications,
    });
    restoreBackupSettings(payload.settings);

    // 6. Restore personalization (onboarding state + discovery settings).
    usePersonalizationStore.setState({
      enabled: payload.personalization.enabled,
      discoveryMode: payload.personalization.discoveryMode,
      discoveryPreference: payload.personalization.discoveryPreference,
      events: payload.personalization.events,
      initialFavoriteGenres: payload.personalization.initialFavoriteGenres,
      initialFavoriteArtists: payload.personalization.initialFavoriteArtists,
      onboardingCompleted: payload.personalization.onboardingCompleted,
    });

    // 7. Restore listening journal (also rebuilds its in-memory caches).
    listeningJournal.replaceAll(payload.journal);

    // 8. Restore recent searches, in-app notifications and analytics opt-in.
    useSearchStore.setState({ recentSearches: payload.recentSearches });
    useNotificationStore.setState({ notifications: payload.notifications });
    storage.setObject(STORAGE_KEYS.ANALYTICS, payload.analytics);

    const summary: RestoreSummary = {
      favoriteTracks: payload.favoriteTracks.length,
      playlists: payload.playlists.length,
      downloads: restoredDownloadIds.size,
      downloadsPending: pendingRestoredDownloads(restoredDownloads),
      journalEvents: payload.journal.length,
      lyrics: Object.keys(payload.lyrics.cache).length,
    };
    useBackupStore.setState({
      lastRestoreSummary: summary,
      ...(announce
        ? {
            restoreNotice: {
              message: formatRestoreSummary(summary),
              tone: 'success' as const,
            },
          }
        : null),
    });
    startRestoreRepair();

    return true;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? 'Could not restore your backup.');
    console.warn('restoreFromBackup failed:', message);
    if (announce) {
      useBackupStore.setState({
        restoreNotice: { message, tone: 'error' },
      });
    }
    return false;
  } finally {
    useBackupStore.setState({ isRestoring: false });
  }
}

// ---- Automatic restore / permission flow ----------------------------------

function isFreshDeviceState(): boolean {
  const library = useLibraryStore.getState();
  const downloads = useDownloadsStore.getState();
  const profile = useProfileStore.getState();
  const personalization = usePersonalizationStore.getState();
  const lyrics = useLyricsStore.getState();
  const searches = useSearchStore.getState();
  const notifications = useNotificationStore.getState();
  const prefs = usePreferencesStore.getState().notifications;

  // Any surviving user signal means this is not a reinstall: auto-restoring
  // would overwrite real data. lastActiveDate is skipped because it is a
  // timestamp rather than a choice the user made.
  const profileUntouched =
    profile.username === DEFAULT_PROFILE.username &&
    profile.displayName === DEFAULT_PROFILE.displayName &&
    profile.bio === DEFAULT_PROFILE.bio &&
    profile.avatarId === DEFAULT_PROFILE.avatarId &&
    !profile.customAvatarUri &&
    profile.badge === DEFAULT_PROFILE.badge &&
    profile.streakDays === DEFAULT_PROFILE.streakDays &&
    profile.theme === DEFAULT_PROFILE.theme &&
    profile.accentColor === DEFAULT_PROFILE.accentColor &&
    profile.dynamicColor === DEFAULT_PROFILE.dynamicColor &&
    profile.reduceMotion === DEFAULT_PROFILE.reduceMotion &&
    profile.textSize === DEFAULT_PROFILE.textSize &&
    profile.downloadQuality === DEFAULT_PROFILE.downloadQuality &&
    profile.downloadOnWifiOnly === DEFAULT_PROFILE.downloadOnWifiOnly &&
    profile.autoDownload === DEFAULT_PROFILE.autoDownload &&
    profile.downloadFolder === DEFAULT_PROFILE.downloadFolder &&
    profile.autoplaySimilar === DEFAULT_PROFILE.autoplaySimilar;

  return (
    profileUntouched &&
    library.favoriteTracks.length === 0 &&
    library.recentlyPlayed.length === 0 &&
    library.followedArtists.length === 0 &&
    library.followedAlbums.length === 0 &&
    library.playlists.length === 0 &&
    library.recentlyPlayedPlaylistIds.length === 0 &&
    Object.keys(library.playStats).length === 0 &&
    Object.keys(library.skipStats).length === 0 &&
    Object.keys(library.artistPlayStats).length === 0 &&
    Object.keys(library.thumbsUp).length === 0 &&
    Object.keys(library.thumbsDown).length === 0 &&
    library.hiddenTrackIds.length === 0 &&
    library.hiddenArtistNames.length === 0 &&
    library.discoveryPreference === 0.5 &&
    downloads.downloads.length === 0 &&
    personalization.enabled &&
    personalization.events.length === 0 &&
    !personalization.onboardingCompleted &&
    personalization.discoveryMode === 'balanced' &&
    personalization.discoveryPreference === 0.5 &&
    Object.keys(lyrics.cache).length === 0 &&
    Object.keys(lyrics.offsets).length === 0 &&
    listeningJournal.getRecordCount() === 0 &&
    searches.recentSearches.length === 0 &&
    notifications.notifications.length === 0 &&
    prefs.updates &&
    prefs.downloads &&
    prefs.imports
  );
}

/** Remembers that the user declined the automatic restore prompt. */
export function dismissRestorePrompt(): void {
  storage.setString(STORAGE_KEYS.RESTORE_PROMPT_DISMISSED, '1');
  useBackupPromptStore.getState().hide();
}

function restorePromptDismissed(): boolean {
  return storage.getString(STORAGE_KEYS.RESTORE_PROMPT_DISMISSED) === '1';
}

/**
 * Checks if current app is a fresh install (or empty library), and auto-restores
 * if a backup exists. When storage access has not been granted, shows the
 * in-app permission prompt instead of failing silently.
 */
export async function autoRestoreIfFresh(): Promise<boolean> {
  if (!isFreshDeviceState()) {
    return false;
  }
  if (!nativeBridge.backup.available()) {
    return false;
  }

  const access = await getBackupStorageAccess();
  if (access && !access.granted) {
    // Ask once per install: a user who declined should not get a modal on
    // every cold start. A reinstall wipes this flag, so a real reinstall still
    // offers to restore.
    if (!restorePromptDismissed()) {
      useBackupPromptStore.getState().showPermission();
    }
    return false;
  }

  const backup = await readBackupFromDevice();
  if (!backup) return false;
  console.log('Found existing device backup, automatically restoring...');
  return restoreFromBackup(backup);
}

/** User chose to grant storage access from the restore prompt. */
export async function approveBackupStorageAccess(): Promise<boolean> {
  useBackupPromptStore.getState().hide();
  const granted = await requestBackupStorageAccess();
  if (!granted) {
    useBackupPromptStore.getState().showPicker();
    return false;
  }
  const backup = await readBackupFromDevice();
  if (!backup) {
    useBackupStore.setState({
      restoreNotice: {
        message: 'No Sinc backup was found in Music/Sinc yet.',
        tone: 'default',
      },
    });
    return false;
  }
  return restoreFromBackup(backup);
}

/** User chose to manually pick a backup file from the restore prompt. */
export async function chooseBackupFileFromPrompt(): Promise<boolean> {
  useBackupPromptStore.getState().hide();
  const result = await readBackupFromPicker();
  if (result.cancelled) return false;
  if (!result.payload) {
    useBackupStore.setState({
      restoreNotice: {
        message: result.error ?? 'Could not read that backup file.',
        tone: 'error',
      },
    });
    return false;
  }
  return restoreFromBackup(result.payload);
}

// ---- Auto backup protection ------------------------------------------------

/** Below this many items a sudden drop is ordinary editing, not data loss. */
const GUARD_MIN_ITEMS = 10;
/** Keeping less than this share of the last saved library is suspicious. */
const GUARD_MIN_KEPT_SHARE = 0.2;
/** Share of an unknown backup the app must contain before it may replace it. */
const GUARD_MIN_OVERLAP = 0.5;

type BackupLibrary = Pick<
  SincBackupPayload,
  'favoriteTracks' | 'followedArtists' | 'followedAlbums' | 'playlists' | 'downloads'
>;

/** One key per thing the user would miss: likes, follows, playlists, downloads. */
function libraryKeys(library: BackupLibrary): Set<string> {
  const keys = new Set<string>();
  for (const track of library.favoriteTracks) keys.add(`like:${track.id}`);
  for (const artist of library.followedArtists) keys.add(`artist:${artist.id}`);
  for (const album of library.followedAlbums) keys.add(`album:${album.id}`);
  for (const playlist of library.playlists) {
    keys.add(`playlist:${playlist.id}`);
    for (const track of playlist.tracks) keys.add(`playlist:${playlist.id}:${track.id}`);
  }
  for (const record of library.downloads) keys.add(`download:${record.track.id}`);
  return keys;
}

/** Listening history protects a backup too, for people who never like songs. */
function historyKeys(playStats: SincBackupPayload['playStats']): string[] {
  return Object.keys(playStats).map((trackId) => `played:${trackId}`);
}

function currentLibraryKeys(): Set<string> {
  const library = useLibraryStore.getState();
  // Every download row counts, also failed ones: after a restore without the
  // audio files they still stand for the songs in the backup.
  return libraryKeys({ ...library, downloads: useDownloadsStore.getState().downloads });
}

/** What the backup file holds; 'unreadable' means it exists but is unknown. */
type DeviceBackupContent =
  { status: 'none' } | { status: 'unreadable' } | { status: 'ok'; keys: Set<string> };

/** Kept for this run so a paused auto-backup does not re-read a large file. */
let deviceBackupContent: DeviceBackupContent | null = null;
let pausedNoticeShown = false;

function rememberSavedBackup(payload: SincBackupPayload): void {
  deviceBackupContent = null;
  storage.setObject(STORAGE_KEYS.BACKUP_GUARD, { items: libraryKeys(payload).size });
}

/** Null when storage access is missing: nothing can be read or replaced. */
async function inspectDeviceBackup(): Promise<DeviceBackupContent | null> {
  if (deviceBackupContent) return deviceBackupContent;
  try {
    const { found, payload } = await readBestCopy();
    if (!found) return { status: 'none' };
    deviceBackupContent = payload
      ? {
          status: 'ok',
          keys: new Set([...libraryKeys(payload), ...historyKeys(payload.playStats)]),
        }
      : { status: 'unreadable' };
  } catch (error) {
    if (errorCodeOf(error) === 'STORAGE_PERMISSION_REQUIRED') return null;
    deviceBackupContent = { status: 'unreadable' };
  }
  return deviceBackupContent;
}

type AutoBackupDecision = 'save' | 'skip' | 'keep-fuller' | 'keep-unreadable';

/**
 * Whether an automatic save may replace the backup on the device. After a
 * reinstall the file belongs to the previous install, and saving the still
 * empty app over it would lose the user's whole library.
 */
async function decideAutoBackup(): Promise<AutoBackupDecision> {
  const guard = storage.getObject<{ items?: unknown }>(STORAGE_KEYS.BACKUP_GUARD);
  if (typeof guard?.items === 'number') {
    // This install wrote the file: only a sudden collapse needs a closer look.
    const collapsed =
      guard.items >= GUARD_MIN_ITEMS &&
      currentLibraryKeys().size < guard.items * GUARD_MIN_KEPT_SHARE;
    if (!collapsed) return 'save';
  }

  const device = await inspectDeviceBackup();
  if (!device) return 'skip';
  if (device.status === 'none') return 'save';
  if (device.status === 'unreadable') {
    // App versions before the guard only recorded the path. A direct save from
    // this install is its own file, for example one that grew too big to read.
    const ownPath = guard ? null : useBackupStore.getState().lastBackupPath;
    return ownPath && !ownPath.startsWith('content:') ? 'save' : 'keep-unreadable';
  }
  if (device.keys.size === 0) return 'save';
  const current = currentLibraryKeys();
  for (const key of historyKeys(useLibraryStore.getState().playStats)) current.add(key);
  let shared = 0;
  for (const key of device.keys) if (current.has(key)) shared += 1;
  return shared >= device.keys.size * GUARD_MIN_OVERLAP ? 'save' : 'keep-fuller';
}

/**
 * Automatic save. Unlike [saveBackupToDevice], which the user asks for, it never
 * replaces a backup that holds things the app does not have.
 */
export async function autoSaveBackup(): Promise<BackupSaveOutcome> {
  if (!nativeBridge.backup.available()) return { success: false };
  const decision = await decideAutoBackup();
  // A restore may have started while the file was being read.
  if (decision === 'skip' || useBackupStore.getState().isRestoring) return { success: false };
  if (decision === 'save') return save(false);

  // Say so once, and only while the app is on screen to show it.
  if (!pausedNoticeShown && AppState.currentState === 'active') {
    pausedNoticeShown = true;
    useBackupStore.getState().setRestoreNotice({
      message:
        decision === 'keep-fuller'
          ? 'Auto-backup is paused to protect your older backup. Restore it, or back up manually to replace it.'
          : 'Auto-backup is paused: the existing backup could not be read. Back up manually to replace it.',
      tone: 'default',
    });
  }
  return { success: false };
}

/** Forgets what this run learned about the backup file; used by tests. */
export function resetBackupProtectionState(): void {
  deviceBackupContent = null;
  pausedNoticeShown = false;
  unsavedChanges = true;
}

// ---- Auto backup -----------------------------------------------------------

/** The whole library is written each time, which a slow phone notices. */
const AUTO_SAVE_DELAY_MS = 5 * 60_000;

let autoSaveTimer: NodeJS.Timeout | null = null;
let initializedAutoSave = false;

/**
 * Starts automatic backups a few minutes after user data changes, and when the
 * app goes to the background. Security/lock stores are intentionally not watched.
 */
export function initAutoBackup(): void {
  if (initializedAutoSave) return;
  initializedAutoSave = true;

  const ready = () => {
    const { autoBackupEnabled, isRestoring } = useBackupStore.getState();
    return unsavedChanges && autoBackupEnabled && !isRestoring;
  };

  // Not again for every song: the first change starts the wait, and leaving the
  // app saves at once.
  const onStoreChange = () => {
    if (useBackupStore.getState().isRestoring) return;
    unsavedChanges = true;
    autoSaveTimer ??= setTimeout(() => {
      autoSaveTimer = null;
      if (ready()) void autoSaveBackup();
    }, AUTO_SAVE_DELAY_MS);
  };

  useLibraryStore.subscribe(onStoreChange);
  useDownloadsStore.subscribe(onStoreChange);
  useProfileStore.subscribe(onStoreChange);
  usePreferencesStore.subscribe(onStoreChange);
  useLyricsPreferences.subscribe(onStoreChange);
  useDownloadPreferences.subscribe(onStoreChange);
  useDisplayPreferences.subscribe(onStoreChange);
  useCrossfade.subscribe(onStoreChange);
  useCanvasChoices.subscribe(onStoreChange);
  usePersonalizationStore.subscribe(onStoreChange);
  useLyricsStore.subscribe(onStoreChange);
  useSearchStore.subscribe(onStoreChange);
  useNotificationStore.subscribe(onStoreChange);
  listeningJournal.subscribe(onStoreChange);

  // Save when app transitions to background
  AppState.addEventListener('change', (status: AppStateStatus) => {
    if ((status === 'background' || status === 'inactive') && ready()) void autoSaveBackup();
  });

  continueRestoreRepair();

  // Attempt auto-restore on boot if fresh
  void autoRestoreIfFresh();
}
