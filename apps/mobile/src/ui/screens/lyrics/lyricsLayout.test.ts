import { describe, expect, it } from 'vitest';
import {
  CINEMATIC_MUTED,
  LANDSCAPE_LYRICS_RATIO,
  LANDSCAPE_PLAYER_RATIO,
  activeLineAnchor,
  cinematicFadeFor,
  landscapeColumns,
  lyricsLayoutFor,
  lyricsTypography,
} from './lyricsLayout';

describe('lyrics layout', () => {
  it('uses the two-column composition in landscape only', () => {
    const landscape = lyricsLayoutFor(900, 420);
    expect(landscape.mode).toBe('landscape');
    expect(landscape.playerRatio).toBe(LANDSCAPE_PLAYER_RATIO);
    expect(landscape.lyricsRatio).toBe(LANDSCAPE_LYRICS_RATIO);
    expect(landscape.playerRatio + landscape.lyricsRatio).toBeCloseTo(1);

    const portrait = lyricsLayoutFor(420, 900);
    expect(portrait.mode).toBe('portrait');
  });

  it('splits the landscape width without losing a pixel', () => {
    const columns = landscapeColumns(913);
    expect(columns.player + columns.lyrics).toBe(913);
    expect(columns.player / 913).toBeCloseTo(0.44, 2);
    expect(columns.lyrics / 913).toBeCloseTo(0.56, 2);
    // Degenerate widths never produce negative space.
    expect(landscapeColumns(0)).toEqual({ player: 0, lyrics: 0 });
    expect(landscapeColumns(Number.NaN)).toEqual({ player: 0, lyrics: 0 });
  });

  it('is a pure function of the viewport, so rotating changes no playback state', () => {
    // Same inputs -> same layout; the helper holds no state to reset.
    expect(lyricsLayoutFor(800, 400)).toEqual(lyricsLayoutFor(800, 400));
    expect(lyricsLayoutFor(400, 800).mode).toBe('portrait');
  });

  it('makes landscape lyrics larger and anchors the active line higher', () => {
    const landscape = lyricsTypography('landscape');
    const portrait = lyricsTypography('portrait');
    expect(landscape.activeBase).toBeGreaterThan(portrait.activeBase);
    expect(landscape.rowBase).toBeGreaterThan(portrait.rowBase);
    expect(activeLineAnchor('landscape')).toBeCloseTo(0.45);
    expect(activeLineAnchor('portrait')).toBeLessThanOrEqual(0.45);
    expect(activeLineAnchor('landscape', true)).toBe(0.5);
  });

  it('fades neighbours monotonically in the cinematic presentation', () => {
    expect(cinematicFadeFor(0)).toBeGreaterThan(cinematicFadeFor(1));
    expect(cinematicFadeFor(1)).toBeLessThan(0.55);
    expect(cinematicFadeFor(1)).toBeGreaterThan(cinematicFadeFor(2));
    expect(cinematicFadeFor(2)).toBeGreaterThan(cinematicFadeFor(3));
    // Already-sung lines sit slightly further back than upcoming ones.
    expect(cinematicFadeFor(-1)).toBeLessThan(cinematicFadeFor(1));
    expect(CINEMATIC_MUTED).toMatch(/^#/);
  });
});
