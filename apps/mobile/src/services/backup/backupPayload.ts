/**
 * Backup payload contract: types, versioning and defensive normalization.
 *
 * Extracted from backupService so the shape of a backup file is readable in
 * one place, independent of the storage/native I/O that saves and restores it.
 */
import { cleanChoices, type CanvasChoice } from '../canvas/canvasChoices';
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalTrack,
  DiscoveryMode,
  ListeningEvent,
  TrackLyrics,
} from '@sinc/shared';
import {
  DEFAULT_PROFILE,
  type DownloadQuality,
  type TextSize,
  type ThemeMode,
  type UserProfileData,
} from '../../features/profile/profileStore';
import { normalizePersistedDownloads, type DownloadRecord } from '../library/downloadsStore';
import { albumsOf, artistsOf, playlistsOf, tracksOf } from '../library/libraryItems';
import type { LocalPlaylist, PlayStat } from '../library/libraryStore';
import { sanitizeLyrics } from '../lyrics/lyricsStore';
import type { NotificationPreference } from '../../features/preferences/preferencesStore';
import type {
  AppNotification,
  NotificationAction,
} from '../../features/notifications/notificationStore';
import type { JournalRecord } from '../history/listeningJournal';
import { STORAGE_KEYS } from '../../utils/storage';
import { normalizeBackupSettings, type BackupSettings } from './backupSettings';

export const BACKUP_VERSION = 2;

/**
 * Storage keys that must NEVER be exported into a device backup. The lock
 * state, PIN hash/salt, attempt counters and biometric secret are deliberately
 * excluded so a restored app starts with the lock disabled until the user
 * re-enables it. Biometric credentials live in the platform keychain and are
 * never read here either. Lyrics source settings are excluded too: older
 * builds kept a Spicy API key there, and a credential must never travel in a
 * backup file.
 */
export const BACKUP_EXCLUDED_STORAGE_KEYS = [
  STORAGE_KEYS.LOCK,
  'sinc.lock.salt',
  'sinc.lock.pin',
  'sinc.lock.attempts',
  'sinc.lock.lockoutUntil',
  'sinc.lock.wait',
  STORAGE_KEYS.LYRICS_SOURCES,
] as const;

export interface BackupCustomAvatar {
  base64: string;
  mimeType?: string;
}

export interface BackupProfile extends UserProfileData {
  id: string;
}

export interface BackupLyrics {
  cache: Record<string, TrackLyrics>;
  offsets: Record<string, number>;
  misses: Record<string, number>;
}

export interface BackupPreferences {
  notifications: Record<NotificationPreference, boolean>;
}

export interface BackupPersonalization {
  enabled: boolean;
  discoveryMode: DiscoveryMode;
  discoveryPreference: number;
  events: ListeningEvent[];
  initialFavoriteGenres: string[];
  initialFavoriteArtists: string[];
  onboardingCompleted: boolean;
}

export interface BackupAnalytics {
  enabled: boolean;
}

export interface SincBackupPayload {
  version: number;
  createdAt: number;
  profile: BackupProfile;
  customAvatar: BackupCustomAvatar | null;
  favoriteTracks: CanonicalTrack[];
  recentlyPlayed: CanonicalTrack[];
  followedArtists: CanonicalArtist[];
  followedAlbums: CanonicalAlbum[];
  playlists: LocalPlaylist[];
  /** Pictures chosen from the phone, base64, by playlist. */
  playlistCovers: Record<string, string>;
  recentlyPlayedPlaylistIds: string[];
  playStats: Record<string, PlayStat>;
  skipStats: Record<string, number>;
  artistPlayStats: Record<string, number>;
  thumbsUp: Record<string, number>;
  thumbsDown: Record<string, number>;
  hiddenTrackIds: string[];
  hiddenArtistNames: string[];
  discoveryPreference: number;
  downloads: DownloadRecord[];
  lyrics: BackupLyrics;
  /** Which Canvas each song shows, where the user decided. */
  canvasChoices: Record<string, CanvasChoice>;
  preferences: BackupPreferences;
  settings: BackupSettings;
  personalization: BackupPersonalization;
  journal: JournalRecord[];
  recentSearches: string[];
  notifications: AppNotification[];
  analytics: BackupAnalytics;
}

export interface RestoreSummary {
  favoriteTracks: number;
  playlists: number;
  downloads: number;
  /** Songs whose file is gone; they are being downloaded again. */
  downloadsPending: number;
  journalEvents: number;
  lyrics: number;
}

export interface BackupRestoreNotice {
  message: string;
  tone: 'success' | 'default' | 'error';
}

