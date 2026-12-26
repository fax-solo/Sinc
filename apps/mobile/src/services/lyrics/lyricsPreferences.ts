/**
 * Lyrics appearance preferences. Persisted locally (never backed up as a
 * secret) and applied live by the lyrics screen.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { Platform } from 'react-native';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export type LyricsFontSize = 'small' | 'normal' | 'large';
export type LyricsLineSpacing = 'compact' | 'normal' | 'relaxed';
export type LyricsAlignment = 'auto' | 'left' | 'center';
export type LyricsFontFamily = 'system' | 'serif' | 'mono';
export type LyricsHighlightStyle = 'fill' | 'glow';
export type LyricsWordIntensity = 'soft' | 'medium' | 'strong';
/**
 * Background treatment. `auto` prefers an available Canvas and falls back to
 * artwork; `canvas` keeps that preference explicit; the other modes are the
 * pre-existing artwork/gradient/solid/animated treatments and never load
 * Canvas.
 */
export type LyricsBackgroundMode =
  'auto' | 'canvas' | 'artwork' | 'gradient' | 'solid' | 'animated';
export type LyricsBackgroundBlur = 'soft' | 'medium' | 'strong';
export type LyricsStyle = 'classic' | 'experimental';

interface LyricsPreferencesState {
  fontSize: LyricsFontSize;
  lineSpacing: LyricsLineSpacing;
  alignment: LyricsAlignment;
  fontFamily: LyricsFontFamily;
  /** Reduces chrome (time labels, sync row, import affordances). */
  focusMode: boolean;
  /** Classic Sinc lyrics, or the Spicy-inspired experimental layout. */
  lyricsStyle: LyricsStyle;
  /** Continuously fill the current word/syllable as it is sung. */
  wordAnimation: boolean;
  highlightStyle: LyricsHighlightStyle;
  activeWordIntensity: LyricsWordIntensity;
  backgroundMode: LyricsBackgroundMode;
  backgroundBlur: LyricsBackgroundBlur;
  showTranslation: boolean;
  showRomanization: boolean;
  /** Follow the active line; manual scrolling pauses it temporarily. */
  autoScroll: boolean;
  /** May stream an authorized Canvas while online (never un-authorized media). */
  onlineCanvas: boolean;
  /** Fill the Player with the Canvas; off keeps the cover. */
  playerCanvas: boolean;
  setFontSize: (value: LyricsFontSize) => void;
  setLineSpacing: (value: LyricsLineSpacing) => void;
  setAlignment: (value: LyricsAlignment) => void;
  setFontFamily: (value: LyricsFontFamily) => void;
  setFocusMode: (value: boolean) => void;
  setLyricsStyle: (value: LyricsStyle) => void;
  setWordAnimation: (value: boolean) => void;
  setHighlightStyle: (value: LyricsHighlightStyle) => void;
  setActiveWordIntensity: (value: LyricsWordIntensity) => void;
  setBackgroundMode: (value: LyricsBackgroundMode) => void;
  setBackgroundBlur: (value: LyricsBackgroundBlur) => void;
  setShowTranslation: (value: boolean) => void;
  setShowRomanization: (value: boolean) => void;
  setAutoScroll: (value: boolean) => void;
  setOnlineCanvas: (value: boolean) => void;
  setPlayerCanvas: (value: boolean) => void;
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

/** Font family per platform; undefined keeps the app's default. */
export const FONT_FAMILY: Record<LyricsFontFamily, string | undefined> = {
  system: undefined,
  serif: Platform.OS === 'ios' ? 'Georgia' : 'serif',
  mono: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
};

export const BACKGROUND_BLUR_RADIUS: Record<LyricsBackgroundBlur, number> = {
  soft: 16,
  medium: 34,
  strong: 56,
};

/** True when the selected mode wants a Canvas before the artwork fallback. */
export function backgroundAllowsCanvas(mode: LyricsBackgroundMode): boolean {
  return mode === 'auto' || mode === 'canvas';
}

/** The artwork treatment used underneath/after a Canvas attempt. */
export function artworkFallbackMode(mode: LyricsBackgroundMode): LyricsBackgroundMode {
  return backgroundAllowsCanvas(mode) ? 'artwork' : mode;
}

const DEFAULTS = {
  fontSize: 'normal' as LyricsFontSize,
  lineSpacing: 'normal' as LyricsLineSpacing,
  alignment: 'auto' as LyricsAlignment,
  fontFamily: 'system' as LyricsFontFamily,
  focusMode: false,
  lyricsStyle: 'classic' as LyricsStyle,
  wordAnimation: true,
  highlightStyle: 'fill' as LyricsHighlightStyle,
  activeWordIntensity: 'medium' as LyricsWordIntensity,
  backgroundMode: 'auto' as LyricsBackgroundMode,
  backgroundBlur: 'medium' as LyricsBackgroundBlur,
  showTranslation: true,
  showRomanization: true,
  autoScroll: true,
  onlineCanvas: true,
  playerCanvas: true,
};

export const useLyricsPreferences = create<LyricsPreferencesState>()(
  persist(
    (set) => ({
      ...DEFAULTS,
      setFontSize: (fontSize) => set({ fontSize }),
      setLineSpacing: (lineSpacing) => set({ lineSpacing }),
      setAlignment: (alignment) => set({ alignment }),
      setFontFamily: (fontFamily) => set({ fontFamily }),
      setFocusMode: (focusMode) => set({ focusMode }),
      setLyricsStyle: (lyricsStyle) => set({ lyricsStyle }),
      setWordAnimation: (wordAnimation) => set({ wordAnimation }),
      setHighlightStyle: (highlightStyle) => set({ highlightStyle }),
      setActiveWordIntensity: (activeWordIntensity) => set({ activeWordIntensity }),
      setBackgroundMode: (backgroundMode) => set({ backgroundMode }),
      setBackgroundBlur: (backgroundBlur) => set({ backgroundBlur }),
      setShowTranslation: (showTranslation) => set({ showTranslation }),
      setShowRomanization: (showRomanization) => set({ showRomanization }),
      setAutoScroll: (autoScroll) => set({ autoScroll }),
      setOnlineCanvas: (onlineCanvas) => set({ onlineCanvas }),
      setPlayerCanvas: (playerCanvas) => set({ playerCanvas }),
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
        fontFamily: state.fontFamily,
        focusMode: state.focusMode,
        lyricsStyle: state.lyricsStyle,
        wordAnimation: state.wordAnimation,
        highlightStyle: state.highlightStyle,
        activeWordIntensity: state.activeWordIntensity,
        backgroundMode: state.backgroundMode,
        backgroundBlur: state.backgroundBlur,
        showTranslation: state.showTranslation,
        showRomanization: state.showRomanization,
        autoScroll: state.autoScroll,
        onlineCanvas: state.onlineCanvas,
        playerCanvas: state.playerCanvas,
      }),
    }
  )
);
