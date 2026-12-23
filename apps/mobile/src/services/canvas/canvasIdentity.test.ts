import { describe, expect, it } from 'vitest';
import { canvasStorageKey, canvasTrackFingerprint, sameCanvasRecording } from './canvasIdentity';

const base = { id: 'itunes:1', title: 'Song' };

describe('canvas identity', () => {
  it('is stable for the same exact recording', () => {
    expect(canvasTrackFingerprint(base)).toBe(canvasTrackFingerprint({ ...base }));
    expect(canvasStorageKey(base)).toBe(canvasStorageKey({ ...base }));
    expect(sameCanvasRecording(base, { ...base })).toBe(true);
  });

  it('never matches by title alone', () => {
    expect(sameCanvasRecording(base, { id: 'itunes:2', title: 'Song' })).toBe(false);
    expect(canvasStorageKey(base)).not.toBe(canvasStorageKey({ id: 'itunes:2', title: 'Song' }));
  });

  it('separates a remix from the original even under the same track id', () => {
    const remix = { id: 'itunes:1', title: 'Song (Remix)' };
    expect(sameCanvasRecording(base, remix)).toBe(false);
    expect(canvasStorageKey(base)).not.toBe(canvasStorageKey(remix));
  });

  it('is filename-safe and bounded', () => {
    const key = canvasStorageKey({ id: 'youtube:/weird id?x=1', title: 'A / B (Slowed)' });
    expect(key).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(key.length).toBeLessThanOrEqual(80);
  });
});
