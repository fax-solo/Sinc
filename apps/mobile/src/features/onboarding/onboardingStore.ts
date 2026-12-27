/**
 * First-launch onboarding state.
 *
 * The record is persisted through the shared MMKV storage abstraction (the
 * same one every other Sinc store uses) and is the single source of truth for
 * "has this install seen onboarding?". Profile choices are never duplicated
 * here: the draft is only a staging area and the final values are written
 * through `useProfileStore` and `usePersonalizationStore.completeOnboarding`.
 */
import { create } from 'zustand';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useProfileStore } from '../profile/profileStore';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { listeningJournal } from '../../services/history/listeningJournal';
import {
  MAX_ONBOARDING_ARTISTS,
  MAX_ONBOARDING_GENRES,
  buildProfilePatchFromDraft,
  decideOnboardingEntry,
  establishedUserSignals,
  isOnboardingRecord,
  isProfileConfigured,
  shouldShowOnboarding,
  toggleLimited,
  validateIdentityDraft,
  type InstallSnapshot,
  type OnboardingDraft,
  type OnboardingRecord,
  type OnboardingStep,
} from './onboardingModel';

export interface FinishOnboardingResult {
  ok: boolean;
  error?: string;
}

export interface OnboardingStoreState {
  record: OnboardingRecord | null;
  /**
   * A new account's recovery code while it is on screen. Never stored, and the
   * flow stays open until the person has seen it.
   */
  recoveryCode: string | null;
  setRecoveryCode: (code: string | null) => void;
  setStep: (step: OnboardingStep) => void;
  updateDraft: (patch: Partial<OnboardingDraft>) => void;
  /** Returns true when the selection was rejected by the limit. */
  toggleGenre: (genre: string) => boolean;
  /** Returns true when the selection was rejected by the limit. */
  toggleArtist: (artist: string) => boolean;
  finish: () => FinishOnboardingResult;
  skip: () => void;
  /** Marks a pending flow as done because real data already exists. */
  markCompletedFromExistingData: (reason: string) => void;
}

function readPersistedRecord(): OnboardingRecord | null {
  const raw = storage.getObject<unknown>(STORAGE_KEYS.ONBOARDING);
  return isOnboardingRecord(raw) ? raw : null;
}

function writeRecord(record: OnboardingRecord | null): void {
  if (record) storage.setObject(STORAGE_KEYS.ONBOARDING, record);
  else storage.remove(STORAGE_KEYS.ONBOARDING);
}

function countLibrarySignals(): number {
  const library = useLibraryStore.getState();
  return (
    library.favoriteTracks.length +
    library.recentlyPlayed.length +
    library.followedArtists.length +
    library.followedAlbums.length +
    library.playlists.length +
    library.recentlyPlayedPlaylistIds.length +
    Object.keys(library.playStats).length +
    Object.keys(library.skipStats).length +
    Object.keys(library.artistPlayStats).length +
    Object.keys(library.thumbsUp).length +
    Object.keys(library.thumbsDown).length +
    library.hiddenTrackIds.length +
    library.hiddenArtistNames.length +
    useDownloadsStore.getState().downloads.length
  );
}

/** Reads the live install state the migration rule decides on. */
export function captureInstallSnapshot(): InstallSnapshot {
  const profile = useProfileStore.getState();
  const personalization = usePersonalizationStore.getState();
  return {
    record: storage.getObject<unknown>(STORAGE_KEYS.ONBOARDING),
    personalizationOnboarded: personalization.onboardingCompleted,
    profileUsername: profile.username,
    profileConfigured: isProfileConfigured(profile),
    libraryItemCount: countLibrarySignals(),
    listeningEventCount: personalization.events.length,
    journalRecordCount: listeningJournal.getRecordCount(),
  };
}

/**
 * Runs the migration. Returns null when the existing record stands (nothing to
 * decide) or the decision that was applied.
 */
export function ensureOnboardingDecision(): ReturnType<typeof decideOnboardingEntry> | null {
  const existing = useOnboardingStore.getState().record;
  // Only a flow the app closed by itself is worth another look.
  if (existing && existing.status !== 'legacy' && !existing.legacyReason) return null;

  const decision = decideOnboardingEntry(captureInstallSnapshot());
  if (existing && !decision.persist) return null;
  if (decision.persist) {
    try {
      writeRecord(decision.record);
    } catch {
      // A storage failure must not crash first launch. The flow still runs
      // this session, and finishing it surfaces a recoverable error.
    }
  }
  useOnboardingStore.setState({ record: decision.record });
  return decision;
}

