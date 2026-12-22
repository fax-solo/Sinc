/**
 * Transient playback progress. Kept separate from the persisted player store so
 * the 500ms native progress ticks never trigger a queue persist (JSON.stringify
 * + MMKV write on every set). Subscribers are limited to the seek bar and the
 * lyrics screen.
 *
 * `seekSerial` increments on every explicit seek (and on reset for a track
 * change), so consumers that smooth between ticks can drop their extrapolation
 * anchor instead of mistaking a jump for fast playback.
 */
import { create } from 'zustand';

interface PlayerProgressState {
  positionMs: number;
  durationMs: number;
  /** Monotonic counter bumped by seekTo/reset, never by a normal tick. */
  seekSerial: number;
  setProgress: (positionMs: number, durationMs: number) => void;
  /** Records an explicit seek: new position plus a serial bump. */
  markSeek: (positionMs: number) => void;
  reset: () => void;
}

export const usePlayerProgressStore = create<PlayerProgressState>()((set) => ({
  positionMs: 0,
  durationMs: 0,
  seekSerial: 0,
  setProgress: (positionMs, durationMs) =>
    set((state) => {
      const next = { positionMs: Math.max(0, positionMs), durationMs: Math.max(0, durationMs) };
      return state.positionMs === next.positionMs && state.durationMs === next.durationMs
        ? state
        : next;
    }),
  markSeek: (positionMs) =>
    set((state) => ({
      positionMs: Math.max(0, positionMs),
      seekSerial: state.seekSerial + 1,
    })),
  reset: () =>
    set((state) => ({
      positionMs: 0,
      durationMs: 0,
      seekSerial: state.seekSerial + 1,
    })),
}));
