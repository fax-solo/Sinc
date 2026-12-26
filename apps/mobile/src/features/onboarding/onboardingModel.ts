/**
 * Pure first-launch onboarding model: record schema, selection limits,
 * identity validation and the deterministic install-migration decision.
 *
 * Everything here is side-effect free so the migration rules can be unit
 * tested in Node without React Native, storage or providers.
 */
import {
  AVATAR_PRESETS,
  DEFAULT_PROFILE,
  validateProfileDraft,
  type UserProfileData,
} from '../profile/profileStore';

export const ONBOARDING_RECORD_VERSION = 1;

/** Upper bounds keep the cold-start preference lists focused. */
export const MAX_ONBOARDING_GENRES = 5;
export const MAX_ONBOARDING_ARTISTS = 10;

export const ONBOARDING_STEPS = ['welcome', 'identity', 'genres', 'artists', 'finish'] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * `pending` is the only status that can show the flow. `completed` and
 * `skipped` are explicit user outcomes; `legacy` marks an installation that
 * already had data before this onboarding existed.
 */
export type OnboardingStatus = 'pending' | 'completed' | 'skipped' | 'legacy';

export interface OnboardingDraft {
  username: string;
  displayName: string;
  avatarId: string;
  customAvatarUri?: string;
  genres: string[];
  artists: string[];
}

export interface OnboardingRecord {
  version: typeof ONBOARDING_RECORD_VERSION;
  status: OnboardingStatus;
  step: OnboardingStep;
  draft: OnboardingDraft;
  updatedAt: number;
  /** Human-readable signals for why an existing install was marked legacy. */
  legacyReason?: string;
}

export function emptyOnboardingDraft(): OnboardingDraft {
  return {
    username: '',
    displayName: '',
    avatarId: AVATAR_PRESETS[0].id,
    customAvatarUri: undefined,
    genres: [],
    artists: [],
  };
}

export function createOnboardingRecord(
  overrides: {
    status?: OnboardingStatus;
    step?: OnboardingStep;
    draft?: Partial<OnboardingDraft>;
    updatedAt?: number;
    legacyReason?: string;
  } = {}
): OnboardingRecord {
  const record: OnboardingRecord = {
    version: ONBOARDING_RECORD_VERSION,
    status: overrides.status ?? 'pending',
    step: overrides.step ?? 'welcome',
    draft: { ...emptyOnboardingDraft(), ...overrides.draft },
    updatedAt: overrides.updatedAt ?? Date.now(),
  };
  if (overrides.legacyReason) record.legacyReason = overrides.legacyReason;
  return record;
}

const STATUS_SET: ReadonlySet<string> = new Set<OnboardingStatus>([
  'pending',
  'completed',
  'skipped',
  'legacy',
]);
const STEP_SET: ReadonlySet<string> = new Set<string>(ONBOARDING_STEPS);

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Strict shape check so a corrupted or older record is never half-applied. */
export function isOnboardingRecord(value: unknown): value is OnboardingRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<OnboardingRecord>;
  if (record.version !== ONBOARDING_RECORD_VERSION) return false;
  if (typeof record.status !== 'string' || !STATUS_SET.has(record.status)) return false;
  if (typeof record.step !== 'string' || !STEP_SET.has(record.step)) return false;
  const draft = record.draft;
  if (!draft || typeof draft !== 'object') return false;
  return (
    typeof draft.username === 'string' &&
    typeof draft.displayName === 'string' &&
    typeof draft.avatarId === 'string' &&
    (draft.customAvatarUri === undefined || typeof draft.customAvatarUri === 'string') &&
    isStringArray(draft.genres) &&
    isStringArray(draft.artists)
  );
}

export function stepIndex(step: OnboardingStep): number {
  return ONBOARDING_STEPS.indexOf(step);
}

/** True when the person has not entered anything yet. */
export function isOnboardingDraftEmpty(draft: OnboardingDraft): boolean {
  return (
    !draft.username.trim() &&
    !draft.displayName.trim() &&
    draft.avatarId === AVATAR_PRESETS[0].id &&
    !draft.customAvatarUri?.trim() &&
    draft.genres.length === 0 &&
    draft.artists.length === 0
  );
}

export interface LimitedToggleResult {
  values: string[];
  /** True when the value was rejected because the list is already full. */
  limitReached: boolean;
}

