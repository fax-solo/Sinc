import { describe, expect, it } from 'vitest';
import { isRtlText } from './textDirection';

describe('isRtlText', () => {
  it('detects Arabic and Hebrew', () => {
    expect(isRtlText('أحبك')).toBe(true);
    expect(isRtlText('שלום')).toBe(true);
  });

  it('keeps Latin and empty text LTR', () => {
    expect(isRtlText('Hello world')).toBe(false);
    expect(isRtlText('')).toBe(false);
  });

  it('detects a right-to-left script anywhere in the line', () => {
    expect(isRtlText('Song (أغنية)')).toBe(true);
  });
});
