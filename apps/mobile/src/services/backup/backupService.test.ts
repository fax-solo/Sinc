import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalTrack,
  ListeningEvent,
  TrackLyrics,
} from '@sinc/shared';
import {
  autoSaveBackup,
  resetBackupProtectionState,
  BACKUP_EXCLUDED_STORAGE_KEYS,
  BACKUP_VERSION,
  autoRestoreIfFresh,
  approveBackupStorageAccess,
  buildBackupPayload,
  chooseBackupFileFromPrompt,
  dismissRestorePrompt,
  normalizeBackupPayload,
  readBackupFromDevice,
  readBackupFromPicker,
  restoreFromBackup,
  saveBackupToDevice,
  saveBackupWithPicker,
  setBackupIncludesHistory,
  useBackupPromptStore,
  useBackupStore,
  type SincBackupPayload,
} from './backupService';
import { useLibraryStore, type LocalPlaylist } from '../library/libraryStore';
import { useDownloadsStore, type DownloadRecord } from '../library/downloadsStore';
import { useLyricsStore } from '../lyrics/lyricsStore';
import { usePreferencesStore } from '../../features/preferences/preferencesStore';
import { useSearchStore } from '../../features/search/searchStore';
import {
  useNotificationStore,
  type AppNotification,
} from '../../features/notifications/notificationStore';
import { getLocalUser, useAuthStore } from '../../features/auth/authStore';
import { DEFAULT_PROFILE, useProfileStore } from '../../features/profile/profileStore';
import {
  usePersonalizationStore,
  withPersonalizationSyncSuppressed,
} from '../local/personalizationStore';
import { listeningJournal, type JournalRecord } from '../history/listeningJournal';
import { useLockStore } from '../../features/lock/lockStore';
import { nativeBridge } from '../native';
import { storage, STORAGE_KEYS } from '../../utils/storage';

vi.mock('react-native-keychain', () => ({
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whitelist' },
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET: 'biometryCurrentSet' },
  getSupportedBiometryType: vi.fn(async () => null),
  setGenericPassword: vi.fn(async () => ({ service: 'x', storage: 'keychain' })),
  getGenericPassword: vi.fn(async () => false),
  hasGenericPassword: vi.fn(async () => false),
  resetGenericPassword: vi.fn(async () => true),
}));

const mockArtist: CanonicalArtist = {
  id: 'artist-1',
  name: 'Solo Artist',
  providerIds: {},
  genres: ['Pop'],
};

const mockAlbum: CanonicalAlbum = {
  id: 'album-1',
  title: 'Test Album',
  artist: mockArtist,
  trackCount: 10,
  providerIds: {},
  type: 'album',
};

const mockTrack: CanonicalTrack = {
  id: 'track-1',
  title: 'Test Song',
  artists: [mockArtist],
  album: mockAlbum,
  durationMs: 180000,
  artworkUrl: 'https://example.com/art.jpg',
  previewUrl: 'https://example.com/preview.mp3',
  providerIds: {},
  explicit: false,
};

const mockTrack2: CanonicalTrack = {
  ...mockTrack,
  id: 'track-2',
  title: 'Second Song',
};

const mockPlaylist: LocalPlaylist = {
  id: 'pl-1',
  name: 'My Vibe',
  description: 'Favourite tracks',
  coverArtworkUrl: 'https://example.com/cover.jpg',
  tracks: [mockTrack],
  createdAt: 1000,
  updatedAt: 2000,
};

const mockLyrics: TrackLyrics = {
  trackId: mockTrack.id,
  provider: 'lrclib',
  synced: true,
  plain: 'Test lyrics',
  lines: [{ timeMs: 0, text: 'Test lyrics' }],
};

const mockPersonalizationEvent: ListeningEvent = {
  id: 'personal-1',
  trackId: mockTrack.id,
  trackTitle: mockTrack.title,
  artistId: mockArtist.id,
  artistName: mockArtist.name,
  eventType: 'track_liked',
  timestamp: 5000,
  playbackDurationMs: 0,
  trackDurationMs: mockTrack.durationMs,
  completionRatio: 0,
};

const mockJournalEvent: ListeningEvent = {
  id: 'ev-1',
  sessionId: 'session-1',
  trackId: mockTrack.id,
  trackTitle: mockTrack.title,
  artistId: mockArtist.id,
  artistName: mockArtist.name,
  eventType: 'track_completed',
  timestamp: 6000,
  positionMs: 180000,
  playbackDurationMs: 180000,
  trackDurationMs: 180000,
  completionRatio: 1,
  idempotencyId: 'idem-1',
};

const mockNotification: AppNotification = {
  id: 'notif-1',
  kind: 'download',
  title: 'Download complete',
  body: 'Test Song is ready offline.',
  createdAt: 7000,
  read: false,
  action: { type: 'downloads' },
};

const completedDownload: DownloadRecord = {
  jobId: 'job-1',
  track: mockTrack,
  localUri: 'file:///data/user/0/com.sinc.app/files/sinc_downloads/Solo Artist - Test Song.mp3',
  sizeBytes: 5_000_000,
  phase: 'completed',
  progress: 100,
  createdAt: 1000,
  completedAt: 2000,
  verificationStatus: 'verified',
  verificationReason: 'matched preview',
  publishedName: 'Solo Artist - Test Song.mp3',
  publishedUri: 'content://media/external/audio/media/123',
  requestType: 'individual',
  allowEngine: true,
};

const seededLockSecrets: Record<string, string> = {
  [STORAGE_KEYS.LOCK]: JSON.stringify({ state: { enabled: true }, version: 0 }),
  'sinc.lock.salt': 'salt-secret',
  'sinc.lock.pin': 'pin-hash-secret',
  'sinc.lock.attempts': '2',
  'sinc.lock.lockoutUntil': '999999',
  'sinc.lock.wait': '{"from":1,"ms":999999}',
};

function writeLockSecrets(): void {
  for (const [key, value] of Object.entries(seededLockSecrets)) {
    storage.setString(key, value);
  }
}

/**
 * Resets every in-memory store and persisted key to a clean install. Does not
 * restore native spies; tests own those explicitly.
 */