/** Adds/removes a value while enforcing a maximum list size. */
export function toggleLimited(
  values: readonly string[],
  value: string,
  limit: number
): LimitedToggleResult {
  const trimmed = value.trim();
  if (!trimmed) return { values: [...values], limitReached: false };
  if (values.includes(trimmed)) {
    return { values: values.filter((item) => item !== trimmed), limitReached: false };
  }
  if (values.length >= limit) {
    return { values: [...values], limitReached: true };
  }
  return { values: [...values, trimmed], limitReached: false };
}

export interface IdentityDraftErrors {
  username?: string;
  displayName?: string;
}

/**
 * Reuses the profile screen's validation rules verbatim (length, allowed
 * characters, legacy unchanged handle) so onboarding can never accept a
 * handle that Edit Profile would reject. Purely local: no availability call.
 */
export function validateIdentityDraft(
  draft: Pick<OnboardingDraft, 'username' | 'displayName'>,
  options: { currentUsername?: string } = {}
): IdentityDraftErrors {
  const errors = validateProfileDraft(
    { username: draft.username, displayName: draft.displayName, bio: '' },
    options
  );
  const result: IdentityDraftErrors = {};
  if (errors.username) result.username = errors.username;
  if (errors.displayName) result.displayName = errors.displayName;
  return result;
}

/** The profile fields onboarding owns; everything else is left untouched. */
export function buildProfilePatchFromDraft(draft: OnboardingDraft): Partial<UserProfileData> {
  return {
    username: draft.username.trim(),
    displayName: draft.displayName.trim(),
    avatarId: draft.avatarId,
    // Explicit undefined clears a previous custom photo when a preset was
    // chosen, so the saved profile always matches the finish preview.
    customAvatarUri: draft.customAvatarUri?.trim() || undefined,
  };
}

/**
 * Whether the profile carries any real user choice. `lastActiveDate` is
 * deliberately ignored: it is a timestamp written by the app, not a choice.
 * Mirrors the freshness notion used by the first-launch restore flow.
 */
export function isProfileConfigured(
  profile: Pick<UserProfileData, Exclude<keyof UserProfileData, 'lastActiveDate' | 'streakDays'>>
): boolean {
  return (
    profile.username !== DEFAULT_PROFILE.username ||
    profile.displayName !== DEFAULT_PROFILE.displayName ||
    profile.bio !== DEFAULT_PROFILE.bio ||
    profile.avatarId !== DEFAULT_PROFILE.avatarId ||
    Boolean(profile.customAvatarUri) ||
    profile.badge !== DEFAULT_PROFILE.badge ||
    profile.theme !== DEFAULT_PROFILE.theme ||
    profile.accentColor !== DEFAULT_PROFILE.accentColor ||
    profile.dynamicColor !== DEFAULT_PROFILE.dynamicColor ||
    profile.reduceMotion !== DEFAULT_PROFILE.reduceMotion ||
    profile.textSize !== DEFAULT_PROFILE.textSize ||
    profile.downloadQuality !== DEFAULT_PROFILE.downloadQuality ||
    profile.downloadOnWifiOnly !== DEFAULT_PROFILE.downloadOnWifiOnly ||
    profile.autoDownload !== DEFAULT_PROFILE.autoDownload ||
    profile.downloadFolder !== DEFAULT_PROFILE.downloadFolder ||
    profile.autoplaySimilar !== DEFAULT_PROFILE.autoplaySimilar
  );
}

/** Everything the migration rule is allowed to look at. */
export interface InstallSnapshot {
  /** Whatever was persisted under the onboarding storage key. */
  record: unknown;
  /** The old taste picker finished (personalization onboarding state). */
  personalizationOnboarded: boolean;
  /** A handle is already saved on device. */
  profileUsername: string;
  /** Any profile field differs from its default. */
  profileConfigured: boolean;
  /** Count of real library signals (likes, history, playlists, follows...). */
  libraryItemCount: number;
  listeningEventCount: number;
  journalRecordCount: number;
  /**
   * Sinc storage keys written by earlier sessions. The telemetry install
   * ledger is excluded by the caller because it is written on every launch,
   * including a genuinely fresh one.
   */
  persistedKeys: readonly string[];
  /**
   * When the install ledger was first created. It is written on every launch,
   * so its mere presence proves nothing - but an entry created well before
   * this launch proves the app ran here before (an app update).
   */
  installLedgerCreatedAt?: number | null;
}