export interface BackupState {
  isSaving: boolean;
  isRestoring: boolean;
  lastBackupTime: number | null;
  lastBackupPath: string | null;
  lastBackupSizeBytes: number | null;
  autoBackupEnabled: boolean;
  lastRestoreSummary: RestoreSummary | null;
  restoreNotice: BackupRestoreNotice | null;
  setLastBackupInfo: (info: { time: number; path: string; sizeBytes: number }) => void;
  setAutoBackupEnabled: (enabled: boolean) => void;
  setRestoreNotice: (notice: BackupRestoreNotice | null) => void;
  clearRestoreNotice: () => void;
}

// ---- Normalization / migration --------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function pickOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function pickNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pickClamped(value: unknown, fallback: number): number {
  return Math.min(1, Math.max(0, pickNumber(value, fallback)));
}

function pickStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function pickNumberRecord(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (safeKey(key) && typeof raw === 'number' && Number.isFinite(raw)) result[key] = raw;
  }
  return result;
}

function pickPlayStats(value: unknown): Record<string, PlayStat> {
  if (!isRecord(value)) return {};
  const result: Record<string, PlayStat> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!safeKey(key) || !isRecord(raw)) continue;
    result[key] = {
      count: pickNumber(raw.count, 0),
      completedCount: pickNumber(raw.completedCount, 0),
      lastPlayedAt: pickNumber(raw.lastPlayedAt, 0),
    };
  }
  return result;
}

export function pickProfileFields(profile: UserProfileData): UserProfileData {
  const avatarUri = profile.customAvatarUri?.trim();
  return {
    username: profile.username,
    displayName: profile.displayName,
    bio: profile.bio,
    avatarId: profile.avatarId,
    // Only portable URLs belong in the profile payload; a restored custom
    // photo is written as a new app-private file from `customAvatar.base64`.
    customAvatarUri: avatarUri && /^https?:\/\//i.test(avatarUri) ? avatarUri : undefined,
    badge: profile.badge,
    streakDays: profile.streakDays,
    lastActiveDate: profile.lastActiveDate,
    theme: profile.theme,
    accentColor: profile.accentColor,
    dynamicColor: profile.dynamicColor,
    reduceMotion: profile.reduceMotion,
    textSize: profile.textSize,
    downloadQuality: profile.downloadQuality,
    downloadOnWifiOnly: profile.downloadOnWifiOnly,
    autoDownload: profile.autoDownload,
    downloadFolder: profile.downloadFolder,
    autoplaySimilar: profile.autoplaySimilar,
  };
}

function normalizeProfile(raw: unknown): BackupProfile {
  const defaults = { ...DEFAULT_PROFILE, lastActiveDate: new Date().toISOString() };
  const source = isRecord(raw) ? raw : {};
  const theme: ThemeMode =
    source.theme === 'dark' || source.theme === 'light' || source.theme === 'system'
      ? source.theme
      : defaults.theme;
  const textSize: TextSize =
    source.textSize === 'small' || source.textSize === 'normal' || source.textSize === 'large'
      ? source.textSize
      : defaults.textSize;
  const downloadQuality: DownloadQuality =
    source.downloadQuality === 'standard' ||
    source.downloadQuality === 'high' ||
    source.downloadQuality === 'lossless'
      ? source.downloadQuality
      : defaults.downloadQuality;

  // v1 backups stored an `avatarUrl`; migrate safe http(s) URLs to the v2
  // custom avatar field. App-private file URIs are intentionally discarded
  // because they point into the previous install's sandbox.
  const legacyAvatarCandidate = pickOptionalString(source.avatarUrl);
  const legacyAvatarUrl =
    legacyAvatarCandidate && /^https?:\/\//i.test(legacyAvatarCandidate)
      ? legacyAvatarCandidate
      : undefined;
  const customAvatarCandidate = pickOptionalString(source.customAvatarUri);
  const safeCustomAvatarUri =
    customAvatarCandidate && /^https?:\/\//i.test(customAvatarCandidate)
      ? customAvatarCandidate
      : undefined;

  return {
    id: pickString(source.id, 'local'),
    username: pickString(source.username, defaults.username),
    displayName: pickString(source.displayName, defaults.displayName),
    bio: pickString(source.bio, defaults.bio),
    avatarId: pickString(source.avatarId, defaults.avatarId),
    customAvatarUri: safeCustomAvatarUri ?? legacyAvatarUrl,
    badge: pickString(source.badge, defaults.badge),
    streakDays: pickNumber(source.streakDays, defaults.streakDays),
    lastActiveDate: pickString(source.lastActiveDate, defaults.lastActiveDate),
    theme,
    accentColor: pickString(source.accentColor, defaults.accentColor),
    dynamicColor: pickBoolean(source.dynamicColor, defaults.dynamicColor),
    reduceMotion: pickBoolean(source.reduceMotion, defaults.reduceMotion),
    textSize,
    downloadQuality,
    downloadOnWifiOnly: pickBoolean(source.downloadOnWifiOnly, defaults.downloadOnWifiOnly),
    autoDownload: pickBoolean(source.autoDownload, defaults.autoDownload),
    downloadFolder: pickString(source.downloadFolder, defaults.downloadFolder),
    autoplaySimilar: pickBoolean(source.autoplaySimilar, defaults.autoplaySimilar),
  };
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeKey(key: string): boolean {
  return !UNSAFE_OBJECT_KEYS.has(key);
}

export function normalizeCustomAvatar(raw: unknown): BackupCustomAvatar | null {
  if (!isRecord(raw)) return null;
  const base64 = pickString(raw.base64).trim();
  if (!base64) return null;
  return {
    base64,
    mimeType: pickString(raw.mimeType, 'image/jpeg') || 'image/jpeg',
  };
}

function normalizeCovers(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      (entry): entry is [string, string] => safeKey(entry[0]) && typeof entry[1] === 'string'
    )
  );
}

