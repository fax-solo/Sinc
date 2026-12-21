/**
 * Optional lyrics source configuration.
 *
 * AMLL TTML DB is free and on by default. Spicy Lyrics only runs when the user
 * supplies their own API key: it is their credential, stored on this device,
 * and never included in backups.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { storage, STORAGE_KEYS } from '../../utils/storage';

interface LyricsSourcesState {
  /** Query the free AMLL TTML DB by exact platform id. */
  amllEnabled: boolean;
  /** User-provided Spicy Lyrics API key; empty disables the provider. */
  spicyLyricsKey: string;
  setAmllEnabled: (value: boolean) => void;
  setSpicyLyricsKey: (value: string) => void;
  reset: () => void;
}

const DEFAULTS = {
  amllEnabled: true,
  spicyLyricsKey: '',
};

export const useLyricsSources = create<LyricsSourcesState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      setAmllEnabled: (amllEnabled) => set({ amllEnabled }),
      setSpicyLyricsKey: (spicyLyricsKey) => set({ spicyLyricsKey: spicyLyricsKey.trim() }),
      reset: () => set({ ...DEFAULTS }),
    }),
    {
      name: STORAGE_KEYS.LYRICS_SOURCES,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: (state) => ({
        amllEnabled: state.amllEnabled,
        spicyLyricsKey: state.spicyLyricsKey,
      }),
    }
  )
);
