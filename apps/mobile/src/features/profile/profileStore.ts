import { create } from 'zustand';
import type { CanonicalUser, UserSettings } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export interface AvatarPreset {
  id: string;
  name: string;
  url: string;
  backgroundColor: string;
}

/** Music photos from Unsplash (free license), cropped square by its image server. */
const musicPhoto = (id: string): string =>
  `https://images.unsplash.com/photo-${id}?w=400&h=400&fit=crop&crop=entropy&auto=format&q=80`;

export const AVATAR_PRESETS: AvatarPreset[] = [
  {
    id: 'avatar-1',
    name: 'Singer',
    url: musicPhoto('1526218626217-dc65a29bb444'),
    backgroundColor: '#1f5c3a',
  },
  {
    id: 'avatar-2',
    name: 'Cool Pineapple',
    url: musicPhoto('1788080139024-0281c436f4b3'),
    backgroundColor: '#cfc6ea',
  },
  {
    id: 'avatar-3',
    name: 'Color Vinyl',
    url: musicPhoto('1619983081563-430f63602796'),
    backgroundColor: '#7a1f63',
  },
  {
    id: 'avatar-4',
    name: 'Mixtape',
    url: musicPhoto('1571330735066-03aaa9429d89'),
    backgroundColor: '#e8590c',
  },
  {
    id: 'avatar-5',
    name: 'Electric Guitar',
    url: musicPhoto('1590381801398-a032736f951f'),
    backgroundColor: '#3a2350',
  },
  {
    id: 'avatar-6',
    name: 'DJ Night',
    url: musicPhoto('1470225620780-dba8ba36b745'),
    backgroundColor: '#3b1150',
  },
  {
    id: 'avatar-7',
    name: 'Classic Record',
    url: musicPhoto('1580656449278-e8381933522c'),
    backgroundColor: '#c9a13b',
  },
  {
    id: 'avatar-8',
    name: 'Microphone',
    url: musicPhoto('1516280440614-37939bbacd81'),
    backgroundColor: '#1f3a3d',
  },
  {
    id: 'avatar-9',
    name: 'Blue Stage',
    url: musicPhoto('1630713815198-17ff8a8a7103'),
    backgroundColor: '#1a1f8c',
  },
  {
    id: 'avatar-10',
    name: 'Red Turntable',
    url: musicPhoto('1651065699236-6a6885503943'),
    backgroundColor: '#8c1220',
  },
  {
    id: 'avatar-11',
    name: 'Amber Record',
    url: musicPhoto('1616714109948-c74fe5029a4d'),
    backgroundColor: '#8a4b0c',
  },
  {
    id: 'avatar-12',
    name: 'Blue Cassette',
    url: musicPhoto('1589128995173-e1cd084b3db9'),
    backgroundColor: '#8fb0dc',
  },
];

export const ACCENT_COLORS = [
  { id: 'green', color: '#1ED760', label: 'Emerald' },
  { id: 'blue', color: '#3B82F6', label: 'Sky' },
  { id: 'indigo', color: '#6366F1', label: 'Indigo' },
  { id: 'pink', color: '#EC4899', label: 'Rose' },
  { id: 'orange', color: '#F97316', label: 'Amber' },
  { id: 'yellow', color: '#EAB308', label: 'Gold' },
] as const;

/** User-authored status text. Never treated as an earned achievement. */
export const BADGE_PRESETS = [
  'Listener',
  'Audiophile',
  'Night Owl',
  'Crate Digger',
  'Producer',
  'Collector',
] as const;

export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 32;
export const MAX_DISPLAY_NAME_LENGTH = 40;
export const MAX_BIO_LENGTH = 100;
export const MAX_BADGE_LENGTH = 24;

/** Letters, digits and underscores: matches the server's username contract. */
const USERNAME_PATTERN = /^[a-zA-Z0-9_]+$/;

/** Trims surrounding whitespace and a leading @ from an entered handle. */
export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

/** Returns an actionable error message, or null when the username is valid. */
export function validateUsername(raw: string): string | null {
  const value = normalizeUsername(raw);
  if (!value) return 'Choose a username.';
  if (value.length < MIN_USERNAME_LENGTH) {
    return `Username must be at least ${MIN_USERNAME_LENGTH} characters.`;
  }
  if (value.length > MAX_USERNAME_LENGTH) {
    return `Username must be at most ${MAX_USERNAME_LENGTH} characters.`;
  }
  if (!USERNAME_PATTERN.test(value)) {
    return 'Use only letters, numbers and underscores.';
  }
  return null;
}

export function validateDisplayName(raw: string): string | null {
  if (raw.trim().length > MAX_DISPLAY_NAME_LENGTH) {
    return `Display name must be at most ${MAX_DISPLAY_NAME_LENGTH} characters.`;
  }
  return null;
}

