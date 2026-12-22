/**
 * Optional lyrics source configuration.
 *
 * AMLL TTML DB is free and on by default.
 *
 * Spicy Lyrics is intentionally absent here. The official API only supports a
 * secret key on a server (`sl_sk_...`) or a client key through its browser SDK
 * (`sl_pk_...`, see https://developers.spicylyrics.org/docs/keys and
 * /docs/sdk). A React Native app is neither a server nor a browser page, so
 * there is no supported credential or authentication method for this client.
 * Sinc therefore never asks for, stores, or sends a Spicy credential. A future
 * server-side integration can keep the secret in server environment
 * configuration and hand back already-resolved lyrics.
 *
 * `revision` is bumped whenever a source setting changes so the lyrics store
 * can re-check cached entries that might now be upgraded.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { storage, STORAGE_KEYS } from '../../utils/storage';

interface LyricsSourcesState {
  /** Query the free AMLL TTML DB by exact platform id. */
  amllEnabled: boolean;
  /** Monotonic revision of the source configuration. */
  revision: number;
  setAmllEnabled: (value: boolean) => void;
  reset: () => void;
}

const DEFAULTS = {
  amllEnabled: true,
  revision: 0,
};

/** Credential-shaped strings that must never survive in persisted settings. */
const CREDENTIAL_PATTERN = /sl_(?:sk|pk)_/i;

/**
 * Removes any Spicy credential written by older Sinc versions.
 *
 * Older builds persisted an API key under `spicyLyricsKey` inside this blob.
 * A secret key on a phone is a leak waiting to happen, so the field is deleted
 * (and, if anything credential-shaped remains, the whole blob is dropped and
 * defaults are used). Returns true when storage changed.
 */
export function purgeLegacySpicyCredentials(): boolean {
  const raw = storage.getString(STORAGE_KEYS.LYRICS_SOURCES);
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    storage.remove(STORAGE_KEYS.LYRICS_SOURCES);
    return true;
  }
  const blob =
    parsed && typeof parsed === 'object' ? (parsed as { state?: Record<string, unknown> }) : null;
  const state = blob?.state;
  if (!state || typeof state !== 'object') {
    if (CREDENTIAL_PATTERN.test(raw) || /spicy(?:Lyrics)?(?:Api)?Key/i.test(raw)) {
      storage.remove(STORAGE_KEYS.LYRICS_SOURCES);
      return true;
    }
    return false;
  }
  let changed = false;
  for (const field of ['spicyLyricsKey', 'spicyKey', 'spicyLyricsApiKey']) {
    if (field in state) {
      delete state[field];
      changed = true;
    }
  }
  if (CREDENTIAL_PATTERN.test(JSON.stringify(state))) {
    // Unknown field holding a key: safer to forget the whole settings blob.
    storage.remove(STORAGE_KEYS.LYRICS_SOURCES);
    return true;
  }
  if (changed) storage.setString(STORAGE_KEYS.LYRICS_SOURCES, JSON.stringify(parsed));
  return changed;
}

// Run once at startup, before the persisted store rehydrates.
purgeLegacySpicyCredentials();

function sanitizePersistedState(value: unknown): Partial<LyricsSourcesState> {
  if (!value || typeof value !== 'object') return {};
  const source = value as Record<string, unknown>;
  // Only allowlisted fields are read; a credential in the blob is ignored even
  // if the purge above has not run yet.
  return {
    amllEnabled: source.amllEnabled !== false,
    revision:
      typeof source.revision === 'number' && Number.isFinite(source.revision)
        ? Math.max(0, Math.floor(source.revision))
        : 0,
  };
}

export const useLyricsSources = create<LyricsSourcesState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      setAmllEnabled: (amllEnabled) =>
        set((state) =>
          state.amllEnabled === amllEnabled ? state : { amllEnabled, revision: state.revision + 1 }
        ),
      reset: () =>
        set((state) => ({ amllEnabled: DEFAULTS.amllEnabled, revision: state.revision + 1 })),
    }),
    {
      name: STORAGE_KEYS.LYRICS_SOURCES,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      merge: (persisted, current) => ({
        ...current,
        ...sanitizePersistedState(persisted),
      }),
      partialize: (state) => ({
        amllEnabled: state.amllEnabled,
        revision: state.revision,
      }),
    }
  )
);