function resetLocalState(): void {
  resetBackupProtectionState();
  withPersonalizationSyncSuppressed(() => {
    useLibraryStore.setState({
      favoriteTracks: [],
      favoriteIds: new Set<string>(),
      recentlyPlayed: [],
      followedArtists: [],
      followedArtistIds: new Set<string>(),
      followedAlbums: [],
      followedAlbumIds: new Set<string>(),
      playlists: [],
      recentlyPlayedPlaylistIds: [],
      playStats: {},
      skipStats: {},
      artistPlayStats: {},
      thumbsUp: {},
      thumbsDown: {},
      hiddenTrackIds: [],
      hiddenArtistNames: [],
      discoveryPreference: 0.5,
    });
  });
  useDownloadsStore.setState({
    downloads: [],
    downloadedIds: new Set<string>(),
    pausedIds: new Set<string>(),
  });
  useProfileStore.getState().resetProfile();
  usePersonalizationStore.setState({
    enabled: true,
    discoveryMode: 'balanced',
    discoveryPreference: 0.5,
    events: [],
    initialFavoriteGenres: [],
    initialFavoriteArtists: [],
    onboardingCompleted: false,
  });
  useLyricsStore.setState({ cache: {}, offsets: {}, loading: {} });
  usePreferencesStore.setState({
    notifications: { updates: true, downloads: true, imports: true },
  });
  useSearchStore.setState({ query: '', type: 'all', recentSearches: [] });
  useNotificationStore.setState({ notifications: [] });
  useAuthStore.setState({
    user: getLocalUser(),
    accessToken: null,
    refreshToken: null,
    status: 'signedIn',
  });
  listeningJournal.clearAll();
  useBackupStore.setState({
    isSaving: false,
    isRestoring: false,
    lastBackupTime: null,
    lastBackupPath: null,
    lastBackupSizeBytes: null,
    autoBackupEnabled: true,
    lastRestoreSummary: null,
    restoreNotice: null,
  });
  useBackupPromptStore.setState({ visible: false, mode: null });
  useLockStore.setState({ enabled: false, unlocked: false });
  storage.clear();
}

function seedRichState(): void {
  useProfileStore.getState().updateProfile({
    username: 'Solo',
    bio: 'Music Lover 🎵',
    avatarId: 'avatar-2',
    badge: 'Audiophile',
    streakDays: 12,
    lastActiveDate: '2025-01-02T03:04:05.000Z',
    theme: 'light',
    accentColor: '#3B82F6',
    dynamicColor: false,
    reduceMotion: true,
    textSize: 'large',
    downloadQuality: 'lossless',
    downloadOnWifiOnly: false,
    autoDownload: true,
    downloadFolder: 'Music/Sinc',
  });
  withPersonalizationSyncSuppressed(() => {
    useLibraryStore.setState({
      favoriteTracks: [mockTrack],
      favoriteIds: new Set([mockTrack.id]),
      recentlyPlayed: [mockTrack2, mockTrack],
      followedArtists: [mockArtist],
      followedArtistIds: new Set([mockArtist.id]),
      followedAlbums: [mockAlbum],
      followedAlbumIds: new Set([mockAlbum.id]),
      playlists: [mockPlaylist],
      recentlyPlayedPlaylistIds: [mockPlaylist.id],
      playStats: {
        [mockTrack.id]: { count: 42, completedCount: 40, lastPlayedAt: 9000 },
      },
      skipStats: { [mockTrack.id]: 2 },
      artistPlayStats: { [mockArtist.name]: 42 },
      thumbsUp: { [mockTrack.id]: 3 },
      thumbsDown: { [mockArtist.id]: 1 },
      hiddenTrackIds: ['hidden-track'],
      hiddenArtistNames: ['Hidden Artist'],
      discoveryPreference: 0.8,
    });
  });
  const failedDownload: DownloadRecord = {
    jobId: 'job-failed',
    track: mockTrack2,
    phase: 'failed',
    progress: 0,
    createdAt: 1500,
    error: 'Download failed',
  };
  useDownloadsStore.setState({
    downloads: [completedDownload, failedDownload],
    downloadedIds: new Set([mockTrack.id]),
    pausedIds: new Set<string>(),
  });
  useLyricsStore.setState({
    cache: { [mockTrack.id]: mockLyrics },
    offsets: { [mockTrack.id]: 250 },
  });
  storage.setObject(STORAGE_KEYS.LYRICS_MISSES, { 'track-miss': 9999 });
  usePreferencesStore.setState({
    notifications: { updates: false, downloads: true, imports: false },
  });
  // Seed the journal before personalization is turned off: disabling it stops
  // new history collection, but already-recorded history must still be backed up.
  listeningJournal.append(mockJournalEvent);
  usePersonalizationStore.setState({
    enabled: false,
    discoveryMode: 'exploration',
    discoveryPreference: 0.9,
    events: [mockPersonalizationEvent],
    initialFavoriteGenres: ['Pop'],
    initialFavoriteArtists: ['Solo Artist'],
    onboardingCompleted: true,
  });
  useSearchStore.setState({ recentSearches: ['solo', 'test'] });
  useNotificationStore.setState({ notifications: [mockNotification] });
  storage.setObject(STORAGE_KEYS.ANALYTICS, { enabled: true });
}

function rawV2Payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    createdAt: 1000,
    profile: { id: 'local', username: 'Solo', bio: 'Music Lover 🎵' },
    favoriteTracks: [mockTrack],
    ...overrides,
  };
}

function rawV1Payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    createdAt: 1234,
    profile: {
      id: 'local',
      username: 'OldUser',
      bio: 'Old bio',
      avatarUrl: 'https://example.com/old-avatar.jpg',
      streakDays: 3,
    },
    favoriteTracks: [mockTrack],
    playlists: [mockPlaylist],
    playStats: { [mockTrack.id]: { count: 7, completedCount: 6, lastPlayedAt: 5000 } },
    artistPlayStats: { [mockArtist.name]: 7 },
    skipStats: { [mockTrack.id]: 1 },
    recentlyPlayed: [mockTrack],
    followedArtists: [mockArtist],
    followedAlbums: [mockAlbum],
    downloads: [
      {
        jobId: 'legacy-job',
        track: mockTrack,
        localUri: 'file:///data/user/0/com.sinc.app/files/sinc_downloads/Test Song.mp3',
        publishedName: 'Solo Artist - Test Song.mp3',
        phase: 'completed',
        progress: 100,
        createdAt: 1000,
      },
    ],
    ...overrides,
  };
}

