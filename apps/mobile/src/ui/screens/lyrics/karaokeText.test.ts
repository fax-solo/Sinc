import { describe, expect, it } from 'vitest';
import {
  highlightSegments,
  interpolateAlpha,
  isShapingSensitive,
  splitGraphemes,
} from './karaokeText';

describe('isShapingSensitive', () => {
  it('protects joining and RTL scripts', () => {
    for (const text of [
      'بشوف شيء',
      'أنا بحبك',
      'يا حبيبي',
      'كلمات الأغنية',
      'السَّلَامُ عَلَيْكُمْ',
      'שלום',
      'मेरा नाम',
      'สวัสดี',
      'ជំរាបសួរ',
    ]) {
      expect(isShapingSensitive(text), text).toBe(true);
    }
  });

  it('keeps Latin, Greek, Cyrillic and CJK splittable', () => {
    for (const text of ['hello world', 'café', 'Привет', '日本語の歌詞', '123 !?']) {
      expect(isShapingSensitive(text), text).toBe(false);
    }
  });

  it('treats mixed Arabic and English as shaping-sensitive', () => {
    expect(isShapingSensitive('habibi يا حبيبي')).toBe(true);
    expect(isShapingSensitive('hello')).toBe(false);
  });
});

describe('splitGraphemes', () => {
  it('keeps combining marks attached to their base letter', () => {
    const units = splitGraphemes('السَّلَامُ');
    expect(units.length).toBeGreaterThan(3);
    // No unit starts with a bare combining mark.
    for (const unit of units) {
      expect(/^[\u064B-\u065F]/.test(unit), unit).toBe(false);
    }
  });

  it('keeps emoji sequences and surrogate pairs whole where possible', () => {
    expect(splitGraphemes('♪').length).toBe(1);
    expect(splitGraphemes('👩‍🎤').join('')).toBe('👩‍🎤');
    expect(splitGraphemes('').length).toBe(0);
  });
});

describe('highlightSegments', () => {
  it('returns whole-run fallback for Arabic instead of splitting letters', () => {
    expect(highlightSegments('بشوف شيء', 0.4)).toBeNull();
    expect(highlightSegments('السَّلَامُ عَلَيْكُمْ', 0.4)).toBeNull();
    expect(highlightSegments('mixed يا text', 0.4)).toBeNull();
  });

  it('splits LTR text without dropping or reordering characters', () => {
    const atStart = highlightSegments('hello', 0);
    expect(atStart).toEqual({ sung: '', current: 'h', pending: 'ello', sub: 0 });

    const middle = highlightSegments('hello', 0.5);
    expect(middle?.sung).toBe('he');
    expect(middle?.current).toBe('l');
    expect(middle?.pending).toBe('lo');
    expect(middle?.sub).toBe(0.5);

    const full = highlightSegments('hello', 1);
    expect(full).toEqual({ sung: 'hello', current: '', pending: '', sub: 1 });

    for (const segments of [atStart, middle, full]) {
      expect((segments?.sung ?? '') + (segments?.current ?? '') + (segments?.pending ?? '')).toBe(
        'hello'
      );
    }
  });

  it('clamps and tolerates junk progress', () => {
    expect(highlightSegments('abc', -1)?.current).toBe('a');
    expect(highlightSegments('abc', 99)?.sung).toBe('abc');
    expect(highlightSegments('abc', Number.NaN)?.current).toBe('a');
    expect(highlightSegments('', 0.5)).toEqual({
      sung: '',
      current: '',
      pending: '',
      sub: 0,
    });
  });
});

describe('interpolateAlpha', () => {
  it('moves monotonically from the dim value to full brightness', () => {
    expect(interpolateAlpha(0)).toBeCloseTo(0.45);
    expect(interpolateAlpha(0.5)).toBeCloseTo(0.725);
    expect(interpolateAlpha(1)).toBeCloseTo(1);
    expect(interpolateAlpha(-5)).toBeCloseTo(0.45);
    expect(interpolateAlpha(Number.NaN)).toBeCloseTo(0.45);
  });

  it('supports a custom range', () => {
    expect(interpolateAlpha(0.5, 0.2, 0.6)).toBeCloseTo(0.4);
  });
});
