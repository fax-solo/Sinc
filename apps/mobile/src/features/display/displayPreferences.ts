/**
 * Display preferences. `system` (the default) never touches the display
 * mode - Sinc follows whatever Android and the user's device settings choose.
 * A numeric value is an explicit opt-in to a refresh rate the panel reports.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { EffectsPreference } from '../../services/display/displayModes';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export type RefreshRatePreference = 'system' | number;

interface DisplayPreferencesState {
  refreshRate: RefreshRatePreference;
  setRefreshRate: (value: RefreshRatePreference) => void;
  effects: EffectsPreference;
  setEffects: (value: EffectsPreference) => void;
}

export const useDisplayPreferences = create<DisplayPreferencesState>()(
  persist(
    (set) => ({
      refreshRate: 'system',
      setRefreshRate: (refreshRate) => set({ refreshRate }),
      effects: 'auto',
      setEffects: (effects) => set({ effects }),
    }),
    {
      name: STORAGE_KEYS.DISPLAY_PREFS,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: (state) => ({ refreshRate: state.refreshRate, effects: state.effects }),
    }
  )
);
