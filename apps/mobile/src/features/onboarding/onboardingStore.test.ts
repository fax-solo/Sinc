import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListeningEvent } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { DEFAULT_PROFILE, useProfileStore } from '../profile/profileStore';
import { useLibraryStore } from '../../services/library/libraryStore';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { listeningJournal } from '../../services/history/listeningJournal';
import { buildLocalEvidence } from '../../services/local/homeRecommendations';
import { computeTasteProfile } from '../../services/local/tasteProfile';
import {
  ensureOnboardingDecision,
  hasEstablishedData,
  useOnboardingStore,
} from './onboardingStore';
import { createOnboardingRecord, type OnboardingRecord } from './onboardingModel';

function emptyLibraryFields() {
  return {
    favoriteTracks: [],
    recentlyPlayed: [],
    followedArtists: [],
    followedAlbums: [],
    playlists: [],
    recentlyPlayedPlaylistIds: [],
    favoriteIds: new Set<string>(),
    followedArtistIds: new Set<string>(),
    followedAlbumIds: new Set<string>(),
    playStats: {},
    skipStats: {},
    artistPlayStats: {},
    thumbsUp: {},
    thumbsDown: {},
    hiddenTrackIds: [],
    hiddenArtistNames: [],
    discoveryPreference: 0.5,
  };
}

function emptyPersonalizationFields() {
  return {
    enabled: true,
    discoveryMode: 'balanced' as const,
    discoveryPreference: 0.5,
    events: [],
    initialFavoriteGenres: [],
    initialFavoriteArtists: [],
    onboardingCompleted: false,
  };
}

function persistedOnboarding(): OnboardingRecord | null {
  return storage.getObject<OnboardingRecord>(STORAGE_KEYS.ONBOARDING);
}

