import { describe, expect, it } from 'vitest';
import {
  MAX_ONBOARDING_ARTISTS,
  MAX_ONBOARDING_GENRES,
  ONBOARDING_STEPS,
  ONBOARDING_RECORD_VERSION,
  createOnboardingRecord,
  decideOnboardingEntry,
  emptyOnboardingDraft,
  isOnboardingRecord,
  shouldShowOnboarding,
  stepIndex,
  toggleLimited,
  validateIdentityDraft,
  type InstallSnapshot,
} from './onboardingModel';

function freshSnapshot(overrides: Partial<InstallSnapshot> = {}): InstallSnapshot {
  return {
    record: null,
    personalizationOnboarded: false,
    profileUsername: '',
    profileConfigured: false,
    libraryItemCount: 0,
    listeningEventCount: 0,
    journalRecordCount: 0,
    persistedKeys: [],
    ...overrides,
  };
}

describe('decideOnboardingEntry', () => {
  it('shows onboarding for a genuinely fresh installation', () => {
    const decision = decideOnboardingEntry(freshSnapshot(), 1000);
    expect(decision.show).toBe(true);
    expect(decision.reason).toBe('fresh-install');
    expect(decision.persist).toBe(true);
    expect(decision.record.status).toBe('pending');
    expect(decision.record.step).toBe('welcome');
    expect(decision.record.updatedAt).toBe(1000);
  });

  it('bypasses onboarding for an existing installation with library data', () => {
    const decision = decideOnboardingEntry(freshSnapshot({ libraryItemCount: 3 }), 1000);
    expect(decision.show).toBe(false);
    expect(decision.reason).toBe('legacy-install');
    expect(decision.record.status).toBe('legacy');
    expect(decision.legacySignals).toContain('library');
    expect(decision.record.legacyReason).toContain('library');
  });

  it('does not mistake a partially configured profile with an empty username for a new install', () => {
    const decision = decideOnboardingEntry(
      freshSnapshot({ profileConfigured: true, profileUsername: '' }),
      1000
    );
    expect(decision.show).toBe(false);
    expect(decision.record.status).toBe('legacy');
    expect(decision.legacySignals).toContain('profile-configured');
  });

  it('treats an existing username as an existing installation', () => {
    const decision = decideOnboardingEntry(freshSnapshot({ profileUsername: 'nova' }), 1000);
    expect(decision.show).toBe(false);
    expect(decision.legacySignals).toContain('username');
  });

  it('treats persisted app data (even without a profile) as an existing installation', () => {
    const decision = decideOnboardingEntry(
      freshSnapshot({ persistedKeys: ['sinc.library'] }),
      1000
    );
    expect(decision.show).toBe(false);
    expect(decision.legacySignals).toContain('persisted-data');
  });

  it('treats an app update as existing even when no other key was written', () => {
    const now = 1_000_000_000;
    const decision = decideOnboardingEntry(
      freshSnapshot({ installLedgerCreatedAt: now - 120_000 }),
      now
    );
    expect(decision.show).toBe(false);
    expect(decision.legacySignals).toContain('previous-install');
  });

  it('does not treat the install ledger written by this launch as a previous install', () => {
    const now = 1_000_000_000;
    const decision = decideOnboardingEntry(
      freshSnapshot({ installLedgerCreatedAt: now - 2_000 }),
      now
    );
    expect(decision.show).toBe(true);
    expect(decision.reason).toBe('fresh-install');
  });

  it('never treats an install with completed personalization as fresh', () => {
    const decision = decideOnboardingEntry(freshSnapshot({ personalizationOnboarded: true }), 1000);
    expect(decision.show).toBe(false);
    expect(decision.legacySignals).toContain('personalization-onboarded');
  });

  it('resumes an interrupted onboarding with its saved step and draft', () => {
    const record = createOnboardingRecord({
      step: 'genres',
      draft: { username: 'nova', genres: ['Rock', 'Jazz'] },
      updatedAt: 10,
    });
    const decision = decideOnboardingEntry(freshSnapshot({ record }), 2000);
    expect(decision.show).toBe(true);
    expect(decision.reason).toBe('resume');
    expect(decision.persist).toBe(false);
    expect(decision.record.step).toBe('genres');
    expect(decision.record.draft.genres).toEqual(['Rock', 'Jazz']);
    expect(decision.record.updatedAt).toBe(10);
  });

  it('keeps an active draft even when other data exists', () => {
    const record = createOnboardingRecord({ step: 'artists', draft: { username: 'nova' } });
    const decision = decideOnboardingEntry(
      freshSnapshot({ record, libraryItemCount: 4, personalizationOnboarded: true }),
      2000
    );
    expect(decision.show).toBe(true);
    expect(decision.reason).toBe('resume');
  });

  it('lets restored data win over an untouched pending flow', () => {
    const record = createOnboardingRecord();
    const decision = decideOnboardingEntry(
      freshSnapshot({ record, personalizationOnboarded: true }),
      2000
    );
    expect(decision.show).toBe(false);
    expect(decision.persist).toBe(true);
    expect(decision.record.status).toBe('legacy');
    expect(decision.record.draft.username).toBe('');
  });

  it('never reopens onboarding after completion or skip', () => {
    for (const status of ['completed', 'skipped', 'legacy'] as const) {
      const record = createOnboardingRecord({ status });
      const decision = decideOnboardingEntry(
        freshSnapshot({ record, personalizationOnboarded: true }),
        2000
      );
      expect(decision.show).toBe(false);
      expect(decision.reason).toBe('already-completed');
      expect(decision.persist).toBe(false);
      expect(decision.record.status).toBe(status);
    }
  });

  it('ignores a corrupted record and falls back to the migration rule', () => {
    const decision = decideOnboardingEntry(freshSnapshot({ record: { version: 99 } }), 1000);
    expect(decision.show).toBe(true);
    expect(decision.reason).toBe('fresh-install');
  });
});

