import { beforeEach, describe, expect, it } from 'vitest';
import {
  BACKGROUND_BLUR_RADIUS,
  FONT_SCALE,
  LINE_PADDING,
  artworkFallbackMode,
  backgroundAllowsCanvas,
  useLyricsPreferences,
} from './lyricsPreferences';

beforeEach(() => {
  useLyricsPreferences.getState().reset();
});

describe('lyricsPreferences', () => {
  it('starts with balanced defaults', () => {
    const state = useLyricsPreferences.getState();
    expect(state.fontSize).toBe('normal');
    expect(state.lineSpacing).toBe('normal');
    expect(state.alignment).toBe('auto');
    expect(state.focusMode).toBe(false);
    expect(state.fontFamily).toBe('system');
    expect(state.lyricsStyle).toBe('classic');
    expect(state.wordAnimation).toBe(true);
    expect(state.highlightStyle).toBe('fill');
    expect(state.activeWordIntensity).toBe('medium');
    expect(state.backgroundMode).toBe('auto');
    expect(state.backgroundBlur).toBe('medium');
    expect(state.showTranslation).toBe(true);
    expect(state.showRomanization).toBe(true);
    expect(state.autoScroll).toBe(true);
    expect(state.onlineCanvas).toBe(true);
  });

  it('updates each preference independently', () => {
    const store = useLyricsPreferences.getState();
    store.setFontSize('large');
    store.setLineSpacing('compact');
    store.setAlignment('center');
    store.setFontFamily('serif');
    store.setFocusMode(true);
    store.setLyricsStyle('experimental');
    store.setWordAnimation(false);
    store.setHighlightStyle('glow');
    store.setActiveWordIntensity('strong');
    store.setBackgroundMode('animated');
    store.setBackgroundBlur('strong');
    store.setShowTranslation(false);
    store.setShowRomanization(false);
    store.setAutoScroll(false);
    store.setOnlineCanvas(false);

    const state = useLyricsPreferences.getState();
    expect(state.fontSize).toBe('large');
    expect(state.lineSpacing).toBe('compact');
    expect(state.alignment).toBe('center');
    expect(state.fontFamily).toBe('serif');
    expect(state.focusMode).toBe(true);
    expect(state.lyricsStyle).toBe('experimental');
    expect(state.wordAnimation).toBe(false);
    expect(state.highlightStyle).toBe('glow');
    expect(state.activeWordIntensity).toBe('strong');
    expect(state.backgroundMode).toBe('animated');
    expect(state.backgroundBlur).toBe('strong');
    expect(state.showTranslation).toBe(false);
    expect(state.showRomanization).toBe(false);
    expect(state.autoScroll).toBe(false);
    expect(state.onlineCanvas).toBe(false);
  });

  it('exposes monotonic scale and spacing tables', () => {
    expect(FONT_SCALE.small).toBeLessThan(FONT_SCALE.normal);
    expect(FONT_SCALE.large).toBeGreaterThan(FONT_SCALE.normal);
    expect(LINE_PADDING.compact).toBeLessThan(LINE_PADDING.normal);
    expect(LINE_PADDING.relaxed).toBeGreaterThan(LINE_PADDING.normal);
    expect(BACKGROUND_BLUR_RADIUS.soft).toBeLessThan(BACKGROUND_BLUR_RADIUS.medium);
    expect(BACKGROUND_BLUR_RADIUS.strong).toBeGreaterThan(BACKGROUND_BLUR_RADIUS.medium);
  });

  it('only the Canvas-capable background modes load a Canvas', () => {
    expect(backgroundAllowsCanvas('auto')).toBe(true);
    expect(backgroundAllowsCanvas('canvas')).toBe(true);
    expect(backgroundAllowsCanvas('artwork')).toBe(false);
    expect(backgroundAllowsCanvas('gradient')).toBe(false);
    expect(backgroundAllowsCanvas('solid')).toBe(false);
    expect(backgroundAllowsCanvas('animated')).toBe(false);
    expect(artworkFallbackMode('auto')).toBe('artwork');
    expect(artworkFallbackMode('canvas')).toBe('artwork');
    expect(artworkFallbackMode('animated')).toBe('animated');
  });

  it('resets to defaults', () => {
    useLyricsPreferences.getState().setFontSize('small');
    useLyricsPreferences.getState().setBackgroundMode('solid');
    useLyricsPreferences.getState().setLyricsStyle('experimental');
    useLyricsPreferences.getState().reset();
    expect(useLyricsPreferences.getState().fontSize).toBe('normal');
    expect(useLyricsPreferences.getState().backgroundMode).toBe('auto');
    expect(useLyricsPreferences.getState().lyricsStyle).toBe('classic');
  });
});