/** Whether anything here comes from a person who already used Sinc. */
export const hasEstablishedData = (): boolean =>
  establishedUserSignals(captureInstallSnapshot()).length > 0;

/** Combines the record with data-driven completion (e.g. a backup restore). */
export function useOnboardingVisible(): boolean {
  const status = useOnboardingStore((state) => state.record?.status ?? null);
  const personalizationDone = usePersonalizationStore((state) => state.onboardingCompleted);
  const showsCode = useOnboardingStore((state) => state.recoveryCode !== null);
  return shouldShowOnboarding(status, personalizationDone && !showsCode);
}

export const useOnboardingStore = create<OnboardingStoreState>((set, get) => {
  const patchRecord = (patch: Partial<OnboardingRecord>): OnboardingRecord | null => {
    const current = get().record;
    if (!current) return null;
    const next: OnboardingRecord = { ...current, ...patch, updatedAt: Date.now() };
    writeRecord(next);
    set({ record: next });
    return next;
  };

  return {
    record: readPersistedRecord(),
    recoveryCode: null,
    setRecoveryCode: (recoveryCode) => set({ recoveryCode }),

    setStep: (step) => {
      const current = get().record;
      if (!current || current.status !== 'pending' || current.step === step) return;
      patchRecord({ step });
    },

    updateDraft: (patch) => {
      const current = get().record;
      if (!current || current.status !== 'pending') return;
      patchRecord({ draft: { ...current.draft, ...patch } });
    },

    toggleGenre: (genre) => {
      const current = get().record;
      if (!current || current.status !== 'pending') return false;
      const result = toggleLimited(current.draft.genres, genre, MAX_ONBOARDING_GENRES);
      if (result.limitReached) return true;
      patchRecord({ draft: { ...current.draft, genres: result.values } });
      return false;
    },

    toggleArtist: (artist) => {
      const current = get().record;
      if (!current || current.status !== 'pending') return false;
      // Providers disagree on casing ("The Weeknd" / "the weeknd"): reuse the
      // already-selected spelling so one artist can never be stored twice.
      const trimmed = artist.trim();
      const existing = current.draft.artists.find(
        (name) => name.toLowerCase() === trimmed.toLowerCase()
      );
      const result = toggleLimited(
        current.draft.artists,
        existing ?? trimmed,
        MAX_ONBOARDING_ARTISTS
      );
      if (result.limitReached) return true;
      patchRecord({ draft: { ...current.draft, artists: result.values } });
      return false;
    },

    finish: () => {
      const current = get().record;
      if (!current || current.status !== 'pending') return { ok: true };

      const errors = validateIdentityDraft(current.draft, {
        currentUsername: useProfileStore.getState().username,
      });
      if (errors.username || errors.displayName) {
        return { ok: false, error: errors.username ?? errors.displayName };
      }

      // 1. Identity through the one profile store (never a second model).
      try {
        useProfileStore.getState().updateProfile(buildProfilePatchFromDraft(current.draft));
      } catch {
        return {
          ok: false,
          error: 'Could not save your profile on this device. Please try again.',
        };
      }

      // 2. Taste seeds through the existing personalization action. Empty
      //    picks never erase preferences that were already restored.
      try {
        const personalization = usePersonalizationStore.getState();
        const genres =
          current.draft.genres.length > 0
            ? current.draft.genres
            : personalization.initialFavoriteGenres;
        const artists =
          current.draft.artists.length > 0
            ? current.draft.artists
            : personalization.initialFavoriteArtists;
        personalization.completeOnboarding(genres, artists);
      } catch {
        return {
          ok: false,
          error: 'Could not save your music preferences. Please try again.',
        };
      }

      // 3. Persist completion so the flow never reopens.
      try {
        patchRecord({ status: 'completed' });
      } catch {
        return { ok: false, error: 'Could not finish setup. Please try again.' };
      }
      return { ok: true };
    },

    skip: () => {
      const current = get().record;
      if (!current || current.status !== 'pending') return;
      try {
        usePersonalizationStore.getState().skipOnboarding();
      } catch {
        // Even if that write fails, the record below still marks the skip.
      }
      try {
        patchRecord({ status: 'skipped' });
      } catch {
        // The pending-record + onboardingCompleted rule resolves it next launch.
      }
    },

    markCompletedFromExistingData: (reason) => {
      const current = get().record;
      if (!current || current.status !== 'pending') return;
      try {
        patchRecord({ status: 'completed', legacyReason: reason });
      } catch {
        // The next launch's migration resolves it from existing data.
      }
    },
  };
});
