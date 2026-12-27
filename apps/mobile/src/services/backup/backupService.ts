import { create } from 'zustand';
import { AppState, type AppStateStatus } from 'react-native';
import { nativeBridge } from '../native';
import type { BackupStoragePermissionStatus, ScannedAudioFile } from '../native/types';
import { useLibraryStore } from '../library/libraryStore';
import {
  normalizePersistedDownloads,
  useDownloadsStore,
  type DownloadRecord,
} from '../library/downloadsStore';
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

async function readAvatarForBackup(): Promise<BackupCustomAvatar | null> {
  if (!nativeBridge.backup.available()) return null;
  try {
    const result = await nativeBridge.backup.readCustomAvatar();
    if (!result?.base64) return null;
    return {
      base64: result.base64,
      mimeType: result.mimeType ?? 'image/jpeg',
    };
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
}

/**
 * Builds the complete v2 payload ready for serialization and saving. Every
 * persisted user datastore is included explicitly; security/lock keys are not.
 */
export function buildBackupPayload(
  customAvatar: BackupCustomAvatar | null = null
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

  // Only back up completed downloads that still have a playable file. A
  // completed row without a localUri is a repair case, not a library item.
  const completedDownloads = (downloadsState.downloads ?? []).filter(
    (d) => d.phase === 'completed' && Boolean(d.localUri)
  );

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
    recentlyPlayedPlaylistIds: library.recentlyPlayedPlaylistIds ?? [],
    playStats: library.playStats ?? {},
    skipStats: library.skipStats ?? {},
    artistPlayStats: library.artistPlayStats ?? {},
    thumbsUp: library.thumbsUp ?? {},
    thumbsDown: library.thumbsDown ?? {},
    hiddenTrackIds: library.hiddenTrackIds ?? [],
    hiddenArtistNames: library.hiddenArtistNames ?? [],
    discoveryPreference: library.discoveryPreference ?? 0.5,
    downloads: completedDownloads,
    lyrics: {
      cache: lyricsState.cache ?? {},
      offsets: lyricsState.offsets ?? {},
      misses: storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {},
    },
    preferences: {
      notifications: {
        updates: preferencesState.notifications?.updates ?? true,
        downloads: preferencesState.notifications?.downloads ?? true,
        imports: preferencesState.notifications?.imports ?? true,
      },
    },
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
    recentSearches: searchState.recentSearches ?? [],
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
 * Saves current profile, library, preferences and history to persistent phone
 * storage (Music/Sinc).
 */
export async function saveBackupToDevice(): Promise<BackupSaveOutcome> {
  if (!nativeBridge.backup.available()) {
    return { success: false };
  }

  useBackupStore.setState({ isSaving: true });
  try {
    const payload = buildBackupPayload(await readAvatarForBackup());
    const jsonString = JSON.stringify(payload, null, 2);
    const result = await nativeBridge.backup.saveBackup(jsonString);

    if (result.success) {
      rememberSavedBackup(payload);
      useBackupStore.getState().setLastBackupInfo({
        time: result.timestamp || Date.now(),
        path: result.path,
        sizeBytes: result.sizeBytes,
      });
      return {
        success: true,
        path: result.path,
        sizeBytes: result.sizeBytes,
      };
    }
    return { success: false };
  } catch (error) {
    console.warn('saveBackupToDevice failed:', error);
    const errorCode = errorCodeOf(error);
    return { success: false, ...(errorCode ? { errorCode } : null) };
  } finally {
    useBackupStore.setState({ isSaving: false });
  }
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
    const payload = buildBackupPayload(await readAvatarForBackup());
    const jsonString = JSON.stringify(payload, null, 2);
    const result = await nativeBridge.backup.saveBackupWithPicker(jsonString);
    if (result.success) {
      useBackupStore.getState().setLastBackupInfo({
        time: result.timestamp || Date.now(),
        path: result.path,
        sizeBytes: result.sizeBytes,
      });
      return {
        success: true,
        path: result.path,
        sizeBytes: result.sizeBytes,
      };
    }
    return { success: false, cancelled: Boolean(result.cancelled) };
  } catch (error) {
    console.warn('saveBackupWithPicker failed:', error);
    const errorCode = errorCodeOf(error);
    return { success: false, ...(errorCode ? { errorCode } : null) };
  } finally {
    useBackupStore.setState({ isSaving: false });
  }
}

/**
 * Reads persistent backup from phone storage and migrates it to v2.
 */
export async function readBackupFromDevice(): Promise<SincBackupPayload | null> {
  if (!nativeBridge.backup.available()) {
    return null;
  }

  try {
    const result = await nativeBridge.backup.readBackup();
    if (!result.exists || !result.data) {
      return null;
    }
    const parsed = JSON.parse(result.data) as unknown;
    return normalizeBackupPayload(parsed);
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
  if (parts.length === 0) return 'Your Sinc profile and settings were restored';
  return `Restored ${parts.join(', ')} and your settings`;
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
    // 1. Scan physical files in Music/Sinc
    let scannedFiles: Pick<ScannedAudioFile, 'fileName' | 'uri'>[] = [];
    let scanCompleted = false;
    if (nativeBridge.backup.available()) {
      try {
        const scanned = await nativeBridge.backup.scanDownloadedFiles();
        scannedFiles = scanned.filter(
          (f): f is ScannedAudioFile =>
            typeof f?.fileName === 'string' && typeof f?.uri === 'string'
        );
        scanCompleted = true;
      } catch (e) {
        console.warn('Could not scan downloaded files during restore:', e);
      }
    }
    const fileMap = new Map<string, { uri: string; fileName: string }>();
    for (const f of scannedFiles) {
      fileMap.set(f.fileName.toLowerCase(), { uri: f.uri, fileName: f.fileName });
    }

    // 2. Reconnect downloads. A backup row is only completed if its audio can
    // actually be found on this device. The old app-private localUri (under
    // files/sinc_downloads) is wiped on uninstall, so it must never be trusted
    // as proof that the file still exists. Downloaded songs survive reinstall
    // through their published copy in Music/Sinc, located by name below.
    const byTrackId = new Map<string, DownloadRecord>();
    const missingFileError = scanCompleted
      ? 'The backed-up audio file was not found on this device. Download it again.'
      : 'Could not verify the backed-up audio file on this device. Allow storage access and download it again.';

    for (const rec of payload.downloads) {
      const pubName = (rec.publishedName ?? '').toLowerCase();
      const located = pubName ? fileMap.get(pubName) : undefined;
      const usable = located !== undefined;

      const restoredRecord: DownloadRecord = located
        ? {
            ...rec,
            phase: 'completed',
            progress: 100,
            localUri: located.uri,
            // Adopt the name that actually exists on this device and drop the
            // old URI: after a reinstall it points at a dead MediaStore row,
            // and removePublished prefers a URI over the name fallback.
            publishedName: located.fileName,
            publishedUri: undefined,
            // The file was located by name, not re-verified. Never carry a
            // previous "verified" claim into a restored library.
            verificationStatus: 'unverified',
            verificationReason: 'restored from backup; not re-verified',
            retryAt: undefined,
          }
        : {
            ...rec,
            phase: 'failed',
            progress: 0,
            localUri: undefined,
            // The public row was not found; keeping its name/URI could delete a
            // different song with the same title later.
            publishedName: undefined,
            publishedUri: undefined,
            verificationStatus: undefined,
            verificationReason: undefined,
            attempts: 0,
            retryAt: undefined,
            error: missingFileError,
          };

      // One row per track: prefer a usable row over a failed duplicate.
      const existing = byTrackId.get(rec.track.id);
      if (!existing || (existing.phase !== 'completed' && usable)) {
        byTrackId.set(rec.track.id, restoredRecord);
      }
    }
    const reconnectedDownloads = normalizePersistedDownloads([...byTrackId.values()]);
    const restoredDownloadIds = new Set(
      reconnectedDownloads
        .filter((d) => d.phase === 'completed' && Boolean(d.localUri))
        .map((d) => d.track.id)
    );

    // Update downloads store without triggering resumeInFlight side effects.
    useDownloadsStore.setState({
      downloads: reconnectedDownloads,
      downloadedIds: restoredDownloadIds,
      pausedIds: new Set<string>(),
    });

    // 3. Restore library data, rebuilding lookup sets and suppressing the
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
        playlists: payload.playlists,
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

    // 4. Restore profile + custom avatar file.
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

    // 5. Restore lyrics cache, sync offsets, and negative-cache misses.
    useLyricsStore.setState({
      cache: payload.lyrics.cache,
      offsets: payload.lyrics.offsets,
    });
    storage.setObject(STORAGE_KEYS.LYRICS, payload.lyrics.cache);
    storage.setObject(STORAGE_KEYS.LYRICS_OFFSETS, payload.lyrics.offsets);
    storage.setObject(STORAGE_KEYS.LYRICS_MISSES, payload.lyrics.misses);

    // 6. Restore notification preferences.
    usePreferencesStore.setState({
      notifications: payload.preferences.notifications,
    });

    // 7. Restore personalization (onboarding state + discovery settings).
    usePersonalizationStore.setState({
      enabled: payload.personalization.enabled,
      discoveryMode: payload.personalization.discoveryMode,
      discoveryPreference: payload.personalization.discoveryPreference,
      events: payload.personalization.events,
      initialFavoriteGenres: payload.personalization.initialFavoriteGenres,
      initialFavoriteArtists: payload.personalization.initialFavoriteArtists,
      onboardingCompleted: payload.personalization.onboardingCompleted,
    });

    // 8. Restore listening journal (also rebuilds its in-memory caches).
    listeningJournal.replaceAll(payload.journal);

    // 9. Restore recent searches, in-app notifications and analytics opt-in.
    useSearchStore.setState({ recentSearches: payload.recentSearches });
    useNotificationStore.setState({ notifications: payload.notifications });
    storage.setObject(STORAGE_KEYS.ANALYTICS, payload.analytics);

    const summary: RestoreSummary = {
      favoriteTracks: payload.favoriteTracks.length,
      playlists: payload.playlists.length,
      downloads: restoredDownloadIds.size,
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
    const result = await nativeBridge.backup.readBackup();
    if (!result.exists) return { status: 'none' };
    const payload = result.data ? normalizeBackupPayload(JSON.parse(result.data) as unknown) : null;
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
  if (decision === 'save') return saveBackupToDevice();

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
}

// ---- Auto backup -----------------------------------------------------------

let autoSaveTimer: NodeJS.Timeout | null = null;
let initializedAutoSave = false;

/**
 * Starts automatic debounced backup on user-data store updates and app
 * backgrounding. Security/lock stores are intentionally not watched.
 */
export function initAutoBackup(): void {
  if (initializedAutoSave) return;
  initializedAutoSave = true;

  const scheduleSave = () => {
    if (!useBackupStore.getState().autoBackupEnabled) return;
    if (useBackupStore.getState().isRestoring) return;
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null;
      if (!useBackupStore.getState().autoBackupEnabled) return;
      if (useBackupStore.getState().isRestoring) return;
      void autoSaveBackup();
    }, 6000);
  };

  const onStoreChange = () => {
    if (useBackupStore.getState().isRestoring) return;
    scheduleSave();
  };

  useLibraryStore.subscribe(onStoreChange);
  useDownloadsStore.subscribe(onStoreChange);
  useProfileStore.subscribe(onStoreChange);
  usePreferencesStore.subscribe(onStoreChange);
  usePersonalizationStore.subscribe(onStoreChange);
  useLyricsStore.subscribe(onStoreChange);
  useSearchStore.subscribe(onStoreChange);
  useNotificationStore.subscribe(onStoreChange);
  listeningJournal.subscribe(onStoreChange);

  // Save when app transitions to background
  AppState.addEventListener('change', (status: AppStateStatus) => {
    if (status === 'background' || status === 'inactive') {
      if (useBackupStore.getState().autoBackupEnabled && !useBackupStore.getState().isRestoring) {
        void autoSaveBackup();
      }
    }
  });

  // Attempt auto-restore on boot if fresh
  void autoRestoreIfFresh();
}