function mockAvailable(): void {
  vi.spyOn(nativeBridge.backup, 'available').mockReturnValue(true);
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetLocalState();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('buildBackupPayload', () => {
  it('builds a complete v2 payload from every user-data store', () => {
    seedRichState();

    const payload = buildBackupPayload({ base64: 'QUJD', mimeType: 'image/png' });

    expect(payload.version).toBe(BACKUP_VERSION);
    expect(payload.version).toBe(2);
    expect(payload.createdAt).toEqual(expect.any(Number));
    expect(payload.profile).toMatchObject({
      id: 'local',
      username: 'Solo',
      bio: 'Music Lover 🎵',
      avatarId: 'avatar-2',
      badge: 'Audiophile',
      streakDays: 12,
      lastActiveDate: '2025-01-02T03:04:05.000Z',
      theme: 'light',
      accentColor: '#3B82F6',
      dynamicColor: false,
      reduceMotion: true,
      textSize: 'large',
      downloadQuality: 'lossless',
      downloadOnWifiOnly: false,
      autoDownload: true,
      downloadFolder: 'Music/Sinc',
    });
    expect(payload.customAvatar).toEqual({ base64: 'QUJD', mimeType: 'image/png' });
    expect(payload.favoriteTracks).toEqual([mockTrack]);
    expect(payload.recentlyPlayed).toEqual([mockTrack2, mockTrack]);
    expect(payload.followedArtists).toEqual([mockArtist]);
    expect(payload.followedAlbums).toEqual([mockAlbum]);
    expect(payload.playlists).toEqual([mockPlaylist]);
    expect(payload.recentlyPlayedPlaylistIds).toEqual([mockPlaylist.id]);
    expect(payload.playStats[mockTrack.id]).toEqual({
      count: 42,
      completedCount: 40,
      lastPlayedAt: 9000,
    });
    expect(payload.skipStats).toEqual({ [mockTrack.id]: 2 });
    expect(payload.artistPlayStats).toEqual({ [mockArtist.name]: 42 });
    expect(payload.thumbsUp).toEqual({ [mockTrack.id]: 3 });
    expect(payload.thumbsDown).toEqual({ [mockArtist.id]: 1 });
    expect(payload.hiddenTrackIds).toEqual(['hidden-track']);
    expect(payload.hiddenArtistNames).toEqual(['Hidden Artist']);
    expect(payload.discoveryPreference).toBe(0.8);
    // Songs without a file too: they must not disappear with the next backup.
    expect(payload.downloads.map((record) => record.jobId)).toEqual(['job-1', 'job-failed']);
    expect(payload.lyrics).toEqual({
      cache: { [mockTrack.id]: mockLyrics },
      offsets: { [mockTrack.id]: 250 },
      misses: { 'track-miss': 9999 },
    });
    expect(payload.preferences.notifications).toEqual({
      updates: false,
      downloads: true,
      imports: false,
    });
    expect(payload.personalization).toEqual({
      enabled: false,
      discoveryMode: 'exploration',
      discoveryPreference: 0.9,
      events: [mockPersonalizationEvent],
      initialFavoriteGenres: ['Pop'],
      initialFavoriteArtists: ['Solo Artist'],
      onboardingCompleted: true,
    });
    expect(payload.journal).toHaveLength(1);
    expect(payload.journal[0]?.event.id).toBe(mockJournalEvent.id);
    expect(payload.recentSearches).toEqual(['solo', 'test']);
    expect(payload.notifications).toEqual([mockNotification]);
    expect(payload.analytics).toEqual({ enabled: true });
  });

  it('can leave listening history out of the backup', () => {
    seedRichState();
    setBackupIncludesHistory(false);

    const payload = buildBackupPayload();

    expect(payload.journal).toEqual([]);
    expect(payload.personalization.events).toEqual([]);
    expect(payload.recentSearches).toEqual([]);
    // Everything else is still backed up.
    expect(payload.favoriteTracks).toEqual([mockTrack]);
    expect(payload.playStats[mockTrack.id]?.count).toBe(42);
  });

  it('never exports lock credentials or private avatar file paths', () => {
    seedRichState();
    useProfileStore
      .getState()
      .setCustomAvatarUri('file:///data/user/0/com.sinc.app/files/sinc_profile/avatar-1.jpg');
    writeLockSecrets();

    const serialized = JSON.stringify(buildBackupPayload());
    const parsed = JSON.parse(serialized) as Record<string, unknown>;

    expect(BACKUP_EXCLUDED_STORAGE_KEYS).toEqual(
      expect.arrayContaining([
        STORAGE_KEYS.LOCK,
        'sinc.lock.salt',
        'sinc.lock.pin',
        'sinc.lock.attempts',
        'sinc.lock.lockoutUntil',
        'sinc.lock.wait',
      ])
    );
    expect(parsed).not.toHaveProperty('lock');
    expect(serialized).not.toContain('salt-secret');
    expect(serialized).not.toContain('pin-hash-secret');
    expect(serialized).not.toContain('sinc.lock');
    expect((parsed.profile as Record<string, unknown>).customAvatarUri).toBeUndefined();
    // Building or saving a backup never modifies the live lock state.
    expect(storage.getString('sinc.lock.salt')).toBe('salt-secret');
    expect(storage.getString('sinc.lock.pin')).toBe('pin-hash-secret');
  });

  it('never exports a legacy Spicy credential from lyrics source storage', () => {
    storage.setString(
      STORAGE_KEYS.LYRICS_SOURCES,
      JSON.stringify({ state: { amllEnabled: true, spicyLyricsKey: 'sl_sk_backup_leak' } })
    );
    const serialized = JSON.stringify(buildBackupPayload());
    expect(serialized).not.toContain('sl_sk_');
    expect(BACKUP_EXCLUDED_STORAGE_KEYS).toContain(STORAGE_KEYS.LYRICS_SOURCES);
  });

  it('defaults missing lock-related fields on normalize and strips injected lock data', () => {
    const normalized = normalizeBackupPayload({
      ...rawV2Payload(),
      lock: { enabled: false, pin: 'secret' },
      pinHash: 'secret-hash',
      profile: {
        username: 'Solo',
        customAvatarUri: 'file:///data/user/0/old-install/avatar.jpg',
        avatarUrl: 'javascript:alert(1)',
      },
    });

    expect(normalized).not.toBeNull();
    expect(normalized).not.toHaveProperty('lock');
    expect(normalized).not.toHaveProperty('pinHash');
    expect(JSON.stringify(normalized)).not.toContain('secret');
    expect(normalized?.profile.customAvatarUri).toBeUndefined();
    expect(normalized?.version).toBe(2);
    expect(normalized?.lyrics).toEqual({ cache: {}, offsets: {}, misses: {} });
    expect(normalized?.preferences.notifications).toEqual({
      updates: true,
      downloads: true,
      imports: true,
    });
    expect(normalized?.personalization.onboardingCompleted).toBe(false);
  });
});

describe('save and read backups', () => {
  it('saves a v2 backup with the custom avatar bytes to device storage', async () => {
    seedRichState();
    writeLockSecrets();
    mockAvailable();
    nativeBridge.backup.readAvatarThumbnail = async () => 'QUJD';
    let savedJson = '';
    vi.spyOn(nativeBridge.backup, 'saveBackup').mockImplementation(async (json) => {
      savedJson = json;
      return {
        success: true,
        path: '/storage/emulated/0/Music/Sinc/.sinc_backup.json',
        timestamp: 12345678,
        sizeBytes: json.length,
      };
    });

    const res = await saveBackupToDevice();

    expect(res).toEqual({
      success: true,
      path: '/storage/emulated/0/Music/Sinc/.sinc_backup.json',
      sizeBytes: savedJson.length,
    });
    expect(useBackupStore.getState().lastBackupTime).toBe(12345678);
    expect(useBackupStore.getState().lastBackupPath).toBe(
      '/storage/emulated/0/Music/Sinc/.sinc_backup.json'
    );
    expect(useBackupStore.getState().isSaving).toBe(false);
    const parsed = JSON.parse(savedJson) as SincBackupPayload;
    expect(parsed.version).toBe(2);
    expect(parsed.customAvatar?.base64).toBe('QUJD');
    expect(parsed.favoriteTracks).toEqual([mockTrack]);
    expect(parsed.downloads[0]).toEqual(completedDownload);
    expect(savedJson).not.toContain('salt-secret');
    expect(savedJson).not.toContain('pin-hash-secret');
  });

  it('surfaces storage permission errors instead of reporting success', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'saveBackup').mockRejectedValue(
      Object.assign(new Error('Storage access needed'), {
        code: 'STORAGE_PERMISSION_REQUIRED',
      })
    );

    const res = await saveBackupToDevice();

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('STORAGE_PERMISSION_REQUIRED');
    expect(useBackupStore.getState().isSaving).toBe(false);
    expect(useBackupStore.getState().lastBackupTime).toBeNull();
  });

  it('saves through the SAF picker fallback and reports cancellation', async () => {
    seedRichState();
    mockAvailable();
    let pickedJson = '';
    vi.spyOn(nativeBridge.backup, 'saveBackupWithPicker').mockImplementation(async (json) => {
      pickedJson = json;
      return {
        success: true,
        path: 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fsinc_backup.json',
        timestamp: 87654321,
        sizeBytes: json.length,
      };
    });

    const res = await saveBackupWithPicker();

    expect(res.success).toBe(true);
    expect(useBackupStore.getState().lastBackupTime).toBe(87654321);
    expect(useBackupStore.getState().lastBackupPath).toContain('content://');
    expect(JSON.parse(pickedJson).version).toBe(2);

    vi.spyOn(nativeBridge.backup, 'saveBackupWithPicker').mockResolvedValue({
      success: false,
      cancelled: true,
      path: '',
      timestamp: 0,
      sizeBytes: 0,
    });
    const cancelled = await saveBackupWithPicker();
    expect(cancelled.success).toBe(false);
    expect(cancelled.cancelled).toBe(true);
  });

  it('reads a v2 backup from device storage', async () => {
    seedRichState();
    const payload = buildBackupPayload({ base64: 'QUJD', mimeType: 'image/png' });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({
      exists: true,
      data: JSON.stringify(payload),
      path: '/storage/emulated/0/Music/Sinc/.sinc_backup.json',
      timestamp: 12345678,
      sizeBytes: 1024,
    });

    const result = await readBackupFromDevice();

    expect(result).not.toBeNull();
    expect(result?.version).toBe(2);
    expect(result?.profile.username).toBe('Solo');
    expect(result?.customAvatar?.base64).toBe('QUJD');
    expect(result?.journal).toHaveLength(1);
    expect(result?.analytics.enabled).toBe(true);
  });

  it('migrates a v1 backup to v2, defaults new fields, and strips lock data', async () => {
    const legacy = rawV1Payload({
      lock: { enabled: true, pinHash: 'evil' },
    });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({
      exists: true,
      data: JSON.stringify(legacy),
    });

    const migrated = await readBackupFromDevice();

    expect(migrated).not.toBeNull();
    expect(migrated?.version).toBe(2);
    expect(migrated?.profile.username).toBe('OldUser');
    expect(migrated?.profile.bio).toBe('Old bio');
    // v1 avatarUrl migrated to customAvatarUri only when it is a safe URL.
    expect(migrated?.profile.customAvatarUri).toBe('https://example.com/old-avatar.jpg');
    expect(migrated?.profile.theme).toBe(DEFAULT_PROFILE.theme);
    expect(migrated?.profile.downloadQuality).toBe(DEFAULT_PROFILE.downloadQuality);
    expect(migrated?.favoriteTracks).toEqual([mockTrack]);
    expect(migrated?.playlists).toEqual([mockPlaylist]);
    expect(migrated?.playStats[mockTrack.id]?.count).toBe(7);
    expect(migrated?.downloads).toHaveLength(1);
    expect(migrated?.lyrics).toEqual({ cache: {}, offsets: {}, misses: {} });
    expect(migrated?.preferences.notifications).toEqual({
      updates: true,
      downloads: true,
      imports: true,
    });
    expect(migrated?.personalization).toMatchObject({
      enabled: true,
      discoveryMode: 'balanced',
      events: [],
      onboardingCompleted: false,
    });
    expect(migrated?.journal).toEqual([]);
    expect(migrated?.recentSearches).toEqual([]);
    expect(migrated?.notifications).toEqual([]);
    expect(migrated?.analytics).toEqual({ enabled: false });
    expect(migrated).not.toHaveProperty('lock');
    expect(JSON.stringify(migrated)).not.toContain('evil');
  });

  it('rejects unsupported versions, corrupt JSON, and missing backups', async () => {
    mockAvailable();
    const readSpy = vi.spyOn(nativeBridge.backup, 'readBackup');

    readSpy.mockResolvedValueOnce({ exists: false });
    expect(await readBackupFromDevice()).toBeNull();

    readSpy.mockResolvedValueOnce({ exists: true, data: '{not json' });
    expect(await readBackupFromDevice()).toBeNull();

    readSpy.mockResolvedValueOnce({
      exists: true,
      data: JSON.stringify({ ...rawV2Payload(), version: 99 }),
    });
    expect(await readBackupFromDevice()).toBeNull();

    vi.spyOn(nativeBridge.backup, 'pickBackupFile').mockResolvedValue({
      selected: true,
      data: JSON.stringify({ ...rawV2Payload(), version: 99 }),
    });
    const picked = await readBackupFromPicker();
    expect(picked.payload).toBeNull();
    expect(picked.error).toMatch(/not a supported Sinc backup/i);

    vi.spyOn(nativeBridge.backup, 'pickBackupFile').mockResolvedValue({
      selected: true,
      data: 'not-json',
    });
    const invalid = await readBackupFromPicker();
    expect(invalid.payload).toBeNull();
    expect(invalid.error).toMatch(/not a valid Sinc backup/i);
  });
});

