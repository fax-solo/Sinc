import { beforeEach, describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { canvasStorageKey, canvasTrackFingerprint } from './canvasIdentity';
import {
  canvasSourceIsValid,
  getAuthorizedCanvasSource,
  normalizeCanvasSource,
  useCanvasSources,
  type AuthorizedCanvasSource,
} from './canvasSources';

function track(id = 'itunes:1', title = 'Song'): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 180_000,
    providerIds: {},
    explicit: false,
  };
}

function source(t: CanonicalTrack, overrides: Partial<AuthorizedCanvasSource> = {}) {
  return {
    key: canvasStorageKey(t),
    trackId: t.id,
    fingerprint: canvasTrackFingerprint(t),
    url: 'https://canvas.test/video.mp4',
    provider: 'artist',
    authorization: 'artist-provided visual',
    streamAllowed: true,
    offlineAllowed: true,
    registeredAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  useCanvasSources.getState().reset();
});

describe('canvas sources', () => {
  it('rejects entries that cannot prove an exact authorized match', () => {
    const t = track();
    expect(normalizeCanvasSource(source(t))).not.toBeNull();
    expect(normalizeCanvasSource(source(t, { url: 'http://canvas.test/x.mp4' }))).toBeNull();
    expect(normalizeCanvasSource(source(t, { authorization: '' }))).toBeNull();
    expect(normalizeCanvasSource(source(t, { fingerprint: 'other::original' }))).toBeNull();
    expect(normalizeCanvasSource(null)).toBeNull();
  });

  it('treats an entry as valid only while authorized and unexpired', () => {
    const t = track();
    const valid = normalizeCanvasSource(source(t))!;
    expect(canvasSourceIsValid(valid, 1000)).toBe(true);
    expect(canvasSourceIsValid({ ...valid, expiresAt: 500 }, 1000)).toBe(false);
    expect(
      canvasSourceIsValid({ ...valid, streamAllowed: false, offlineAllowed: false }, 1000)
    ).toBe(false);
  });

  it('returns a source only for the exact recording it was registered for', () => {
    const t = track();
    const remix = track('itunes:1', 'Song (Remix)');
    expect(useCanvasSources.getState().register(source(t))).toBe(true);
    expect(getAuthorizedCanvasSource(t)?.url).toBe('https://canvas.test/video.mp4');
    expect(getAuthorizedCanvasSource(remix)).toBeNull();
    expect(getAuthorizedCanvasSource(track('itunes:2'))).toBeNull();
  });

  it('drops expired entries at lookup time', () => {
    const t = track();
    useCanvasSources.getState().register(source(t, { expiresAt: 10 }));
    expect(getAuthorizedCanvasSource(t, 20)).toBeNull();
    expect(getAuthorizedCanvasSource(t, 5)).not.toBeNull();
  });

  it('can remove one source without touching others', () => {
    const a = track('itunes:a');
    const b = track('itunes:b');
    useCanvasSources.getState().register(source(a));
    useCanvasSources.getState().register(source(b));
    useCanvasSources.getState().remove(canvasStorageKey(a));
    expect(getAuthorizedCanvasSource(a)).toBeNull();
    expect(getAuthorizedCanvasSource(b)).not.toBeNull();
  });
});
