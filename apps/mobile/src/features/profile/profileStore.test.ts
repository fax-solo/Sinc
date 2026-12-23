import { beforeEach, describe, expect, it } from 'vitest';
import type { CanonicalUser } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  ACCENT_COLORS,
  AVATAR_PRESETS,
  MAX_BADGE_LENGTH,
  MAX_USERNAME_LENGTH,
  normalizeUsername,
  resolveProfileAvatarUri,
  useProfileStore,
  validateBio,
  validateDisplayName,
  validateProfileDraft,
  validateUsername,
} from './profileStore';

function accountUser(overrides: Partial<CanonicalUser> = {}): CanonicalUser {
  return {
    id: 'user-1',
    email: 'fax@sinc.dev',
    username: 'fax_solo',
    displayName: 'FAX solo',
    role: 'user',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    settings: {
      theme: 'dark',
      playbackQuality: 'high',
      downloadQuality: 'high',
      downloadOverWifiOnly: true,
      autoDownloadFavorites: false,
      autoplay: true,
      shuffleDefault: false,
      repeatDefault: 'off',
      notifications: { downloads: true, recommendations: true, account: true },
      biometricLock: false,
      analyticsEnabled: false,
    },
    ...overrides,
  };
}

describe('profileStore', () => {
  beforeEach(() => {
    useProfileStore.getState().resetProfile();
  });

  it('starts with an honest empty identity instead of a made-up name', () => {
    const state = useProfileStore.getState();
    expect(state.username).toBe('');
    expect(state.displayName).toBe('');
    expect(state.bio).toBe('');
    expect(state.badge).toBe('');
    expect(state.streakDays).toBe(0);
    expect(state.theme).toBe('dark');
    expect(state.accentColor).toBe('#1ED760');
  });

  it('updates username and bio with truncation limits', () => {
    useProfileStore.getState().setUsername('sinc_fan');
    expect(useProfileStore.getState().username).toBe('sinc_fan');

    const longBio = 'a'.repeat(150);
    useProfileStore.getState().setBio(longBio);
    expect(useProfileStore.getState().bio.length).toBe(100);
  });

  it('never overwrites a real username with an empty value', () => {
    useProfileStore.getState().setUsername('real_user');
    useProfileStore.getState().setUsername('   ');
    expect(useProfileStore.getState().username).toBe('real_user');

    useProfileStore.getState().updateProfile({ username: '' });
    expect(useProfileStore.getState().username).toBe('real_user');
    useProfileStore.getState().setUsername('');
    expect(useProfileStore.getState().username).toBe('real_user');
  });

  it('normalizes whitespace and a leading @', () => {
    useProfileStore.getState().setUsername('  @night_owl  ');
    expect(useProfileStore.getState().username).toBe('night_owl');
    expect(normalizeUsername('@@dj')).toBe('dj');
  });

  it('keeps optional fields genuinely empty when the user clears them', () => {
    useProfileStore.getState().setDisplayName('DJ');
    useProfileStore.getState().setBio('Hello');
    useProfileStore.getState().updateProfile({ displayName: '', bio: '' });
    expect(useProfileStore.getState().displayName).toBe('');
    expect(useProfileStore.getState().bio).toBe('');
  });

  it('updates appearance and theme settings', () => {
    useProfileStore.getState().setTheme('light');
    expect(useProfileStore.getState().theme).toBe('light');

    useProfileStore.getState().setAccentColor(ACCENT_COLORS[1].color);
    expect(useProfileStore.getState().accentColor).toBe(ACCENT_COLORS[1].color);
  });

  it('selects avatar preset correctly', () => {
    useProfileStore.getState().setAvatarId(AVATAR_PRESETS[2].id);
    expect(useProfileStore.getState().avatarId).toBe('avatar-3');
  });

  it('truncates username and badge and resolves custom avatar URL safely', () => {
    useProfileStore.getState().setUsername('x'.repeat(50));
    expect(useProfileStore.getState().username.length).toBe(MAX_USERNAME_LENGTH);

    useProfileStore.getState().setBadge('Night Owl ' + 'z'.repeat(40));
    expect(useProfileStore.getState().badge.length).toBe(MAX_BADGE_LENGTH);

    useProfileStore.getState().setCustomAvatarUri('javascript:alert(1)');
    expect(useProfileStore.getState().customAvatarUri).toBeUndefined();
    expect(resolveProfileAvatarUri(useProfileStore.getState())).toBe(AVATAR_PRESETS[0].url);

    useProfileStore.getState().setCustomAvatarUri('https://example.com/me.png');
    expect(resolveProfileAvatarUri(useProfileStore.getState())).toBe('https://example.com/me.png');
  });

  it('persists the identity fields, including display name', () => {
    useProfileStore.getState().updateProfile({ username: 'persisted', displayName: 'Kept' });
    expect(storage.getObject<Record<string, unknown>>(STORAGE_KEYS.PROFILE)).toMatchObject({
      username: 'persisted',
      displayName: 'Kept',
    });
  });

  it('maps an authenticated account onto the profile', () => {
    const user = accountUser({
      settings: {
        ...accountUser().settings,
        bio: 'Music is life',
        badge: 'Night Owl',
        avatarId: 'avatar-2',
        accentColor: '#EC4899',
      },
      avatarUrl: 'https://example.com/me.jpg',
    });
    useProfileStore.getState().applyAccountProfile(user);

    const state = useProfileStore.getState();
    expect(state.username).toBe('fax_solo');
    expect(state.displayName).toBe('FAX solo');
    expect(state.bio).toBe('Music is life');
    expect(state.badge).toBe('Night Owl');
    expect(state.avatarId).toBe('avatar-2');
    expect(state.accentColor).toBe('#EC4899');
    expect(state.customAvatarUri).toBe('https://example.com/me.jpg');
    // Account sync must not overwrite device-only preferences.
    expect(state.theme).toBe('dark');
    expect(state.downloadFolder).toBe('Music/Sinc');
  });

  it('does not blank a local username when the account has none', () => {
    useProfileStore.getState().setUsername('local_name');
    useProfileStore.getState().applyAccountProfile(accountUser({ username: '' }));
    expect(useProfileStore.getState().username).toBe('local_name');
  });

  it('validates usernames, display names and bios', () => {
    expect(validateUsername('')).toMatch(/choose/i);
    expect(validateUsername('ab')).toBeTruthy();
    expect(validateUsername('bad name')).toBeTruthy();
    expect(validateUsername('bad-name')).toBeTruthy();
    expect(validateUsername('x'.repeat(MAX_USERNAME_LENGTH + 1))).toBeTruthy();
    expect(validateUsername('@good_name')).toBeNull();
    expect(validateUsername('good_name')).toBeNull();

    expect(validateDisplayName('')).toBeNull();
    expect(validateDisplayName('x'.repeat(41))).toBeTruthy();
    expect(validateDisplayName('x'.repeat(40))).toBeNull();

    expect(validateBio('')).toBeNull();
    expect(validateBio('x'.repeat(101))).toBeTruthy();
    expect(validateBio('x'.repeat(100))).toBeNull();
  });

  it('validates an edit draft and reports only failing fields', () => {
    expect(validateProfileDraft({ username: 'good_name', displayName: '', bio: '' })).toEqual({});

    const errors = validateProfileDraft({
      username: '',
      displayName: 'x'.repeat(41),
      bio: 'y'.repeat(101),
    });
    expect(Object.keys(errors).sort()).toEqual(['bio', 'displayName', 'username']);
    expect(errors.username).toMatch(/choose/i);

    // An empty display name and bio are valid: they mean "cleared".
    expect(validateProfileDraft({ username: '@handle', displayName: '', bio: '' })).toEqual({});

    // A legacy handle can be kept as-is, but editing it re-validates.
    expect(
      validateProfileDraft(
        { username: 'DJ Solo', displayName: '', bio: '' },
        { currentUsername: 'DJ Solo' }
      )
    ).toEqual({});
    expect(
      validateProfileDraft(
        { username: 'DJ Solo', displayName: '', bio: '' },
        { currentUsername: 'other' }
      ).username
    ).toBeTruthy();
    // An empty username is never valid, legacy or not.
    expect(
      validateProfileDraft(
        { username: '', displayName: '', bio: '' },
        { currentUsername: 'DJ Solo' }
      ).username
    ).toBeTruthy();
  });
});
