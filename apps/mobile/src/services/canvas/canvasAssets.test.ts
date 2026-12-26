import { describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import type { AuthorizedCanvasSource } from './canvasSources';
import { canvasStorageKey, canvasTrackFingerprint } from './canvasIdentity';
import type { CanvasResolverDeps } from './canvasResolver';

const { cacheMock } = vi.hoisted(() => ({
  cacheMock: vi.fn(),
}));

vi.mock('../native', () => ({
  nativeBridge: {
    canvas: {
      available: () => true,
      cache: cacheMock,
      remove: vi.fn(async () => undefined),
      local: vi.fn(async () => null),
      list: vi.fn(async () => []),
      stats: vi.fn(async () => ({ canvasBytes: 0, count: 0 })),
    },
  },
}));

const { ensureCanvasOffline } = await import('./canvasAssets');

function track(): CanonicalTrack {
  return {
    id: 'itunes:canvas',
    title: 'Song',
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 180_000,
    providerIds: {},
    explicit: false,
  };
}

function source(t: CanonicalTrack): AuthorizedCanvasSource {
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
  };
}

function deps(t: CanonicalTrack, overrides: Partial<CanvasResolverDeps> = {}): CanvasResolverDeps {
  return {
    local: async () => null,
    authorizedSource: () => source(t),
    now: () => 1,
    ...overrides,
  };
}

describe('canvas assets', () => {
  it('reports unavailable when no authorized Canvas exists', async () => {
    const result = await ensureCanvasOffline(track(), {
      resolverDeps: deps(track(), { authorizedSource: () => null }),
    });
    expect(result.state).toBe('unavailable');
  });

  it('does not download a Canvas that is only authorized for streaming', async () => {
    const t = track();
    const streamOnly = { ...source(t), offlineAllowed: false };
    const result = await ensureCanvasOffline(t, {
      resolverDeps: deps(t, { authorizedSource: () => streamOnly }),
    });
    expect(result.state).toBe('unavailable');
    expect(cacheMock).not.toHaveBeenCalled();
  });

  it('returns a failed asset instead of throwing when the native cache rejects', async () => {
    cacheMock.mockRejectedValueOnce(new Error('unsupported codec'));
    const result = await ensureCanvasOffline(track(), { resolverDeps: deps(track()) });
    expect(result.state).toBe('failed');
    expect(result.reason).toContain('unsupported codec');
  });

  it('returns the stored file when caching succeeds', async () => {
    cacheMock.mockResolvedValueOnce({
      key: 'k',
      localUri: 'file:///canvas/k.mp4',
      sizeBytes: 1234,
      width: 720,
      height: 1280,
      durationMs: 8000,
    });
    const result = await ensureCanvasOffline(track(), { resolverDeps: deps(track()) });
    expect(result).toMatchObject({
      state: 'downloaded',
      uri: 'file:///canvas/k.mp4',
      sizeBytes: 1234,
    });
  });

  it('uses an already stored local file without re-downloading', async () => {
    const t = track();
    cacheMock.mockClear();
    const result = await ensureCanvasOffline(t, {
      resolverDeps: deps(t, {
        local: async () => ({
          key: 'k',
          localUri: 'file:///canvas/existing.mp4',
          sizeBytes: 99,
        }),
      }),
    });
    expect(result).toMatchObject({ state: 'downloaded', uri: 'file:///canvas/existing.mp4' });
    expect(cacheMock).not.toHaveBeenCalled();
  });

  it('falls back to the music video, unless online Canvas is off', async () => {
    const none = { resolverDeps: deps(track(), { authorizedSource: () => null }) };
    const musicVideo = vi.fn(async () => ({ uri: 'file:///canvas/v.mp4', sizeBytes: 5 }));
    expect(await ensureCanvasOffline(track(), { ...none, musicVideo })).toMatchObject({
      state: 'downloaded',
      uri: 'file:///canvas/v.mp4',
    });
    const off = await ensureCanvasOffline(track(), { ...none, musicVideo, onlineEnabled: false });
    expect(off.state).toBe('unavailable');
    expect(musicVideo).toHaveBeenCalledTimes(1);
    const offline = vi.fn(() => Promise.reject(new Error('offline')));
    const failed = await ensureCanvasOffline(track(), { ...none, musicVideo: offline });
    expect(failed.state).toBe('failed');
  });

  it('saves a clip that so far was only kept for a while', async () => {
    const recent = { key: 'k', localUri: 'file:///recent/k.mp4', sizeBytes: 5, kept: false };
    const musicVideo = vi.fn(async () => ({ uri: 'file:///canvas/k.mp4' }));
    const result = await ensureCanvasOffline(track(), {
      resolverDeps: deps(track(), { local: async () => recent }),
      onlineEnabled: false,
      musicVideo,
    });
    expect(result.uri).toBe('file:///canvas/k.mp4');
  });
});
