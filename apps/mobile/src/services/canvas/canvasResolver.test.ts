import { describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { resolveCanvas, type CanvasResolverDeps } from './canvasResolver';
import { canvasStorageKey, canvasTrackFingerprint } from './canvasIdentity';
import type { AuthorizedCanvasSource } from './canvasSources';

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

function source(
  t: CanonicalTrack,
  overrides: Partial<AuthorizedCanvasSource> = {}
): AuthorizedCanvasSource {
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

function deps(overrides: Partial<CanvasResolverDeps> = {}): CanvasResolverDeps {
  return {
    local: vi.fn(async () => null),
    authorizedSource: vi.fn(() => null),
    now: () => 1_000,
    ...overrides,
  };
}

describe('canvas resolver', () => {
  it('prefers a validated local file and reports offline availability', async () => {
    const t = track();
    const lookup = vi.fn(async () => source(t));
    const resolution = await resolveCanvas(
      t,
      deps({
        local: async () => ({
          key: 'k',
          localUri: 'file:///canvas/k.mp4',
          sizeBytes: 10,
          width: 720,
          height: 1280,
        }),
        lookupOnline: lookup,
      })
    );
    expect(resolution).toMatchObject({
      status: 'available',
      source: 'local',
      offlineAvailable: true,
      uri: 'file:///canvas/k.mp4',
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('uses a cached authorized source when nothing is local', async () => {
    const t = track();
    const resolution = await resolveCanvas(t, deps({ authorizedSource: () => source(t) }));
    expect(resolution).toMatchObject({
      status: 'available',
      source: 'authorized',
      offlineAvailable: true,
    });
  });

  it('ignores expired authorized sources', async () => {
    const t = track();
    const resolution = await resolveCanvas(
      t,
      deps({ authorizedSource: () => source(t, { expiresAt: 500 }) })
    );
    expect(resolution.status).toBe('unavailable');
  });

  it('accepts an online result only for the exact recording', async () => {
    const t = track();
    const wrong = source(track('itunes:other'));
    const right = source(t);
    const enabled = await resolveCanvas(t, deps({ lookupOnline: async () => right }), {
      onlineEnabled: true,
    });
    expect(enabled).toMatchObject({ status: 'available', source: 'online' });

    const rejected = await resolveCanvas(t, deps({ lookupOnline: async () => wrong }), {
      onlineEnabled: true,
    });
    expect(rejected.status).toBe('unavailable');
  });

  it('does not look online when the user disabled it', async () => {
    const t = track();
    const lookup = vi.fn(async () => source(t));
    const resolution = await resolveCanvas(t, deps({ lookupOnline: lookup }), {
      onlineEnabled: false,
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(resolution.status).toBe('unavailable');
  });

  it('streams a known Canvas only when both the user and its owner allow it', async () => {
    const t = track();
    const known = deps({ authorizedSource: () => source(t) });
    expect((await resolveCanvas(t, known, { onlineEnabled: false })).status).toBe('unavailable');
    const save = await resolveCanvas(t, known, { onlineEnabled: false, purpose: 'save' });
    expect(save.status).toBe('available');

    const downloadOnly = deps({ authorizedSource: () => source(t, { streamAllowed: false }) });
    expect((await resolveCanvas(t, downloadOnly)).status).toBe('unavailable');
    expect((await resolveCanvas(t, downloadOnly, { purpose: 'save' })).status).toBe('available');
  });

  it('tells "there is none" apart from "nobody answered"', async () => {
    const t = track();
    const none = await resolveCanvas(t, deps({ lookupOnline: async () => null }));
    expect(none).not.toHaveProperty('retryable');
    const offline = await resolveCanvas(
      t,
      deps({ lookupOnline: () => Promise.reject(new Error('Network request failed')) })
    );
    expect(offline).toMatchObject({ status: 'unavailable', retryable: true });
  });

  it('times out a slow lookup instead of delaying the lyrics screen', async () => {
    const t = track();
    const started = Date.now();
    const resolution = await resolveCanvas(t, deps({ lookupOnline: () => new Promise(() => {}) }), {
      onlineEnabled: true,
      timeoutMs: 20,
    });
    expect(resolution.status).toBe('unavailable');
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('returns unavailable when no authorized Canvas exists', async () => {
    const resolution = await resolveCanvas(track(), deps());
    expect(resolution).toEqual({ status: 'unavailable', reason: expect.any(String) });
  });
});
