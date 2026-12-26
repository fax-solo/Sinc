/**
 * One video file for both directions. Sideways it fills the screen. Upright a
 * full screen would keep a quarter of a wide picture and enlarge it a lot, so it
 * takes the upper part of the page instead: more of the picture, and sharper.
 */
import type { CanvasFrame } from '../../features/display/displayPreferences';

interface Size {
  width: number;
  height: number;
}

/** Ends about where the title of the Player begins. */
const UPRIGHT_SHARE = 0.64;
/** Never narrower than three to four, however tall the screen is. */
const MAX_TALL = 1.36;

/** The height of the picture on an upright page, or null when it fills it. */
export function uprightHeight(page: Size, video: Size | null, choice: CanvasFrame): number | null {
  if (choice === 'full' || page.width >= page.height) return null;
  // A video made for phones is upright itself.
  if (video && video.height >= video.width) return null;
  return Math.round(Math.min(page.height * UPRIGHT_SHARE, page.width * MAX_TALL));
}

const DARK = 18;
const MAX_BAR = 0.2;

/**
 * Which part of the height is a black bar, above and below alike. `rows` is the
 * average brightness (0-255) of each row, from top to bottom.
 */
export function barShare(rows: number[]): number {
  const top = rows.findIndex((row) => row > DARK);
  // A dark scene says nothing.
  if (top < 0) return 0;
  const bottom = [...rows].reverse().findIndex((row) => row > DARK);
  return Math.min(top, bottom) / rows.length > MAX_BAR ? 0 : Math.min(top, bottom) / rows.length;
}

/** How much a covering video must grow until its bars lie outside the box. */
export function zoomPastBars(box: Size, video: Size, bar: number): number {
  const cover = (height: number) => Math.max(box.width / video.width, box.height / height);
  return cover(video.height * (1 - 2 * bar)) / cover(video.height);
}