export function validateBio(raw: string): string | null {
  if (raw.trim().length > MAX_BIO_LENGTH) {
    return `Bio must be at most ${MAX_BIO_LENGTH} characters.`;
  }
  return null;
}

export interface ProfileDraft {
  username: string;
  displayName: string;
  bio: string;
}

export interface ProfileDraftErrors {
  username?: string;
  displayName?: string;
  bio?: string;
}

export interface ProfileDraftOptions {
  /**
   * The handle already stored on device. An unchanged legacy handle (for
   * example one saved before the character rules existed) stays editable
   * without forcing the person to rename it; any edited handle is validated.
   */
  currentUsername?: string;
}

/** Validates the editable identity fields; only failing fields are present. */
export function validateProfileDraft(
  draft: ProfileDraft,
  options: ProfileDraftOptions = {}
): ProfileDraftErrors {
  const errors: ProfileDraftErrors = {};
  const normalized = normalizeUsername(draft.username);
  const legacyUnchanged =
    normalized.length > 0 &&
    normalizeUsername(options.currentUsername ?? '').length > 0 &&
    normalized === normalizeUsername(options.currentUsername ?? '');
  const username = legacyUnchanged ? null : validateUsername(draft.username);
  const displayName = validateDisplayName(draft.displayName);
  const bio = validateBio(draft.bio);
  if (username) errors.username = username;
  if (displayName) errors.displayName = displayName;
  if (bio) errors.bio = bio;
  return errors;
}

export function isValidAvatarUrl(uri: string | undefined): boolean {
  if (!uri) return false;
  return /^(?:https?|file):\/\/.+/i.test(uri.trim());
}

export function resolveProfileAvatarUri(
  profile: Pick<UserProfileData, 'avatarId' | 'customAvatarUri'>
): string {
  const custom = profile.customAvatarUri?.trim();
  if (custom && isValidAvatarUrl(custom)) return custom;
  const preset = AVATAR_PRESETS.find((p) => p.id === profile.avatarId) ?? AVATAR_PRESETS[0];
  return preset.url;
}

export type ThemeMode = 'dark' | 'light' | 'system';
export type TextSize = 'small' | 'normal' | 'large';
export type DownloadQuality = 'standard' | 'high' | 'lossless';

export interface UserProfileData {
  /** The handle shown as @username. Empty until the person chooses one. */
  username: string;
  /** Optional human name shown above the handle. */
  displayName: string;
  bio: string;
  avatarId: string;
  customAvatarUri?: string;
  /** User-authored status text (not an achievement). */
  badge: string;
  /** @deprecated Kept for backup compatibility; streaks are computed from real listening events. */
  streakDays: number;
  lastActiveDate: string;
  theme: ThemeMode;
  accentColor: string;
  dynamicColor: boolean;
  reduceMotion: boolean;
  textSize: TextSize;
  downloadQuality: DownloadQuality;
  downloadOnWifiOnly: boolean;
  autoDownload: boolean;
  downloadFolder: string;
  /** Keep playing similar songs when the queue runs out. */
  autoplaySimilar: boolean;
}

export interface ProfileStore extends UserProfileData {
  setUsername: (username: string) => void;
  setDisplayName: (displayName: string) => void;
  setBio: (bio: string) => void;
  setAvatarId: (avatarId: string) => void;
  setCustomAvatarUri: (uri?: string) => void;
  setBadge: (badge: string) => void;
  setTheme: (theme: ThemeMode) => void;
  setAccentColor: (accentColor: string) => void;
  setDynamicColor: (dynamicColor: boolean) => void;
  setReduceMotion: (reduceMotion: boolean) => void;
  setTextSize: (textSize: TextSize) => void;
  setDownloadQuality: (quality: DownloadQuality) => void;
  setDownloadOnWifiOnly: (wifiOnly: boolean) => void;
  setAutoDownload: (autoDownload: boolean) => void;
  setDownloadFolder: (folder: string) => void;
  setAutoplaySimilar: (autoplaySimilar: boolean) => void;
  updateProfile: (patch: Partial<UserProfileData>) => void;
  /** Maps an authenticated account onto the local profile without erasing local data. */
  applyAccountProfile: (user: CanonicalUser) => void;
  resetProfile: () => void;
}

/**
 * No invented identity: a fresh install has no username until the person
 * chooses one. Existing installs keep whatever was persisted, including a
 * previously chosen name.
 */
