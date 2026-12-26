/**
 * Playback position smoothed between the player's coarse progress ticks.
 *
 * The native player reports position every ~500 ms. This anchors on each
 * report, estimates the actual playback rate from consecutive samples (the
 * player has no speed control, so an implausible jump is a seek and re-anchors
 * at 1x) and clamps the extrapolation so a stalled tick can never overshoot.
 *
 * The smoothed clock is driven by requestAnimationFrame, not a fixed timer:
 * it updates once per displayed frame, so a 90/120 Hz panel actually gets
 * 90/120 updates per second when the device keeps up. requestAnimationFrame
 * follows Android's current display cadence, so thermal throttling and
 * system refresh-rate limits are respected automatically. With light effects
 * (battery saver, entry-level phones) it updates about 20 times a second.
 *
 * Explicit seeks are signalled by the progress store's `seekSerial`; a seek,
 * a pause/resume and a track change all re-anchor instead of being mistaken for
 * unusually fast playback. The loop stops entirely while the screen is
 * unfocused, the app is backgrounded, or playback is paused.
 *
 * It re-renders only the component that subscribes - the active lyric line -
 * once per frame, never the whole lyrics list.
 */
import { useEffect, useRef, useState } from 'react';
import { usePlayerProgressStore } from '../../../services/player/playerProgressStore';
import { selectCurrentTrack, usePlayerStore } from '../../../services/player/playerStore';
import {
  extrapolatePosition,
  nextPlaybackAnchor,
  type PlaybackAnchor,
} from '../../../services/lyrics/lyricSync';
import { useDevicePerformance } from '../../../services/display/devicePerformance';
import { useLightEffects } from '../../../hooks/useLightEffects';
import { useAppActive } from '../../../hooks/useAppActive';
import { frameIntervalMs, shouldPublishPosition, smoothFrameInterval } from './frameTiming';

/** A little under 50 ms, so the third frame of a 60 Hz panel still counts. */
const LIGHT_INTERVAL_MS = 48;

export function useSmoothedPosition(enabled = true): number {
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const seekSerial = usePlayerProgressStore((state) => state.seekSerial);
  const playing = usePlayerStore((state) => state.status === 'playing');
  const trackId = usePlayerStore((state) => selectCurrentTrack(state)?.id ?? '');
  const appActive = useAppActive();
  const { refreshRate } = useDevicePerformance();
  const constrained = useLightEffects();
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
    if (!enabled || !playing || !appActive) return;
    // Resume from the latest known position instead of a stale paused anchor.
    const current = usePlayerProgressStore.getState().positionMs;
    anchorRef.current = nextPlaybackAnchor(null, { positionMs: current, atMs: Date.now() });

    const targetFrameMs = frameIntervalMs(refreshRate);
    // Every update lays the line's text out again. A slow phone gets a steady
    // 20 a second instead of missing most of 60.
    const minIntervalMs = constrained ? Math.max(targetFrameMs * 2, LIGHT_INTERVAL_MS) : 0;

    let raf = 0;
    let lastPaintAt = 0;
    let lastFrameAt = 0;
    let averageFrameMs = targetFrameMs;
    let frameCount = 0;

    const step = (frameAt: number) => {
      raf = requestAnimationFrame(step);
      if (lastFrameAt > 0) {
        averageFrameMs = smoothFrameInterval(averageFrameMs, frameAt - lastFrameAt);
      }
      lastFrameAt = frameAt;
      if (lastPaintAt > 0 && frameAt - lastPaintAt < minIntervalMs) return;
      const next = Math.round(extrapolatePosition(anchorRef.current, Date.now()));
      lastPaintAt = frameAt;
      setDisplay((previous) => (shouldPublishPosition(previous, next) ? next : previous));

      if (__DEV__) {
        frameCount += 1;
        // Debug-only pacing probe: read it from the JS inspector with
        // `globalThis.__SINC_FRAME_STATS__` while the lyrics screen is open.
        if (frameCount % 60 === 0) {
          (
            globalThis as {
              __SINC_FRAME_STATS__?: {
                averageFrameMs: number;
                targetFrameMs: number;
                refreshRate: number;
                constrained: boolean;
              };
            }
          ).__SINC_FRAME_STATS__ = {
            averageFrameMs: Math.round(averageFrameMs * 10) / 10,
            targetFrameMs: Math.round(targetFrameMs * 10) / 10,
            refreshRate,
            constrained,
          };
        }
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, enabled, appActive, refreshRate, constrained]);

  return playing && enabled && appActive ? display : positionMs;
}
