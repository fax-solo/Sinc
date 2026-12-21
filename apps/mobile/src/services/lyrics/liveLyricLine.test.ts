import { describe, expect, it } from 'vitest';
import { activeLineIndex } from './liveLyricLine';

const lines = [{ timeMs: 0 }, { timeMs: 1000 }, { timeMs: 5000 }, { timeMs: 12_000 }];

describe('activeLineIndex', () => {
  it('finds the last line at or before the position', () => {
    expect(activeLineIndex(lines, -1)).toBe(-1);
    expect(activeLineIndex(lines, 0)).toBe(0);
    expect(activeLineIndex(lines, 999)).toBe(0);
    expect(activeLineIndex(lines, 1000)).toBe(1);
    expect(activeLineIndex(lines, 11_999)).toBe(2);
    expect(activeLineIndex(lines, 99_000)).toBe(3);
  });

  it('handles an empty list', () => {
    expect(activeLineIndex([], 5000)).toBe(-1);
  });
});