export const DEFAULT_PROFILE: UserProfileData = {
  username: '',
  displayName: '',
  bio: '',
  avatarId: 'avatar-1',
  customAvatarUri: undefined,
  badge: '',
  streakDays: 0,
  lastActiveDate: new Date().toISOString(),
  theme: 'dark',
  accentColor: '#1ED760',
  dynamicColor: true,
  reduceMotion: false,
  textSize: 'normal',
  downloadQuality: 'high',
  downloadOnWifiOnly: true,
  autoDownload: false,
  downloadFolder: 'Music/Sinc',
  autoplaySimilar: true,
};

const persisted = storage.getObject<UserProfileData>(STORAGE_KEYS.PROFILE) ?? {};
const initialState: UserProfileData = {
  ...DEFAULT_PROFILE,
  ...persisted,
};

function persistProfile(profile: UserProfileData): void {
  storage.setObject(STORAGE_KEYS.PROFILE, {
    username: profile.username,
    displayName: profile.displayName,
    bio: profile.bio,
    avatarId: profile.avatarId,
    customAvatarUri: profile.customAvatarUri,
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
  });
}

export const useProfileStore = create<ProfileStore>((set, get) => ({
  ...initialState,

  // Empty input never overwrites a real username.
  setUsername: (username) => {
    const normalized = normalizeUsername(username).slice(0, MAX_USERNAME_LENGTH);
    if (!normalized) return;
    get().updateProfile({ username: normalized });
  },
  setDisplayName: (displayName) =>
    get().updateProfile({ displayName: displayName.slice(0, MAX_DISPLAY_NAME_LENGTH) }),
  setBio: (bio) => get().updateProfile({ bio: bio.slice(0, MAX_BIO_LENGTH) }),
  setAvatarId: (avatarId) => get().updateProfile({ avatarId }),
  setCustomAvatarUri: (customAvatarUri) => {
    const trimmed = customAvatarUri?.trim();
    get().updateProfile({
      customAvatarUri: trimmed && isValidAvatarUrl(trimmed) ? trimmed : undefined,
    });
  },
  setBadge: (badge) => get().updateProfile({ badge: badge.trim().slice(0, MAX_BADGE_LENGTH) }),
  setTheme: (theme) => get().updateProfile({ theme }),
  setAccentColor: (accentColor) => get().updateProfile({ accentColor }),
  setDynamicColor: (dynamicColor) => get().updateProfile({ dynamicColor }),
  setReduceMotion: (reduceMotion) => get().updateProfile({ reduceMotion }),
  setTextSize: (textSize) => get().updateProfile({ textSize }),
  setDownloadQuality: (downloadQuality) => get().updateProfile({ downloadQuality }),
  setDownloadOnWifiOnly: (downloadOnWifiOnly) => get().updateProfile({ downloadOnWifiOnly }),
  setAutoDownload: (autoDownload) => get().updateProfile({ autoDownload }),
  setDownloadFolder: (downloadFolder) => get().updateProfile({ downloadFolder }),
  setAutoplaySimilar: (autoplaySimilar) => get().updateProfile({ autoplaySimilar }),

  updateProfile: (patch) => {
    const safePatch = { ...patch };
    // A username is never cleared by a partial update; an empty value is
    // treated as "no change" so a stale form cannot erase a real handle.
    if (safePatch.username !== undefined) {
      const normalized = normalizeUsername(safePatch.username).slice(0, MAX_USERNAME_LENGTH);
      if (normalized) safePatch.username = normalized;
      else delete safePatch.username;
    }
    if (Object.keys(safePatch).length === 0) return;

    set((state) => {
      const updated = { ...state, ...safePatch };
      persistProfile(updated);
      return safePatch;
    });
  },

  applyAccountProfile: (user) => {
    const settings: Partial<UserSettings> = user.settings ?? {};
    const patch: Partial<UserProfileData> = {};

    // An account with no username must not blank a local handle.
    const username = normalizeUsername(user.username ?? '').slice(0, MAX_USERNAME_LENGTH);
    if (username) patch.username = username;
    if (typeof user.displayName === 'string') {
      patch.displayName = user.displayName.slice(0, MAX_DISPLAY_NAME_LENGTH);
    }
    if (user.avatarUrl) patch.customAvatarUri = user.avatarUrl;
    if (typeof settings.bio === 'string') patch.bio = settings.bio.slice(0, MAX_BIO_LENGTH);
    if (typeof settings.badge === 'string') {
      patch.badge = settings.badge.slice(0, MAX_BADGE_LENGTH);
    }
    if (typeof settings.avatarId === 'string') patch.avatarId = settings.avatarId;
    if (typeof settings.accentColor === 'string') patch.accentColor = settings.accentColor;

    if (Object.keys(patch).length > 0) get().updateProfile(patch);
  },

  resetProfile: () => {
    storage.remove(STORAGE_KEYS.PROFILE);
    set(DEFAULT_PROFILE);
  },
}));
