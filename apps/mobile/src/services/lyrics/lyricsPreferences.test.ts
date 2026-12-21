import { beforeEach, describe, expect, it } from 'vitest';
import { FONT_SCALE, LINE_PADDING, useLyricsPreferences } from './lyricsPreferences';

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
  });

  it('updates each preference independently', () => {
    const store = useLyricsPreferences.getState();
    store.setFontSize('large');
    store.setLineSpacing('compact');
    store.setAlignment('center');
    store.setFocusMode(true);

    const state = useLyricsPreferences.getState();
    expect(state.fontSize).toBe('large');
    expect(state.lineSpacing).toBe('compact');
    expect(state.alignment).toBe('center');
    expect(state.focusMode).toBe(true);
  });

  it('exposes monotonic scale and spacing tables', () => {
    expect(FONT_SCALE.small).toBeLessThan(FONT_SCALE.normal);
    expect(FONT_SCALE.large).toBeGreaterThan(FONT_SCALE.normal);
    expect(LINE_PADDING.compact).toBeLessThan(LINE_PADDING.normal);
    expect(LINE_PADDING.relaxed).toBeGreaterThan(LINE_PADDING.normal);
  });

  it('resets to defaults', () => {
    useLyricsPreferences.getState().setFontSize('small');
    useLyricsPreferences.getState().reset();
    expect(useLyricsPreferences.getState().fontSize).toBe('normal');
  });
});
