/**
 * Frame pacing for the karaoke clock.
 *
 * The lyrics line follows the playback clock on every animation frame so the
 * update rate matches the display (60/90/120 Hz and whatever the system
 * currently allows - requestAnimationFrame follows the current display
 * cadence, including thermal or system-imposed reductions). These helpers
 * never impose a fixed global FPS cap; they only derive pacing thresholds and
 * keep the debug diagnostics honest.
 */

/** Used only as a pacing threshold when the display rate is unknown. */
export const DEFAULT_FRAME_INTERVAL_MS = 1000 / 60;

/** A valid display refresh rate turns into a frame interval; anything else is a fallback. */
export function frameIntervalMs(refreshRate: number): number {
  if (!Number.isFinite(refreshRate) || refreshRate < 1 || refreshRate > 300) {
    return DEFAULT_FRAME_INTERVAL_MS;
  }
  return 1000 / refreshRate;
}

/** Exponential moving average of animation-frame intervals. */
export function smoothFrameInterval(previous: number, sample: number, weight = 0.1): number {
  if (!Number.isFinite(sample) || sample <= 0) return previous;
  if (!Number.isFinite(previous) || previous <= 0) return sample;
  const clampedWeight = Math.min(1, Math.max(0.01, weight));
  return previous * (1 - clampedWeight) + sample * clampedWeight;
}

/** True when a new position is worth a render (integer ms changes only). */
export function shouldPublishPosition(previousMs: number, nextMs: number): boolean {
  if (!Number.isFinite(nextMs)) return false;
  return Math.round(previousMs) !== Math.round(nextMs);
}