export type OnboardingEntryReason =
  'fresh-install' | 'legacy-install' | 'resume' | 'already-completed';

/**
 * Whether the flow may cover the app right now. Restored/old data completes
 * onboarding even if the stored record still says pending.
 */
export function shouldShowOnboarding(
  status: OnboardingStatus | null,
  personalizationOnboarded: boolean
): boolean {
  return status === 'pending' && !personalizationOnboarded;
}

export interface OnboardingEntryDecision {
  show: boolean;
  reason: OnboardingEntryReason;
  record: OnboardingRecord;
  /** The record must be written back to storage. */
  persist: boolean;
  legacySignals: string[];
}

/**
 * Signals that can only come from a person who already used the app (or from
 * restored data). Deliberately excludes storage keys: caches and update
 * bookkeeping are written in the background and must not decide identity.
 */
function establishedUserSignals(snapshot: InstallSnapshot): string[] {
  const signals: string[] = [];
  if (snapshot.personalizationOnboarded) signals.push('personalization-onboarded');
  if (snapshot.profileUsername.trim()) signals.push('username');
  if (snapshot.profileConfigured) signals.push('profile-configured');
  if (snapshot.libraryItemCount > 0) signals.push('library');
  if (snapshot.listeningEventCount > 0) signals.push('listening-events');
  if (snapshot.journalRecordCount > 0) signals.push('journal');
  return signals;
}

/**
 * Tolerance for "the ledger was created by this launch". Slow low-end devices
 * can take a while to boot, and a clock skew must not mark a fresh install as
 * legacy; an update is always much older than a minute.
 */
const INSTALL_LEDGER_LAUNCH_TOLERANCE_MS = 60_000;

/** All existing-install signals, including persisted storage keys. */
export function collectLegacySignals(snapshot: InstallSnapshot, now = Date.now()): string[] {
  const signals = establishedUserSignals(snapshot);
  if (snapshot.persistedKeys.length > 0) signals.push('persisted-data');
  if (
    snapshot.installLedgerCreatedAt != null &&
    snapshot.installLedgerCreatedAt < now - INSTALL_LEDGER_LAUNCH_TOLERANCE_MS
  ) {
    signals.push('previous-install');
  }
  return signals;
}

/**
 * Deterministic first-launch decision:
 *
 * 1. A stored record always wins: completed/skipped/legacy never re-open the
 *    flow, a pending one resumes exactly where it stopped.
 * 2. Without a record, ANY established user data means this is an existing
 *    installation (an app update, a reinstall with restored data, or a
 *    partially configured profile) and it is marked legacy instead of being
 *    forced through onboarding.
 * 3. Only a genuinely empty install starts the flow.
 */
export function decideOnboardingEntry(
  snapshot: InstallSnapshot,
  now = Date.now()
): OnboardingEntryDecision {
  const stored = isOnboardingRecord(snapshot.record) ? snapshot.record : null;

  if (stored) {
    if (stored.status !== 'pending') {
      return {
        show: false,
        reason: 'already-completed',
        record: stored,
        persist: false,
        legacySignals: [],
      };
    }
    // An untouched pending record plus existing data means data was restored
    // (or the install was already established): let the person in. A pending
    // record WITH a draft is someone actively onboarding - resume it.
    const restoredSignals = establishedUserSignals(snapshot);
    if (isOnboardingDraftEmpty(stored.draft) && restoredSignals.length > 0) {
      const record: OnboardingRecord = {
        ...stored,
        status: 'legacy',
        updatedAt: now,
        legacyReason: restoredSignals.join(','),
      };
      return {
        show: false,
        reason: 'legacy-install',
        record,
        persist: true,
        legacySignals: restoredSignals,
      };
    }
    return {
      show: true,
      reason: 'resume',
      record: stored,
      persist: false,
      legacySignals: restoredSignals,
    };
  }

  const legacySignals = collectLegacySignals(snapshot, now);
  if (legacySignals.length > 0) {
    return {
      show: false,
      reason: 'legacy-install',
      record: createOnboardingRecord({
        status: 'legacy',
        updatedAt: now,
        legacyReason: legacySignals.join(','),
      }),
      persist: true,
      legacySignals,
    };
  }

  return {
    show: true,
    reason: 'fresh-install',
    record: createOnboardingRecord({ updatedAt: now }),
    persist: true,
    legacySignals: [],
  };
}