beforeEach(() => {
  useProfileStore.setState({ ...DEFAULT_PROFILE });
  useLibraryStore.setState(emptyLibraryFields());
  usePersonalizationStore.setState(emptyPersonalizationFields());
  useOnboardingStore.setState({ record: null });
  // Persisted stores above re-write their keys on setState; clear afterwards so
  // each test starts from the same state as a genuinely fresh install.
  storage.clear();
  listeningJournal.clearAll();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('onboarding migration', () => {
  it('shows onboarding on a genuinely fresh install and persists the pending record', () => {
    const decision = ensureOnboardingDecision();
    expect(decision?.show).toBe(true);
    expect(decision?.reason).toBe('fresh-install');
    expect(useOnboardingStore.getState().record?.status).toBe('pending');
    expect(persistedOnboarding()?.status).toBe('pending');
    expect(persistedOnboarding()?.step).toBe('welcome');
  });

  it('bypasses onboarding for an existing installation', () => {
    useLibraryStore.setState({
      playlists: [{ id: 'p1', name: 'Road trip', tracks: [], createdAt: 1, updatedAt: 1 }],
    });
    const decision = ensureOnboardingDecision();
    expect(decision?.show).toBe(false);
    expect(useOnboardingStore.getState().record?.status).toBe('legacy');
    expect(persistedOnboarding()?.status).toBe('legacy');
  });

  it('does not treat a partially configured profile with an empty username as new', () => {
    useProfileStore.getState().updateProfile({ theme: 'light', avatarId: 'avatar-2' });
    expect(useProfileStore.getState().username).toBe('');
    const decision = ensureOnboardingDecision();
    expect(decision?.show).toBe(false);
    expect(decision?.record.status).toBe('legacy');
  });

  it('counts neither caches nor an earlier version as a person who used Sinc', () => {
    storage.setObject(STORAGE_KEYS.HOME_CACHE, { at: 1 });
    storage.setObject(STORAGE_KEYS.UPDATES, { state: {} });
    storage.setObject(STORAGE_KEYS.TELEMETRY, { createdAt: 1 });
    expect(ensureOnboardingDecision()?.show).toBe(true);
  });

  it('reopens on the next start after an empty backup had closed it', () => {
    useOnboardingStore.setState({
      record: createOnboardingRecord({ status: 'completed', legacyReason: 'backup-restored' }),
    });
    expect(hasEstablishedData()).toBe(false);
    expect(ensureOnboardingDecision()?.show).toBe(true);
    expect(persistedOnboarding()?.status).toBe('pending');
  });

  it('is a no-op once a record exists', () => {
    ensureOnboardingDecision();
    expect(ensureOnboardingDecision()).toBeNull();
  });
});

describe('onboarding data protection', () => {
  it('never overwrites an existing username, avatar or custom photo', () => {
    useProfileStore.getState().updateProfile({
      username: 'nova',
      displayName: 'Nova',
      avatarId: 'avatar-3',
      customAvatarUri: 'https://example.com/avatar.jpg',
    });
    ensureOnboardingDecision();
    const profile = useProfileStore.getState();
    expect(profile.username).toBe('nova');
    expect(profile.displayName).toBe('Nova');
    expect(profile.avatarId).toBe('avatar-3');
    expect(profile.customAvatarUri).toBe('https://example.com/avatar.jpg');
  });

  it('marks legacy installs without clearing library, profile or taste data', () => {
    useProfileStore.getState().updateProfile({ username: 'nova', avatarId: 'avatar-2' });
    useLibraryStore.getState().addPlaylist('Road trip', [], 'Driving songs');
    usePersonalizationStore.getState().completeOnboarding(['Rock'], ['Artist A']);
    const eventsBefore = usePersonalizationStore.getState().events;

    const decision = ensureOnboardingDecision();

    expect(decision?.show).toBe(false);
    expect(useProfileStore.getState().username).toBe('nova');
    expect(useProfileStore.getState().avatarId).toBe('avatar-2');
    expect(useLibraryStore.getState().playlists).toHaveLength(1);
    expect(useLibraryStore.getState().playlists[0]?.name).toBe('Road trip');
    expect(usePersonalizationStore.getState().initialFavoriteGenres).toEqual(['Rock']);
    expect(usePersonalizationStore.getState().initialFavoriteArtists).toEqual(['Artist A']);
    expect(usePersonalizationStore.getState().events).toEqual(eventsBefore);
  });
});

describe('onboarding outcomes', () => {
  it('persists a skip and never shows the flow again', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().skip();

    expect(persistedOnboarding()?.status).toBe('skipped');
    expect(usePersonalizationStore.getState().onboardingCompleted).toBe(true);

    // Simulate a restart: memory gone, storage kept.
    useOnboardingStore.setState({ record: null });
    const decision = ensureOnboardingDecision();
    expect(decision?.show).toBe(false);
    expect(decision?.reason).toBe('already-completed');
  });

  it('persists completion and does not repeat after restart', () => {
    ensureOnboardingDecision();
    useOnboardingStore
      .getState()
      .updateDraft({ username: 'nova', genres: ['Rock', 'Jazz'], artists: ['Artist A'] });

    const result = useOnboardingStore.getState().finish();
    expect(result).toEqual({ ok: true });
    expect(persistedOnboarding()?.status).toBe('completed');
    expect(useProfileStore.getState().username).toBe('nova');
    expect(usePersonalizationStore.getState().onboardingCompleted).toBe(true);
    expect(usePersonalizationStore.getState().initialFavoriteGenres).toEqual(['Rock', 'Jazz']);
    expect(usePersonalizationStore.getState().initialFavoriteArtists).toEqual(['Artist A']);

    useOnboardingStore.setState({ record: null });
    expect(ensureOnboardingDecision()?.show).toBe(false);
  });

  it('restores the last saved step and draft after an interruption', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().setStep('genres');
    useOnboardingStore.getState().updateDraft({ username: 'nova', genres: ['Rock'] });

    // Simulate the process being killed: only storage survives.
    useOnboardingStore.setState({ record: null });

    const decision = ensureOnboardingDecision();
    expect(decision?.show).toBe(true);
    expect(decision?.reason).toBe('resume');
    expect(useOnboardingStore.getState().record?.step).toBe('genres');
    expect(useOnboardingStore.getState().record?.draft.genres).toEqual(['Rock']);
    expect(useOnboardingStore.getState().record?.draft.username).toBe('nova');
  });

  it('resumes at the account step and never stores the recovery code', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().setStep('account');
    useOnboardingStore.getState().setRecoveryCode('ABCDE-FGHJK');
    expect(persistedOnboarding()?.step).toBe('account');
    expect(JSON.stringify(persistedOnboarding())).not.toContain('ABCDE');
    useOnboardingStore.setState({ record: null });
    ensureOnboardingDecision();
    expect(useOnboardingStore.getState().record?.step).toBe('account');
    useOnboardingStore.getState().setRecoveryCode(null);
  });

  it('keeps one entry per artist even when providers change casing', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().toggleArtist('Nova');
    useOnboardingStore.getState().toggleArtist('nova');
    expect(useOnboardingStore.getState().record?.draft.artists).toEqual([]);

    useOnboardingStore.getState().toggleArtist('Nova');
    expect(useOnboardingStore.getState().record?.draft.artists).toEqual(['Nova']);
  });

  it('lets restored data win over an untouched pending flow', () => {
    ensureOnboardingDecision();
    usePersonalizationStore.getState().completeOnboarding(['Pop'], ['Restored Artist']);
    useOnboardingStore.setState({ record: null });

    const decision = ensureOnboardingDecision();
    expect(decision?.show).toBe(false);
    expect(decision?.record.status).toBe('legacy');
  });
});

