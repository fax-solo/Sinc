/**
 * Playback position smoothed between the player's coarse progress ticks.
 *
 * The native player reports position every ~500 ms. This anchors on each
 * report, estimates the actual playback rate from consecutive samples (the
 * player has no speed control, so an implausible jump is a seek and re-anchors
 * at 1x) and clamps the extrapolation so a stalled tick can never overshoot.
 *
 * Explicit seeks are signalled by the progress store's `seekSerial`; a seek,
 * a pause/resume and a track change all re-anchor instead of being mistaken for
 * unusually fast playback. While the screen is unfocused (`enabled` false) the
 * interval and animation frames are torn down.
 *
 * It re-renders only the component that subscribes - the active lyric line -
 * once per tick, never the whole lyrics list.
 */
import { useEffect, useRef, useState } from 'react';
import { usePlayerProgressStore } from '../../../services/player/playerProgressStore';
import { selectCurrentTrack, usePlayerStore } from '../../../services/player/playerStore';
import {
  extrapolatePosition,
  nextPlaybackAnchor,
  type PlaybackAnchor,
} from '../../../services/lyrics/lyricSync';

// 20 fps: smooth enough for per-letter fill without making the active line
// re-render at display refresh rate on low-end devices.
const TICK_MS = 50;

export function useSmoothedPosition(enabled = true): number {
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const seekSerial = usePlayerProgressStore((state) => state.seekSerial);
  const playing = usePlayerStore((state) => state.status === 'playing');
  const trackId = usePlayerStore((state) => selectCurrentTrack(state)?.id ?? '');
  const anchorRef = useRef<PlaybackAnchor>({ positionMs, atMs: 0, rate: 1 });
  const seekRef = useRef(seekSerial);
  const trackRef = useRef(trackId);
  const [display, setDisplay] = useState(positionMs);

  useEffect(() => {
    if (!enabled) return;
    const now = Date.now();
    const seeked = seekSerial !== seekRef.current;
    const switched = trackId !== trackRef.current;
    seekRef.current = seekSerial;
    trackRef.current = trackId;
    // An explicit seek (or a new track) is not playback: drop the old rate and
    // anchor at the authoritative position. `atMs === 0` means no prior anchor.
    const previous = anchorRef.current.atMs === 0 ? null : anchorRef.current;
    anchorRef.current = nextPlaybackAnchor(previous, { positionMs, atMs: now }, seeked || switched);
    // Re-anchoring is the external-clock sync; defer the render to the next
    // frame so it isn't a cascading synchronous setState inside the effect.
    const frame = requestAnimationFrame(() => setDisplay(positionMs));
    return () => cancelAnimationFrame(frame);
  }, [positionMs, seekSerial, trackId, enabled]);

  useEffect(() => {
    if (!playing || !enabled) return;
    // Resume from the latest known position instead of a stale paused anchor.
    const current = usePlayerProgressStore.getState().positionMs;
    anchorRef.current = nextPlaybackAnchor(null, { positionMs: current, atMs: Date.now() });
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
