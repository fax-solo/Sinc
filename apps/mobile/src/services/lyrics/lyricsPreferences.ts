/**
 * Lyrics appearance preferences. Persisted locally (never backed up as a
 * secret) and applied live by the lyrics screen.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export type LyricsFontSize = 'small' | 'normal' | 'large';
export type LyricsLineSpacing = 'compact' | 'normal' | 'relaxed';
export type LyricsAlignment = 'auto' | 'left' | 'center';

interface LyricsPreferencesState {
  fontSize: LyricsFontSize;
  lineSpacing: LyricsLineSpacing;
  alignment: LyricsAlignment;
  /** Reduces chrome (time labels, sync row, import affordances). */
  focusMode: boolean;
  setFontSize: (value: LyricsFontSize) => void;
  setLineSpacing: (value: LyricsLineSpacing) => void;
  setAlignment: (value: LyricsAlignment) => void;
  setFocusMode: (value: boolean) => void;
  reset: () => void;
}

export const FONT_SCALE: Record<LyricsFontSize, number> = {
  small: 0.88,
  normal: 1,
  large: 1.16,
};

export const LINE_PADDING: Record<LyricsLineSpacing, number> = {
  compact: 3,
  normal: 7,
  relaxed: 12,
};

const DEFAULTS = {
  fontSize: 'normal' as LyricsFontSize,
  lineSpacing: 'normal' as LyricsLineSpacing,
  alignment: 'auto' as LyricsAlignment,
  focusMode: false,
};

export const useLyricsPreferences = create<LyricsPreferencesState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      setFontSize: (fontSize) => set({ fontSize }),
      setLineSpacing: (lineSpacing) => set({ lineSpacing }),
      setAlignment: (alignment) => set({ alignment }),
      setFocusMode: (focusMode) => set({ focusMode }),
      reset: () => set({ ...DEFAULTS }),
    }),
    {
      name: STORAGE_KEYS.LYRICS_PREFS,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: (state) => ({
        fontSize: state.fontSize,
        lineSpacing: state.lineSpacing,
        alignment: state.alignment,
        focusMode: state.focusMode,
      }),
    }
  )
);