function normalizeLyrics(raw: unknown): BackupLyrics {
  const source = isRecord(raw) ? raw : {};
  const cache: Record<string, TrackLyrics> = {};
  if (isRecord(source.cache)) {
    for (const [key, value] of Object.entries(source.cache)) {
      const lyrics = safeKey(key) ? sanitizeLyrics(value, key) : null;
      if (lyrics) cache[key] = lyrics;
    }
  }
  return {
    cache,
    offsets: pickNumberRecord(source.offsets),
    misses: pickNumberRecord(source.misses),
  };
}

function normalizePreferences(raw: unknown): BackupPreferences {
  const source = isRecord(raw) && isRecord(raw.notifications) ? raw.notifications : {};
  return {
    notifications: {
      updates: pickBoolean(source.updates, true),
      downloads: pickBoolean(source.downloads, true),
      imports: pickBoolean(source.imports, true),
    },
  };
}

function normalizePersonalization(raw: unknown): BackupPersonalization {
  const source = isRecord(raw) ? raw : {};
  const discoveryMode: DiscoveryMode =
    source.discoveryMode === 'familiar' ||
    source.discoveryMode === 'balanced' ||
    source.discoveryMode === 'exploration'
      ? source.discoveryMode
      : 'balanced';
  const events = (Array.isArray(source.events) ? (source.events as unknown[]) : []).filter(
    (event): event is ListeningEvent =>
      isRecord(event) &&
      typeof event.id === 'string' &&
      typeof event.trackId === 'string' &&
      typeof event.eventType === 'string'
  );
  return {
    enabled: pickBoolean(source.enabled, true),
    discoveryMode,
    discoveryPreference: pickClamped(source.discoveryPreference, 0.5),
    events,
    initialFavoriteGenres: pickStringArray(source.initialFavoriteGenres),
    initialFavoriteArtists: pickStringArray(source.initialFavoriteArtists),
    onboardingCompleted: pickBoolean(source.onboardingCompleted, false),
  };
}

function normalizeJournal(raw: unknown): JournalRecord[] {
  if (!Array.isArray(raw)) return [];
  const records: JournalRecord[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isRecord(item.event)) continue;
    const event = item.event;
    if (
      typeof event.id !== 'string' ||
      typeof event.trackId !== 'string' ||
      typeof event.eventType !== 'string'
    ) {
      continue;
    }
    // Rebuild only the allowlisted journal fields so stray payload keys can
    // never be written back into device storage.
    records.push({
      event: {
        id: event.id,
        trackId: event.trackId,
        eventType: event.eventType as ListeningEvent['eventType'],
        artistName: pickString(event.artistName, 'Unknown Artist'),
        timestamp: pickNumber(event.timestamp, Date.now()),
        playbackDurationMs: pickNumber(event.playbackDurationMs, 0),
        trackDurationMs: pickNumber(event.trackDurationMs, 0),
        completionRatio: pickClamped(event.completionRatio, 0),
        ...(pickOptionalString(event.userId) ? { userId: pickString(event.userId) } : null),
        ...(pickOptionalString(event.sessionId)
          ? { sessionId: pickString(event.sessionId) }
          : null),
        ...(pickOptionalString(event.trackTitle)
          ? { trackTitle: pickString(event.trackTitle) }
          : null),
        ...(pickOptionalString(event.artistId) ? { artistId: pickString(event.artistId) } : null),
        ...(pickOptionalString(event.albumId) ? { albumId: pickString(event.albumId) } : null),
        ...(pickOptionalString(event.albumTitle)
          ? { albumTitle: pickString(event.albumTitle) }
          : null),
        ...(Array.isArray(event.genres) ? { genres: pickStringArray(event.genres) } : null),
        ...(typeof event.positionMs === 'number' && Number.isFinite(event.positionMs)
          ? { positionMs: event.positionMs }
          : null),
        ...(typeof event.meaningfulPlayQualified === 'boolean'
          ? { meaningfulPlayQualified: event.meaningfulPlayQualified }
          : null),
        ...(pickOptionalString(event.playbackSource)
          ? { playbackSource: pickString(event.playbackSource) }
          : null),
        ...(pickOptionalString(event.idempotencyId)
          ? { idempotencyId: pickString(event.idempotencyId) }
          : null),
      },
      synced: Boolean(item.synced),
      loggedAt: pickNumber(item.loggedAt, Date.now()),
    });
  }
  return records;
}