describe('restoreFromBackup', () => {
  it('restores profile, library, preferences, lyrics, personalization, journal and history', async () => {
    seedRichState();
    const payload = buildBackupPayload({ base64: 'QUJD', mimeType: 'image/png' });
    const expectedJournal: JournalRecord[] = payload.journal;

    // Simulate a fresh install: in-memory stores and private storage are empty.
    resetLocalState();
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([
      {
        fileName: 'Solo Artist - Test Song.mp3',
        uri: 'file:///storage/emulated/0/Music/Sinc/Solo Artist - Test Song.mp3',
        sizeBytes: 5_000_000,
        lastModified: 3000,
      },
    ]);
    vi.spyOn(nativeBridge.backup, 'restoreCustomAvatar').mockResolvedValue(
      'file:///data/user/0/com.sinc.app/files/sinc_profile/avatar-restored.jpg'
    );

    const success = await restoreFromBackup(payload);

    expect(success).toBe(true);
    expect(useBackupStore.getState().isRestoring).toBe(false);

    // Library rich fields + lookup sets.
    const library = useLibraryStore.getState();
    expect(library.favoriteTracks).toEqual([mockTrack]);
    expect(library.favoriteIds.has(mockTrack.id)).toBe(true);
    expect(library.recentlyPlayed).toEqual([mockTrack2, mockTrack]);
    expect(library.followedArtists).toEqual([mockArtist]);
    expect(library.followedArtistIds.has(mockArtist.id)).toBe(true);
    expect(library.followedAlbums).toEqual([mockAlbum]);
    expect(library.followedAlbumIds.has(mockAlbum.id)).toBe(true);
    expect(library.playlists).toEqual([mockPlaylist]);
    expect(library.recentlyPlayedPlaylistIds).toEqual([mockPlaylist.id]);
    expect(library.playStats[mockTrack.id]?.count).toBe(42);
    expect(library.skipStats).toEqual({ [mockTrack.id]: 2 });
    expect(library.artistPlayStats).toEqual({ [mockArtist.name]: 42 });
    expect(library.thumbsUp).toEqual({ [mockTrack.id]: 3 });
    expect(library.thumbsDown).toEqual({ [mockArtist.id]: 1 });
    expect(library.hiddenTrackIds).toEqual(['hidden-track']);
    expect(library.hiddenArtistNames).toEqual(['Hidden Artist']);
    expect(library.discoveryPreference).toBe(0.8);

    // Downloads reconnect to the scanned public file, never the stale private URI.
    const downloads = useDownloadsStore.getState();
    expect(downloads.downloads).toHaveLength(2);
    expect(downloads.downloads[1]).toMatchObject({ jobId: 'job-failed', phase: 'failed' });
    expect(downloads.downloads[0]).toMatchObject({
      jobId: 'job-1',
      phase: 'completed',
      progress: 100,
      localUri: 'file:///storage/emulated/0/Music/Sinc/Solo Artist - Test Song.mp3',
      verificationStatus: 'unverified',
      verificationReason: 'restored from backup; not re-verified',
      publishedName: 'Solo Artist - Test Song.mp3',
    });
    expect(downloads.isDownloaded(mockTrack.id)).toBe(true);
    expect(downloads.downloadedIds.size).toBe(1);
    // The backed-up MediaStore URI belongs to the previous install and is dead
    // after a reinstall; cleanup must fall back to the name we just found.
    expect(downloads.downloads[0]?.publishedUri).toBeUndefined();

    // Profile + restored custom avatar file.
    const profile = useProfileStore.getState();
    expect(profile.username).toBe('Solo');
    expect(profile.bio).toBe('Music Lover 🎵');
    expect(profile.avatarId).toBe('avatar-2');
    expect(profile.theme).toBe('light');
    expect(profile.downloadQuality).toBe('lossless');
    expect(profile.customAvatarUri).toBe(
      'file:///data/user/0/com.sinc.app/files/sinc_profile/avatar-restored.jpg'
    );
    expect(storage.getObject<Record<string, unknown>>(STORAGE_KEYS.PROFILE)).toMatchObject({
      username: 'Solo',
      theme: 'light',
      customAvatarUri: 'file:///data/user/0/com.sinc.app/files/sinc_profile/avatar-restored.jpg',
    });
    expect(useAuthStore.getState().user.username).toBe('Solo');

    // Lyrics cache, offsets, and negative-cache misses.
    const lyrics = useLyricsStore.getState();
    expect(lyrics.cache).toEqual({ [mockTrack.id]: mockLyrics });
    expect(lyrics.offsets).toEqual({ [mockTrack.id]: 250 });
    expect(storage.getObject(STORAGE_KEYS.LYRICS)).toEqual({
      [mockTrack.id]: mockLyrics,
    });
    expect(storage.getObject(STORAGE_KEYS.LYRICS_OFFSETS)).toEqual({
      [mockTrack.id]: 250,
    });
    expect(storage.getObject(STORAGE_KEYS.LYRICS_MISSES)).toEqual({
      'track-miss': 9999,
    });

    // Notification preferences.
    expect(usePreferencesStore.getState().notifications).toEqual({
      updates: false,
      downloads: true,
      imports: false,
    });
    expect(
      storage.getObject<{ state?: { notifications?: unknown } }>(STORAGE_KEYS.UI_PREFS)?.state
        ?.notifications
    ).toEqual({ updates: false, downloads: true, imports: false });

    // Personalization state is exact; restoring library data must not
    // synthesize a new listening event.
    const personalization = usePersonalizationStore.getState();
    expect(personalization.enabled).toBe(false);
    expect(personalization.discoveryMode).toBe('exploration');
    expect(personalization.discoveryPreference).toBe(0.9);
    expect(personalization.events).toEqual([mockPersonalizationEvent]);
    expect(personalization.initialFavoriteGenres).toEqual(['Pop']);
    expect(personalization.initialFavoriteArtists).toEqual(['Solo Artist']);
    expect(personalization.onboardingCompleted).toBe(true);
    expect(
      storage.getObject<{ state?: { onboardingCompleted?: boolean } }>(STORAGE_KEYS.PERSONALIZATION)
        ?.state?.onboardingCompleted
    ).toBe(true);

    // Listening journal + idempotency index survive and stay durable.
    expect(listeningJournal.exportRecords()).toEqual(expectedJournal);
    expect(listeningJournal.hasIdempotencyId('idem-1')).toBe(true);
    expect(listeningJournal.getAllEvents().map((event) => event.id)).toEqual(['ev-1']);
    expect(
      storage.getObject<{ records?: JournalRecord[] }>(STORAGE_KEYS.LISTENING_JOURNAL)?.records
    ).toHaveLength(1);

    // Searches, in-app notifications, analytics.
    expect(useSearchStore.getState().recentSearches).toEqual(['solo', 'test']);
    expect(
      storage.getObject<{ state?: { recentSearches?: string[] } }>(STORAGE_KEYS.RECENT_SEARCHES)
        ?.state?.recentSearches
    ).toEqual(['solo', 'test']);
    expect(useNotificationStore.getState().notifications).toEqual([mockNotification]);
    expect(
      storage.getObject<{ state?: { notifications?: AppNotification[] } }>(
        STORAGE_KEYS.NOTIFICATIONS
      )?.state?.notifications
    ).toEqual([mockNotification]);
    expect(storage.getObject(STORAGE_KEYS.ANALYTICS)).toEqual({ enabled: true });

    // Brief restored notice + summary.
    expect(useBackupStore.getState().lastRestoreSummary).toEqual({
      favoriteTracks: 1,
      playlists: 1,
      downloads: 1,
      downloadsPending: 0,
      journalEvents: 1,
      lyrics: 1,
    });
    expect(useBackupStore.getState().restoreNotice?.tone).toBe('success');
    expect(useBackupStore.getState().restoreNotice?.message).toContain('Restored');
    expect(useBackupStore.getState().restoreNotice?.message).toContain('1 liked songs');
  });

  it('downloads a song again when the backed-up file is absent and discards stale private URIs', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);
    vi.spyOn(nativeBridge.backup, 'restoreCustomAvatar').mockResolvedValue(null);

    const success = await restoreFromBackup(
      rawV2Payload({
        downloads: [
          {
            jobId: 'dl-missing',
            track: mockTrack,
            localUri:
              'file:///data/user/0/com.sinc.app/files/sinc_downloads/Solo Artist - Test Song.mp3',
            publishedName: 'Solo Artist - Test Song.mp3',
            publishedUri: 'content://media/external/audio/media/999',
            phase: 'completed',
            progress: 100,
            createdAt: 1000,
            verificationStatus: 'verified',
          },
        ],
      })
    );

    expect(success).toBe(true);
    const downloads = useDownloadsStore.getState();
    const restored = downloads.downloads[0];
    expect(restored?.phase).toBe('queued');
    expect(restored?.progress).toBe(0);
    expect(restored?.localUri).toBeUndefined();
    expect(restored?.publishedName).toBeUndefined();
    expect(restored?.publishedUri).toBeUndefined();
    expect(restored?.verificationStatus).toBeUndefined();
    expect(restored?.verificationReason).toBeUndefined();
    expect(restored?.error).toBeUndefined();
    expect(useBackupStore.getState().restoreNotice?.message).toContain('downloading again');
    expect(downloads.isDownloaded(mockTrack.id)).toBe(false);
    expect(downloads.downloadedIds.size).toBe(0);
  });

  it('does not trust stale private URIs when scanning Music/Sinc fails', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockRejectedValue(
      new Error('Storage permission required')
    );
    vi.spyOn(nativeBridge.backup, 'restoreCustomAvatar').mockResolvedValue(null);

    const success = await restoreFromBackup(
      rawV2Payload({
        downloads: [
          {
            jobId: 'dl-unverifiable',
            track: mockTrack,
            localUri: 'file:///data/user/0/com.sinc.app/files/sinc_downloads/file.mp3',
            publishedName: 'Solo Artist - Test Song.mp3',
            phase: 'completed',
            progress: 100,
            createdAt: 1000,
          },
        ],
      })
    );

    expect(success).toBe(true);
    const downloads = useDownloadsStore.getState();
    expect(downloads.downloads[0]?.phase).toBe('failed');
    expect(downloads.downloads[0]?.localUri).toBeUndefined();
    expect(downloads.downloads[0]?.error).toMatch(/could not verify/i);
    expect(downloads.downloads[0]?.error).toMatch(/storage access/i);
    expect(downloads.isDownloaded(mockTrack.id)).toBe(false);
  });

  it('restores a v1 payload and finds downloaded audio by case-insensitive published name', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([
      {
        fileName: 'SOLO ARTIST - TEST SONG.MP3',
        uri: 'file:///storage/emulated/0/Music/Sinc/Solo Artist - Test Song.mp3',
        sizeBytes: 1234,
        lastModified: 1,
      },
    ]);
    vi.spyOn(nativeBridge.backup, 'restoreCustomAvatar').mockResolvedValue(null);

    const success = await restoreFromBackup(rawV1Payload());

    expect(success).toBe(true);
    expect(useLibraryStore.getState().favoriteTracks).toEqual([mockTrack]);
    expect(useProfileStore.getState().username).toBe('OldUser');
    expect(useProfileStore.getState().customAvatarUri).toBe('https://example.com/old-avatar.jpg');
    expect(useDownloadsStore.getState().downloads[0]).toMatchObject({
      phase: 'completed',
      localUri: 'file:///storage/emulated/0/Music/Sinc/Solo Artist - Test Song.mp3',
    });
  });

  it('restores without synthesizing personalization events when library changes', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);

    await restoreFromBackup(
      rawV2Payload({
        favoriteTracks: [mockTrack],
        personalization: {
          enabled: true,
          discoveryMode: 'balanced',
          discoveryPreference: 0.5,
          events: [mockPersonalizationEvent],
          onboardingCompleted: true,
        },
      })
    );

    expect(usePersonalizationStore.getState().events).toEqual([mockPersonalizationEvent]);
    expect(usePersonalizationStore.getState().onboardingCompleted).toBe(true);
  });

  it('never reads or overwrites lock credentials from a backup', async () => {
    writeLockSecrets();
    useLockStore.setState({ enabled: true, unlocked: false });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);
    vi.spyOn(nativeBridge.backup, 'restoreCustomAvatar').mockResolvedValue(null);

    const success = await restoreFromBackup({
      ...rawV2Payload(),
      lock: {
        enabled: false,
        salt: 'attacker-salt',
        pinHash: 'attacker-hash',
        attempts: 0,
      },
      settings: { biometricLock: true },
    });

    expect(success).toBe(true);
    for (const [key, value] of Object.entries(seededLockSecrets)) {
      expect(storage.getString(key)).toBe(value);
    }
    expect(useLockStore.getState().enabled).toBe(true);
    expect(useLockStore.getState().unlocked).toBe(false);
    expect(storage.getString('sinc.lock.pin')).not.toContain('attacker');
  });

  it('leaves lock disabled after a fresh-install restore', async () => {
    resetLocalState();
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);

    const success = await restoreFromBackup({
      ...rawV2Payload(),
      lock: { enabled: true, pinHash: 'attacker-hash' },
    });

    expect(success).toBe(true);
    expect(useLockStore.getState().enabled).toBe(false);
    for (const key of BACKUP_EXCLUDED_STORAGE_KEYS) {
      expect(storage.getString(key)).toBeNull();
    }
    expect(storage.getString('sinc.lock.salt')).toBeNull();
  });

  it('suppresses restore-time notification replay', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([
      {
        fileName: 'Solo Artist - Test Song.mp3',
        uri: 'file:///storage/emulated/0/Music/Sinc/Solo Artist - Test Song.mp3',
        sizeBytes: 5_000_000,
        lastModified: 3000,
      },
    ]);
    useNotificationStore.setState({ notifications: [] });

    const success = await restoreFromBackup(
      rawV2Payload({
        downloads: [completedDownload],
        notifications: [],
      })
    );

    expect(success).toBe(true);
    // Download became completed during restore but must not create a "Download complete" notification.
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it('returns false for an invalid payload without touching restored data', async () => {
    mockAvailable();
    useLibraryStore.setState({
      favoriteTracks: [mockTrack],
      favoriteIds: new Set([mockTrack.id]),
    });

    expect(await restoreFromBackup({ version: 99 })).toBe(false);
    expect(useLibraryStore.getState().favoriteTracks).toEqual([mockTrack]);
  });
});

