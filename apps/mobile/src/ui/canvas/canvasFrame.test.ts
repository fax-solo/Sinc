import { describe, expect, it } from 'vitest';
import { barShare, dragFraming, placeVideo, uprightHeight } from './canvasFrame';

const wide = { width: 1920, height: 1080 };

describe('uprightHeight', () => {
  const phone = { width: 390, height: 844 };

  it('gives a wide video the upper part of an upright page', () => {
    expect(uprightHeight(phone, wide, 'wide')).toBe(530);
    expect(uprightHeight(phone, null, 'wide')).toBe(530);
    // A moving cover is three to four.
    expect(uprightHeight(phone, { width: 664, height: 886 }, 'wide')).toBe(530);
  });

  it('fills the page sideways, by choice, and for an upright video', () => {
    expect(uprightHeight({ width: 844, height: 390 }, wide, 'wide')).toBeNull();
    expect(uprightHeight(phone, wide, 'full')).toBeNull();
    expect(uprightHeight(phone, { width: 720, height: 1280 }, 'wide')).toBeNull();
  });
});

describe('black bars', () => {
  it('finds them only when they are on both sides of a visible picture', () => {
    expect(barShare([0, 0, 90, 80, 90, 90, 90, 90, 0, 0])).toBe(0.2);
    expect(barShare([0, 0, 90, 80, 90, 90, 90, 90, 90, 90])).toBe(0);
    expect(barShare([0, 0, 0, 0])).toBe(0);
    expect(barShare([0, 0, 0, 0, 90, 90, 0, 0, 0, 0])).toBe(0);
  });
});

describe('placeVideo', () => {
  const box = { width: 400, height: 400 };
  const video = { width: 1600, height: 800 };

  it('covers the box and shows the chosen part', () => {
    const at = (x: number, y: number, zoom = 1) => placeVideo(box, video, 0, { x, y, zoom });
    expect(at(0.5, 0.5)).toEqual({ width: 800, height: 400, left: -200, top: -0 });
    expect(at(0, 0.5).left).toBeCloseTo(0);
    expect(at(1, 0.5).left).toBe(-400);
    expect(at(0.5, 1, 2)).toEqual({ width: 1600, height: 800, left: -600, top: -400 });
  });

  it('keeps the black bars outside, whatever part is chosen', () => {
    const bar = 0.1;
    for (const y of [0, 1]) {
      const { top, height } = placeVideo(box, video, bar, { x: 0.5, y, zoom: 1.5 });
      expect(top + height * bar).toBeLessThanOrEqual(0.001);
      expect(top + height * (1 - bar)).toBeGreaterThanOrEqual(box.height - 0.001);
    }
  });

  it('follows the finger until the edge', () => {
    const start = { x: 0.5, y: 0.5, zoom: 1 };
    expect(dragFraming(start, { x: 100, y: 50 }, box, video)).toEqual({ ...start, x: 0.25 });
    expect(dragFraming(start, { x: -900, y: 0 }, box, video).x).toBe(1);
  });
});
