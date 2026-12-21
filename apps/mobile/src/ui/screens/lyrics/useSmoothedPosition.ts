/**
 * Playback position smoothed between the player's coarse progress ticks.
 *
 * The native player reports position every ~500 ms. This anchors on each
 * report, estimates the actual playback rate from consecutive samples (so
 * speed changes and normal playback both extrapolate correctly) and clamps the
 * extrapolation so a stalled tick can never overshoot. A seek is detected as a
 * backwards or oversized jump and snaps immediately.
 *
 * It re-renders only the component that subscribes - the active lyric line -
 * once per tick, never the whole lyrics list.
 */
import { useEffect, useRef, useState } from 'react';
import { usePlayerProgressStore } from '../../../services/player/playerProgressStore';
import { usePlayerStore } from '../../../services/player/playerStore';
import {
  estimatePlaybackRate,
  extrapolatePosition,
  type ProgressSample,
} from '../../../services/lyrics/lyricSync';

const TICK_MS = 100;

interface Anchor extends ProgressSample {
  rate: number;
}

export function useSmoothedPosition(enabled = true): number {
  // While the screen is not focused the selector returns a constant, so
  // progress ticks no longer re-render this component at all.
  const positionMs = usePlayerProgressStore((state) => (enabled ? state.positionMs : 0));
  const playing = usePlayerStore((state) => state.status === 'playing');
  const anchorRef = useRef<Anchor>({ positionMs, atMs: 0, rate: 1 });
  const [display, setDisplay] = useState(positionMs);

  useEffect(() => {
    if (!enabled) return;
    const now = Date.now();
    const previous = anchorRef.current;
    const rate = estimatePlaybackRate(previous, { positionMs, atMs: now });
    anchorRef.current = { positionMs, atMs: now, rate };
    // Re-anchoring is the external-clock sync; defer the render to the next
    // frame so it isn't a cascading synchronous setState inside the effect.
    const frame = requestAnimationFrame(() => setDisplay(positionMs));
    return () => cancelAnimationFrame(frame);
  }, [positionMs, enabled]);

  useEffect(() => {
    if (!playing || !enabled) return;
    // Resume from the latest known position instead of a stale paused anchor.
    const current = usePlayerProgressStore.getState().positionMs;
    anchorRef.current = { positionMs: current, atMs: Date.now(), rate: 1 };
    const frame = requestAnimationFrame(() => setDisplay(current));
    const timer = setInterval(() => {
      setDisplay(extrapolatePosition(anchorRef.current, Date.now()));
    }, TICK_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(timer);
    };
  }, [playing, enabled]);

  return playing && enabled ? display : positionMs;
}