describe('damaged and oversized backups', () => {
  const saved = { success: true, path: '/Music/Sinc/b.json', timestamp: 1, sizeBytes: 1 };

  it('writes one backup at a time, and saves later changes afterwards', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({ exists: false });
    let writing = 0;
    let most = 0;
    const written: Array<[SincBackupPayload, boolean]> = [];
    vi.spyOn(nativeBridge.backup, 'saveBackup').mockImplementation(async (json, everyCopy) => {
      most = Math.max(most, ++writing);
      await new Promise((resolve) => setTimeout(resolve, 5));
      writing -= 1;
      written.push([JSON.parse(json) as SincBackupPayload, everyCopy]);
      return saved;
    });

    const first = autoSaveBackup();
    await new Promise((resolve) => setTimeout(resolve, 1));
    useLibraryStore.setState({ favoriteTracks: [mockTrack] });
    const results = await Promise.all([first, saveBackupToDevice(), saveBackupToDevice()]);

    expect(most).toBe(1);
    expect(results.every((result) => result.success)).toBe(true);
    expect(written).toHaveLength(2);
    expect(written[1][0].favoriteTracks).toEqual([mockTrack]);
    expect(written.map(([, everyCopy]) => everyCopy)).toEqual([false, true]);
  });

  it('leaves out lyrics that can be found again when the backup is too big', async () => {
    seedRichState();
    mockAvailable();
    const lyrics = (trackId: string): TrackLyrics => ({
      trackId,
      provider: 'x',
      synced: false,
      lines: [],
      plain: 'la',
    });
    const downloaded = useDownloadsStore.getState().downloads[0].track.id;
    useLyricsStore.setState({
      cache: { [downloaded]: lyrics(downloaded), other: lyrics('other') },
    });
    let kept: string[] = [];
    vi.spyOn(nativeBridge.backup, 'saveBackup').mockImplementation(async (json) => {
      kept = Object.keys((JSON.parse(json) as SincBackupPayload).lyrics.cache);
      if (kept.length > 1) {
        throw Object.assign(new Error('too large'), { code: 'BACKUP_TOO_LARGE' });
      }
      return saved;
    });

    expect((await saveBackupToDevice()).success).toBe(true);
    expect(kept).toEqual([downloaded]);
  });

  it('reads an older copy when the newest one is damaged', async () => {
    mockAvailable();
    const copies = ['{broken', undefined, JSON.stringify(rawV2Payload())];
    vi.spyOn(nativeBridge.backup, 'readBackup').mockImplementation(async (copy) =>
      copy < copies.length ? { exists: true, data: copies[copy] } : { exists: false }
    );
    expect((await readBackupFromDevice())?.favoriteTracks).toEqual([mockTrack]);
  });

  it('restores what is fine in a damaged library', async () => {
    const restored = await restoreFromBackup(
      rawV2Payload({
        favoriteTracks: [null, mockTrack, { id: 'x' }, { ...mockTrack, id: 'y', artists: [null] }],
        followedArtists: [7, { id: 'a' }],
        followedAlbums: [{ id: 'b', title: 'No artist' }],
        playlists: [null, { id: 'p', name: 'Mix' }, { id: 'q' }],
        downloads: [{ jobId: 'j', phase: 'completed', createdAt: 1, track: { id: 'x' } }],
      })
    );
    const library = useLibraryStore.getState();
    expect(restored).toBe(true);
    expect(library.favoriteTracks.map((item) => [item.id, item.artists.length])).toEqual([
      [mockTrack.id, 1],
      ['y', 0],
    ]);
    expect(library.followedArtists).toEqual([]);
    expect(library.followedAlbums).toEqual([]);
    expect(library.playlists).toMatchObject([{ id: 'p', name: 'Mix', tracks: [] }]);
    expect(useDownloadsStore.getState().downloads).toEqual([]);
  });
});

