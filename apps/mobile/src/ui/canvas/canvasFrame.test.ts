import { describe, expect, it } from 'vitest';
import { barShare, uprightHeight, zoomPastBars } from './canvasFrame';

const wide = { width: 1920, height: 1080 };

describe('uprightHeight', () => {
  const phone = { width: 390, height: 844 };

  it('gives a wide video the upper part of an upright page', () => {
    expect(uprightHeight(phone, wide, 'wide')).toBe(530);
    expect(uprightHeight(phone, null, 'wide')).toBe(530);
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

  it('grows the video just enough', () => {
    expect(zoomPastBars({ width: 390, height: 530 }, wide, 0.1)).toBeCloseTo(1.25);
    // A very wide box hides them already.
    expect(zoomPastBars({ width: 1000, height: 400 }, wide, 0.1)).toBeCloseTo(1);
  });
});
