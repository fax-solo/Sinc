/**
 * Display preferences. `system` (the default) never touches the display
 * mode - Sinc follows whatever Android and the user's device settings choose.
 * A numeric value is an explicit opt-in to a refresh rate the panel reports.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { EffectsPreference } from '../../services/display/displayModes';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { setArtworkQuality, type ArtworkQuality } from '../../api/artwork';

export type RefreshRatePreference = 'system' | number;
/** Lines of the video; `auto` lets the phone decide. */
export type CanvasQuality = 'auto' | 480 | 720 | 1080;

/** An upright page shows more of a wide video, or lets it fill the screen. */
export type CanvasFrame = 'wide' | 'full';

/** Seconds before the clip starts over. */
export type CanvasLength = 12 | 20 | 30;

/** What a song shows when it has both. */
export type CanvasFirst = 'video' | 'cover';

/** An entry-level phone has a small screen, and little room for longer clips. */
export function canvasLines(
  quality: CanvasQuality,
  device: { modestDevice: boolean }
): 480 | 720 | 1080 {
  if (quality !== 'auto') return quality;
  return device.modestDevice ? 480 : 1080;
}

interface DisplayPreferencesState {
  refreshRate: RefreshRatePreference;
  setRefreshRate: (value: RefreshRatePreference) => void;
  effects: EffectsPreference;
  setEffects: (value: EffectsPreference) => void;
  artworkQuality: ArtworkQuality;
  setArtworkQuality: (value: ArtworkQuality) => void;
  canvasQuality: CanvasQuality;
  setCanvasQuality: (value: CanvasQuality) => void;
  canvasFrame: CanvasFrame;
  setCanvasFrame: (value: CanvasFrame) => void;
  canvasLength: CanvasLength;
  setCanvasLength: (value: CanvasLength) => void;
  canvasFirst: CanvasFirst;
  setCanvasFirst: (value: CanvasFirst) => void;
}

export const useDisplayPreferences = create<DisplayPreferencesState>()(
  persist(
    (set) => ({
      refreshRate: 'system',
      setRefreshRate: (refreshRate) => set({ refreshRate }),
      effects: 'auto',
      setEffects: (effects) => set({ effects }),
      artworkQuality: 'best',
      setArtworkQuality: (artworkQuality) => {
        setArtworkQuality(artworkQuality);
        set({ artworkQuality });
      },
      canvasQuality: 'auto',
      setCanvasQuality: (canvasQuality) => set({ canvasQuality }),
      canvasFrame: 'wide',
      setCanvasFrame: (canvasFrame) => set({ canvasFrame }),
      canvasLength: 20,
      setCanvasLength: (canvasLength) => set({ canvasLength }),
      canvasFirst: 'video',
      setCanvasFirst: (canvasFirst) => set({ canvasFirst }),
    }),
    {
      name: STORAGE_KEYS.DISPLAY_PREFS,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: (state) => ({
        refreshRate: state.refreshRate,
        effects: state.effects,
        artworkQuality: state.artworkQuality,
        canvasQuality: state.canvasQuality,
        canvasFrame: state.canvasFrame,
        canvasLength: state.canvasLength,
        canvasFirst: state.canvasFirst,
      }),
      onRehydrateStorage: () => (state) => {
        if (state) setArtworkQuality(state.artworkQuality);
      },
    }
  )
);