describe('auto-backup protection', () => {
  const tracks = (count: number, prefix = 'old') =>
    Array.from({ length: count }, (_, i) => ({ ...mockTrack, id: `${prefix}-${i}` }));
  const like = (favoriteTracks: (typeof mockTrack)[]) =>
    useLibraryStore.setState({
      favoriteTracks,
      favoriteIds: new Set(favoriteTracks.map((t) => t.id)),
    });

  /** A device whose Music/Sinc file really changes when the app saves. */
  function mockDevice(initial: string | null) {
    const device = { file: initial, reads: 0, saves: 0 };
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);
    vi.spyOn(nativeBridge.backup, 'readBackup').mockImplementation(async () => {
      device.reads += 1;
      return device.file === null ? { exists: false } : { exists: true, data: device.file };
    });
    vi.spyOn(nativeBridge.backup, 'saveBackup').mockImplementation(async (json) => {
      device.saves += 1;
      device.file = json;
      return { success: true, path: '/Music/Sinc/b.json', timestamp: 1, sizeBytes: json.length };
    });
    return device;
  }
  const oldBackup = () => JSON.stringify(rawV2Payload({ favoriteTracks: tracks(50) }));

  it('keeps the old backup after a reinstall and explains it once', async () => {
    const device = mockDevice(oldBackup());
    like(tracks(1, 'new'));

    expect((await autoSaveBackup()).success).toBe(false);
    expect(device.file).toBe(oldBackup());
    expect(useBackupStore.getState().restoreNotice?.message).toContain('older backup');

    useBackupStore.getState().clearRestoreNotice();
    await autoSaveBackup();
    expect(useBackupStore.getState().restoreNotice).toBeNull();
    expect(device.reads).toBe(1);
  });

  it('keeps a backup that is larger than a different new library', async () => {
    const device = mockDevice(oldBackup());
    like(tracks(60, 'new'));
    await autoSaveBackup();
    expect(device.saves).toBe(0);
  });

  it('protects a backup that only holds listening history', async () => {
    const stat = { count: 3, completedCount: 3, lastPlayedAt: 1 };
    const device = mockDevice(
      JSON.stringify(rawV2Payload({ favoriteTracks: [], playStats: { a: stat, b: stat } }))
    );
    await autoSaveBackup();
    expect(device.saves).toBe(0);
  });

  it('resumes after the old backup is restored', async () => {
    const device = mockDevice(oldBackup());
    await autoSaveBackup();
    expect(device.saves).toBe(0);

    expect(await restoreFromBackup(JSON.parse(oldBackup()))).toBe(true);
    expect((await autoSaveBackup()).success).toBe(true);
    expect(device.saves).toBe(1);
  });

  it('resumes after a manual backup replaces the old one', async () => {
    const device = mockDevice(oldBackup());
    like(tracks(1, 'new'));
    await autoSaveBackup();
    expect((await saveBackupToDevice()).success).toBe(true);
    like(tracks(2, 'new'));
    await autoSaveBackup();
    expect(device.saves).toBe(2);
  });

  it('saves normally with no backup yet, without reading the file each time', async () => {
    const device = mockDevice(null);
    like(tracks(20));
    await autoSaveBackup();
    like(tracks(15));
    await autoSaveBackup();
    expect(device).toMatchObject({ saves: 2, reads: 1 });
  });

  it('keeps going for an app updated from a version without the guard', async () => {
    const device = mockDevice(oldBackup());
    like(tracks(45));
    await autoSaveBackup();
    expect(device.saves).toBe(1);
  });

  it('keeps the backup when the library suddenly collapses', async () => {
    const device = mockDevice(null);
    like(tracks(50));
    await autoSaveBackup();
    like([]);
    await autoSaveBackup();
    expect(device.saves).toBe(1);
  });

  it('never replaces an unreadable backup, unless this install wrote it', async () => {
    const device = mockDevice('{broken');
    like(tracks(5));
    await autoSaveBackup();
    expect(device.file).toBe('{broken');
    expect(useBackupStore.getState().restoreNotice?.message).toContain('could not be read');

    useBackupStore.setState({ lastBackupPath: '/storage/emulated/0/Music/Sinc/.sinc_backup.json' });
    await autoSaveBackup();
    expect(device.saves).toBe(1);
  });

  it('stays quiet without storage access and checks again once it is granted', async () => {
    const device = mockDevice(oldBackup());
    vi.spyOn(nativeBridge.backup, 'readBackup').mockRejectedValueOnce(
      Object.assign(new Error('denied'), { code: 'STORAGE_PERMISSION_REQUIRED' })
    );
    await autoSaveBackup();
    expect(useBackupStore.getState().restoreNotice).toBeNull();

    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({
      exists: true,
      data: oldBackup(),
    });
    await autoSaveBackup();
    expect(device.saves).toBe(0);
    expect(useBackupStore.getState().restoreNotice).not.toBeNull();
  });
});