function normalizeNotificationAction(raw: unknown): NotificationAction | undefined {
  if (!isRecord(raw)) return undefined;
  switch (raw.type) {
    case 'updates':
    case 'downloads':
    case 'player':
    case 'library':
      return { type: raw.type };
    case 'playlist':
      return typeof raw.playlistId === 'string'
        ? { type: 'playlist', playlistId: raw.playlistId }
        : undefined;
    default:
      return undefined;
  }
}

function normalizeNotifications(raw: unknown): AppNotification[] {
  if (!Array.isArray(raw)) return [];
  const notifications: AppNotification[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.body !== 'string' ||
      typeof item.kind !== 'string' ||
      typeof item.createdAt !== 'number'
    ) {
      continue;
    }
    const kind = item.kind;
    if (kind !== 'update' && kind !== 'download' && kind !== 'import' && kind !== 'system') {
      continue;
    }
    const action = normalizeNotificationAction(item.action);
    notifications.push({
      id: item.id,
      kind,
      title: item.title,
      body: item.body,
      createdAt: item.createdAt,
      read: Boolean(item.read),
      ...(action ? { action } : null),
    });
  }
  return notifications;
}

function normalizeAnalytics(raw: unknown): BackupAnalytics {
  const source = isRecord(raw) ? raw : {};
  return { enabled: pickBoolean(source.enabled, false) };
}

/**
 * Validates an untrusted backup object and migrates v1 payloads to the current
 * shape. Only allowlisted fields are copied into the result, so stray fields
 * (including anything lock-related) can never reach restore.
 */
export function normalizeBackupPayload(raw: unknown): SincBackupPayload | null {
  if (!isRecord(raw)) return null;
  const version = typeof raw.version === 'number' ? raw.version : 1;
  if (version !== 1 && version !== BACKUP_VERSION) return null;

  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : Date.now();

  return {
    version: BACKUP_VERSION,
    createdAt,
    profile: normalizeProfile(raw.profile),
    customAvatar: normalizeCustomAvatar(raw.customAvatar),
    favoriteTracks: tracksOf(raw.favoriteTracks),
    recentlyPlayed: tracksOf(raw.recentlyPlayed),
    followedArtists: artistsOf(raw.followedArtists),
    followedAlbums: albumsOf(raw.followedAlbums),
    playlists: playlistsOf(raw.playlists),
    playlistCovers: normalizeCovers(raw.playlistCovers),
    recentlyPlayedPlaylistIds: pickStringArray(raw.recentlyPlayedPlaylistIds),
    playStats: pickPlayStats(raw.playStats),
    skipStats: pickNumberRecord(raw.skipStats),
    artistPlayStats: pickNumberRecord(raw.artistPlayStats),
    thumbsUp: pickNumberRecord(raw.thumbsUp),
    thumbsDown: pickNumberRecord(raw.thumbsDown),
    hiddenTrackIds: pickStringArray(raw.hiddenTrackIds),
    hiddenArtistNames: pickStringArray(raw.hiddenArtistNames),
    discoveryPreference: pickClamped(raw.discoveryPreference, 0.5),
    downloads: normalizePersistedDownloads(raw.downloads),
    lyrics: normalizeLyrics(raw.lyrics),
    canvasChoices: cleanChoices(raw.canvasChoices),
    preferences: normalizePreferences(raw.preferences),
    settings: normalizeBackupSettings(raw.settings),
    personalization: normalizePersonalization(raw.personalization),
    journal: normalizeJournal(raw.journal),
    recentSearches: pickStringArray(raw.recentSearches),
    notifications: normalizeNotifications(raw.notifications),
    analytics: normalizeAnalytics(raw.analytics),
  };
}
