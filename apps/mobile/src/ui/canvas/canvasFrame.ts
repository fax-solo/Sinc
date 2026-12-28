/**
 * One video file for both directions. Sideways it fills the screen. Upright a
 * full screen would keep a quarter of a wide picture and enlarge it a lot, so it
 * takes the upper part of the page instead: more of the picture, and sharper.
 */
import type { CanvasFrame } from '../../features/display/displayPreferences';
import type { Framing } from '../../services/canvas/canvasChoices';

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
  // A video made for phones fills one. A moving cover (3:4) would lose its sides.
  if (video && video.height >= video.width * 1.5) return null;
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

/**
 * Where a video lies in its box: it covers the box, keeps its own black bars
 * outside, and shows the chosen part. SincCanvasView.kt does the same.
 */
export function placeVideo(
  box: Size,
  video: Size,
  bar: number,
  framing: Framing
): Size & { left: number; top: number } {
  const picture = video.height * (1 - 2 * bar);
  const scale = Math.max(box.width / video.width, box.height / picture) * framing.zoom;
  return {
    width: video.width * scale,
    height: video.height * scale,
    left: -(video.width * scale - box.width) * framing.x,
    top: -video.height * scale * bar - (picture * scale - box.height) * framing.y,
  };
}

/** The framing after the picture was dragged by a finger. */
export function dragFraming(
  from: Framing,
  moved: { x: number; y: number },
  box: Size,
  video: Size
): Framing {
  const placed = placeVideo(box, video, 0, from);
  const along = (at: number, by: number, hidden: number) =>
    hidden < 1 ? at : Math.min(1, Math.max(0, at - by / hidden));
  return {
    ...from,
    x: along(from.x, moved.x, placed.width - box.width),
    y: along(from.y, moved.y, placed.height - box.height),
  };
}