describe('first-launch auto restore and permission prompt', () => {
  it('auto-restores when the app state is fresh and access is already granted', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'getStoragePermissionStatus').mockResolvedValue({
      granted: true,
      scope: 'all-files',
      apiLevel: 34,
    });
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({
      exists: true,
      data: JSON.stringify(rawV2Payload()),
    });
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);

    const restored = await autoRestoreIfFresh();

    expect(restored).toBe(true);
    expect(useLibraryStore.getState().favoriteTracks).toEqual([mockTrack]);
    expect(useBackupStore.getState().restoreNotice?.tone).toBe('success');
    expect(useBackupPromptStore.getState().visible).toBe(false);
  });

  it('shows the in-app permission explanation instead of failing silently when access is denied', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'getStoragePermissionStatus').mockResolvedValue({
      granted: false,
      scope: 'all-files',
      apiLevel: 34,
    });
    const readSpy = vi.spyOn(nativeBridge.backup, 'readBackup');

    const restored = await autoRestoreIfFresh();

    expect(restored).toBe(false);
    expect(readSpy).not.toHaveBeenCalled();
    expect(useBackupPromptStore.getState()).toMatchObject({
      visible: true,
      mode: 'permission',
    });
  });

  it('does not run on a device with existing user data', async () => {
    useLibraryStore.setState({
      favoriteTracks: [mockTrack],
      favoriteIds: new Set([mockTrack.id]),
    });
    mockAvailable();
    const accessSpy = vi.spyOn(nativeBridge.backup, 'getStoragePermissionStatus');

    expect(await autoRestoreIfFresh()).toBe(false);
    expect(accessSpy).not.toHaveBeenCalled();
    expect(useBackupPromptStore.getState().visible).toBe(false);
  });

  it('does not re-prompt after the restore prompt is dismissed', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'getStoragePermissionStatus').mockResolvedValue({
      granted: false,
      scope: 'all-files',
      apiLevel: 34,
    });

    expect(await autoRestoreIfFresh()).toBe(false);
    expect(useBackupPromptStore.getState().visible).toBe(true);

    dismissRestorePrompt();
    expect(useBackupPromptStore.getState().visible).toBe(false);

    expect(await autoRestoreIfFresh()).toBe(false);
    expect(useBackupPromptStore.getState().visible).toBe(false);

    // A real reinstall wipes private storage, so the prompt returns.
    resetLocalState();
    expect(await autoRestoreIfFresh()).toBe(false);
    expect(useBackupPromptStore.getState().visible).toBe(true);
  });

  it('does nothing when no backup exists on the device', async () => {
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'getStoragePermissionStatus').mockResolvedValue({
      granted: true,
      scope: 'all-files',
      apiLevel: 34,
    });
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({ exists: false });

    expect(await autoRestoreIfFresh()).toBe(false);
    expect(useBackupStore.getState().restoreNotice).toBeNull();
    expect(useLibraryStore.getState().favoriteTracks).toEqual([]);
  });

  it('requests access after confirmation and restores', async () => {
    useBackupPromptStore.setState({ visible: true, mode: 'permission' });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'requestStoragePermission').mockResolvedValue({
      granted: true,
    });
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({
      exists: true,
      data: JSON.stringify(rawV2Payload()),
    });
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);

    const restored = await approveBackupStorageAccess();

    expect(restored).toBe(true);
    expect(useBackupPromptStore.getState().visible).toBe(false);
    expect(useLibraryStore.getState().favoriteTracks).toEqual([mockTrack]);
  });

  it('falls back to the manual file picker when permission is denied', async () => {
    useBackupPromptStore.setState({ visible: true, mode: 'permission' });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'requestStoragePermission').mockResolvedValue({
      granted: false,
    });
    const readSpy = vi.spyOn(nativeBridge.backup, 'readBackup');

    const restored = await approveBackupStorageAccess();

    expect(restored).toBe(false);
    expect(readSpy).not.toHaveBeenCalled();
    expect(useBackupPromptStore.getState()).toMatchObject({
      visible: true,
      mode: 'picker',
    });
  });

  it('notifies when access is granted but no backup has been saved yet', async () => {
    useBackupPromptStore.setState({ visible: true, mode: 'permission' });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'requestStoragePermission').mockResolvedValue({
      granted: true,
    });
    vi.spyOn(nativeBridge.backup, 'readBackup').mockResolvedValue({ exists: false });

    const restored = await approveBackupStorageAccess();

    expect(restored).toBe(false);
    expect(useBackupStore.getState().restoreNotice).toEqual({
      message: 'No Sinc backup was found in Music/Sinc yet.',
      tone: 'default',
    });
  });

  it('restores from the file picker and reports invalid selections', async () => {
    useBackupPromptStore.setState({ visible: true, mode: 'picker' });
    mockAvailable();
    vi.spyOn(nativeBridge.backup, 'scanDownloadedFiles').mockResolvedValue([]);
    const pickerSpy = vi.spyOn(nativeBridge.backup, 'pickBackupFile');

    pickerSpy.mockResolvedValueOnce({
      selected: true,
      data: JSON.stringify(rawV2Payload()),
    });
    expect(await chooseBackupFileFromPrompt()).toBe(true);
    expect(useLibraryStore.getState().favoriteTracks).toEqual([mockTrack]);
    expect(useBackupStore.getState().restoreNotice?.tone).toBe('success');

    resetLocalState();
    useBackupPromptStore.setState({ visible: true, mode: 'picker' });
    mockAvailable();
    pickerSpy.mockResolvedValueOnce({ selected: true, data: 'broken' });

    expect(await chooseBackupFileFromPrompt()).toBe(false);
    expect(useBackupStore.getState().restoreNotice).toEqual({
      message: 'That file is not a valid Sinc backup.',
      tone: 'error',
    });

    resetLocalState();
    useBackupPromptStore.setState({ visible: true, mode: 'picker' });
    pickerSpy.mockResolvedValueOnce({ selected: false });

    expect(await chooseBackupFileFromPrompt()).toBe(false);
    expect(useBackupStore.getState().restoreNotice).toBeNull();
  });
});
