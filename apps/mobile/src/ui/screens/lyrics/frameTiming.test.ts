import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FRAME_INTERVAL_MS,
  frameIntervalMs,
  shouldPublishPosition,
  smoothFrameInterval,
} from './frameTiming';

describe('frame timing', () => {
  it('derives the frame interval from the display refresh rate', () => {
    expect(frameIntervalMs(60)).toBeCloseTo(16.667, 2);
    expect(frameIntervalMs(90)).toBeCloseTo(11.111, 2);
    expect(frameIntervalMs(120)).toBeCloseTo(8.333, 2);
  });

  it('falls back to a threshold only for implausible refresh rates', () => {
    expect(frameIntervalMs(0)).toBe(DEFAULT_FRAME_INTERVAL_MS);
    expect(frameIntervalMs(-120)).toBe(DEFAULT_FRAME_INTERVAL_MS);
    expect(frameIntervalMs(Number.NaN)).toBe(DEFAULT_FRAME_INTERVAL_MS);
    expect(frameIntervalMs(1000)).toBe(DEFAULT_FRAME_INTERVAL_MS);
  });

  it('smooths frame interval samples with an exponential average', () => {
    expect(smoothFrameInterval(16, 24, 0.5)).toBe(20);
    // Invalid samples never poison the average.
    expect(smoothFrameInterval(16, Number.NaN)).toBe(16);
    expect(smoothFrameInterval(16, 0)).toBe(16);
    expect(smoothFrameInterval(0, 12)).toBe(12);
  });

  it('publishes a position only when the rendered millisecond changes', () => {
    expect(shouldPublishPosition(1000, 1000.4)).toBe(false);
    expect(shouldPublishPosition(1000, 1001)).toBe(true);
    expect(shouldPublishPosition(1000, Number.NaN)).toBe(false);
  });
});