describe('onboarding validation and errors', () => {
  it('refuses to finish with an invalid username', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().updateDraft({ username: 'a' });

    const result = useOnboardingStore.getState().finish();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/at least 3/);
    expect(useProfileStore.getState().username).toBe('');
    expect(useOnboardingStore.getState().record?.status).toBe('pending');
  });

  it('surfaces a recoverable error when profile storage fails, then retries', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().updateDraft({ username: 'nova' });

    const spy = vi.spyOn(storage, 'setObject').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const failed = useOnboardingStore.getState().finish();
    spy.mockRestore();

    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();
    expect(useOnboardingStore.getState().record?.status).toBe('pending');

    const retried = useOnboardingStore.getState().finish();
    expect(retried.ok).toBe(true);
    expect(useOnboardingStore.getState().record?.status).toBe('completed');
  });

  it('completes without artists when artist search is unavailable', () => {
    ensureOnboardingDecision();
    useOnboardingStore.getState().updateDraft({ username: 'nova', genres: ['Rock'], artists: [] });

    const result = useOnboardingStore.getState().finish();
    expect(result.ok).toBe(true);
    expect(usePersonalizationStore.getState().initialFavoriteArtists).toEqual([]);
    expect(usePersonalizationStore.getState().initialFavoriteGenres).toEqual(['Rock']);
  });

  it('does not erase restored taste seeds with empty picks', () => {
    usePersonalizationStore.getState().completeOnboarding(['Jazz'], ['Miles']);
    useOnboardingStore.setState({
      record: createOnboardingRecord({ draft: { username: 'nova' } }),
    });

    expect(useOnboardingStore.getState().finish().ok).toBe(true);
    expect(usePersonalizationStore.getState().initialFavoriteGenres).toEqual(['Jazz']);
    expect(usePersonalizationStore.getState().initialFavoriteArtists).toEqual(['Miles']);
  });
});

describe('onboarding recommendations', () => {
  it('feeds picks into the taste profile and the local recommendation evidence', () => {
    ensureOnboardingDecision();
    useOnboardingStore
      .getState()
      .updateDraft({ username: 'nova', genres: ['Rock'], artists: ['Artist A'] });
    expect(useOnboardingStore.getState().finish().ok).toBe(true);

    const taste = usePersonalizationStore.getState().getTasteProfile();
    expect(taste.favoriteGenres).toContain('Rock');
    expect(taste.favoriteArtists).toContain('Artist A');

    const evidence = buildLocalEvidence(Date.now());
    expect(evidence.seedGenres).toContain('Rock');
    expect(evidence.seedArtistNames).toContain('Artist A');
  });

  it('lets real listening outgrow the onboarding seeds as data accumulates', () => {
    const now = Date.now();
    const events: ListeningEvent[] = Array.from({ length: 20 }, (_, index): ListeningEvent => ({
      id: `ev-${index}`,
      trackId: `track-${index}`,
      artistName: 'Loved Artist',
      eventType: 'track_completed',
      timestamp: now - index * 1000,
      playbackDurationMs: 180000,
      trackDurationMs: 180000,
      completionRatio: 1,
    }));

    const profile = computeTasteProfile({
      events,
      playStats: {},
      skipStats: {},
      artistPlayStats: {},
      favoriteTracks: [],
      followedArtists: [],
      followedAlbums: [],
      downloadedTracks: [],
      initialFavoriteGenres: ['Rock'],
      initialFavoriteArtists: ['Seed Artist'],
      nowMs: now,
    });

    const loved = profile.topArtists.findIndex((artist) => artist.name === 'Loved Artist');
    const seed = profile.topArtists.findIndex((artist) => artist.name === 'Seed Artist');
    expect(loved).toBeGreaterThanOrEqual(0);
    expect(seed).toBeGreaterThanOrEqual(0);
    expect(loved).toBeLessThan(seed);
  });
});
