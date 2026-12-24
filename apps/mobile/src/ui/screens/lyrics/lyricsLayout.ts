/**
 * Pure layout decisions for the lyrics screen.
 *
 * The screen renders two very different compositions from the same state:
 * portrait keeps the familiar stacked player + lyrics, landscape becomes a
 * full-screen two-column cinematic view (player on the left, lyrics on the
 * right). Keeping the numbers here makes rotation behavior testable without a
 * renderer, and guarantees that rotating changes layout only - never playback
 * or the active lyric position.
 */

export type LyricsLayoutMode = 'landscape' | 'portrait';

export interface LyricsLayout {
  mode: LyricsLayoutMode;
  /** Fraction of the width used by the player column (landscape only). */
  playerRatio: number;
  /** Fraction of the width used by the lyrics column (landscape only). */
  lyricsRatio: number;
}

/** Left column is 44%, lyrics 56%, per the cinematic reference. */
export const LANDSCAPE_PLAYER_RATIO = 0.44;
export const LANDSCAPE_LYRICS_RATIO = 0.56;

export function lyricsLayoutFor(width: number, height: number): LyricsLayout {
  const landscape = width > height;
  return {
    mode: landscape ? 'landscape' : 'portrait',
    playerRatio: LANDSCAPE_PLAYER_RATIO,
    lyricsRatio: LANDSCAPE_LYRICS_RATIO,
  };
}

/** Pixel split for the two landscape columns (left player, right lyrics). */
export function landscapeColumns(width: number): { player: number; lyrics: number } {
  const safe = Number.isFinite(width) && width > 0 ? width : 0;
  const player = Math.round(safe * LANDSCAPE_PLAYER_RATIO);
  return { player, lyrics: Math.max(0, Math.round(safe) - player) };
}

/**
 * Where the active line is anchored in the viewport, as a 0..1 fraction from
 * the top. Landscape sits a touch higher so the next lines stay readable;
 * the experimental spotlight is centered.
 */
export function activeLineAnchor(mode: LyricsLayoutMode, experimental = false): number {
  if (experimental) return 0.5;
  return mode === 'landscape' ? 0.45 : 0.42;
}

export interface LyricsTypography {
  /** Font size of the active line before the user's scale. */
  activeBase: number;
  /** Font size of neighbouring lines before the user's scale. */
  rowBase: number;
  /** Extra vertical padding between lines before the user's spacing. */
  lineGap: number;
}

/**
 * Cinematic landscape lyrics must be large enough to feel like the primary
 * content, not a list squeezed next to a cover. Portrait keeps the existing
 * proportions so the established experience is preserved.
 */
export function lyricsTypography(mode: LyricsLayoutMode): LyricsTypography {
  if (mode === 'landscape') {
    return { activeBase: 34, rowBase: 28, lineGap: 10 };
  }
  return { activeBase: 23, rowBase: 23, lineGap: 0 };
}

/** Muted blue-gray used for non-active lines in the cinematic presentation. */
export const CINEMATIC_MUTED = '#8FA3B8';
export const CINEMATIC_ACTIVE = '#FFFFFF';

/**
 * Opacity for a non-active line at a given distance from the active one.
 * Cinematic neighbours stay clearly dimmer than the white active line so the
 * spotlight reads as a single focused lyric rather than a flat wall of text.
 */
export function cinematicFadeFor(distance: number): number {
  const d = Math.abs(distance);
  const base = d === 0 ? 1 : d === 1 ? 0.48 : d === 2 ? 0.32 : d === 3 ? 0.22 : 0.14;
  return distance < 0 ? base * 0.9 : base;
}
