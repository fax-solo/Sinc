import { describe, expect, it } from 'vitest';
import { usePlayerProgressStore } from './playerProgressStore';

describe('usePlayerProgressStore', () => {
  it('tracks transient playback position without persisting the queue', () => {
    usePlayerProgressStore.setState({ positionMs: 0, durationMs: 0 });
    usePlayerProgressStore.getState().setProgress(1200, 180000);
    expect(usePlayerProgressStore.getState()).toMatchObject({
      positionMs: 1200,
      durationMs: 180000,
    });
  });

  it('clamps negatives and skips no-op updates', () => {
    usePlayerProgressStore.setState({ positionMs: 100, durationMs: 2000 });
    usePlayerProgressStore.getState().setProgress(-5, 2000);
    expect(usePlayerProgressStore.getState()).toMatchObject({ positionMs: 0, durationMs: 2000 });

    const before = usePlayerProgressStore.getState();
    before.positionMs = 0;
    usePlayerProgressStore.getState().setProgress(-15, -20);
    expect(usePlayerProgressStore.getState()).toMatchObject({ positionMs: 0, durationMs: 0 });
  });

  it('marks explicit seeks but not ordinary progress ticks', () => {
    usePlayerProgressStore.setState({ positionMs: 0, durationMs: 300000, seekSerial: 0 });
    usePlayerProgressStore.getState().setProgress(500, 300000);
    expect(usePlayerProgressStore.getState().seekSerial).toBe(0);
    usePlayerProgressStore.getState().markSeek(30_000);
    expect(usePlayerProgressStore.getState()).toMatchObject({
      positionMs: 30_000,
      seekSerial: 1,
    });
    usePlayerProgressStore.getState().markSeek(-5);
    expect(usePlayerProgressStore.getState()).toMatchObject({ positionMs: 0, seekSerial: 2 });
  });

  it('resets to zero and invalidates smoothing anchors', () => {
    usePlayerProgressStore.setState({ positionMs: 5000, durationMs: 300000, seekSerial: 7 });
    usePlayerProgressStore.getState().reset();
    expect(usePlayerProgressStore.getState()).toMatchObject({
      positionMs: 0,
      durationMs: 0,
      seekSerial: 8,
    });
  });
});