describe('shouldShowOnboarding', () => {
  it('only covers the app for a pending flow without completed personalization', () => {
    expect(shouldShowOnboarding('pending', false)).toBe(true);
    expect(shouldShowOnboarding('pending', true)).toBe(false);
    expect(shouldShowOnboarding('completed', false)).toBe(false);
    expect(shouldShowOnboarding('skipped', false)).toBe(false);
    expect(shouldShowOnboarding('legacy', false)).toBe(false);
    expect(shouldShowOnboarding(null, false)).toBe(false);
  });
});

describe('toggleLimited', () => {
  it('allows multiple selections up to the limit', () => {
    let values: string[] = [];
    for (const genre of ['Pop', 'Rock', 'Jazz']) {
      const result = toggleLimited(values, genre, MAX_ONBOARDING_GENRES);
      expect(result.limitReached).toBe(false);
      values = result.values;
    }
    expect(values).toEqual(['Pop', 'Rock', 'Jazz']);
  });

  it('rejects a new selection once the limit is reached', () => {
    const full = ['Pop', 'Rock', 'Jazz', 'Metal', 'Folk'];
    expect(full).toHaveLength(MAX_ONBOARDING_GENRES);
    const result = toggleLimited(full, 'Latin', MAX_ONBOARDING_GENRES);
    expect(result.limitReached).toBe(true);
    expect(result.values).toEqual(full);
  });

  it('still deselects an existing value at the limit', () => {
    const full = ['Pop', 'Rock', 'Jazz', 'Metal', 'Folk'];
    const result = toggleLimited(full, 'Rock', MAX_ONBOARDING_GENRES);
    expect(result.limitReached).toBe(false);
    expect(result.values).toEqual(['Pop', 'Jazz', 'Metal', 'Folk']);
  });

  it('supports multiple artist selections with their own limit', () => {
    let values: string[] = [];
    for (let index = 0; index < MAX_ONBOARDING_ARTISTS; index += 1) {
      values = toggleLimited(values, `Artist ${index}`, MAX_ONBOARDING_ARTISTS).values;
    }
    expect(values).toHaveLength(MAX_ONBOARDING_ARTISTS);
    const rejected = toggleLimited(values, 'One more', MAX_ONBOARDING_ARTISTS);
    expect(rejected.limitReached).toBe(true);
    expect(rejected.values).toHaveLength(MAX_ONBOARDING_ARTISTS);
  });

  it('ignores blank values and trims whitespace', () => {
    expect(toggleLimited([], '  ', 5).values).toEqual([]);
    expect(toggleLimited([], '  Rock  ', 5).values).toEqual(['Rock']);
  });
});

describe('validateIdentityDraft', () => {
  it('requires a username', () => {
    expect(validateIdentityDraft({ username: '', displayName: '' }).username).toBe(
      'Choose a username.'
    );
  });

  it('rejects too-short usernames', () => {
    expect(validateIdentityDraft({ username: 'ab', displayName: '' }).username).toMatch(
      /at least 3/
    );
  });

  it('rejects characters outside letters, numbers and underscores', () => {
    expect(validateIdentityDraft({ username: 'nova star', displayName: '' }).username).toMatch(
      /letters, numbers and underscores/
    );
  });

  it('accepts a valid handle with optional display name', () => {
    expect(validateIdentityDraft({ username: '@nova_1', displayName: 'Nova' })).toEqual({});
  });

  it('rejects an over-long display name', () => {
    const errors = validateIdentityDraft({ username: 'nova', displayName: 'x'.repeat(41) });
    expect(errors.displayName).toMatch(/at most 40/);
  });
});

describe('record helpers', () => {
  it('validates only well-formed v1 records', () => {
    const record = createOnboardingRecord();
    expect(isOnboardingRecord(record)).toBe(true);
    expect(isOnboardingRecord({ ...record, version: ONBOARDING_RECORD_VERSION + 1 })).toBe(false);
    expect(isOnboardingRecord({ ...record, step: 'nope' })).toBe(false);
    expect(isOnboardingRecord({ ...record, draft: { ...record.draft, genres: [1] } })).toBe(false);
    expect(isOnboardingRecord(null)).toBe(false);
  });

  it('maps steps to their order', () => {
    expect(stepIndex('welcome')).toBe(0);
    expect(stepIndex('finish')).toBe(ONBOARDING_STEPS.length - 1);
  });

  it('starts with an honest empty draft', () => {
    const draft = emptyOnboardingDraft();
    expect(draft.username).toBe('');
    expect(draft.genres).toEqual([]);
    expect(draft.artists).toEqual([]);
    expect(draft.customAvatarUri).toBeUndefined();
  });
});
