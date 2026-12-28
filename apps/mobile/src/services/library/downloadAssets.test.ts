import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackLyrics } from '@sinc/shared';
import {
  assetStateLabel,
  assetStateTone,
  ensureLyricsOffline,
  isPendingAsset,
  normalizeInterruptedAsset,
  requestedAssetsFor,
  summarizeOfflineAssets,
} from './downloadAssets';

const { lyricsState, pinMock } = vi.hoisted(() => ({
  lyricsState: {
    cached: null as TrackLyrics | null,
    load: vi.fn(async () => null),
  },
  pinMock: vi.fn(),
}));

vi.mock('../lyrics/lyricsStore', () => ({
  useLyricsStore: {
    getState: () => ({
      loadLyrics: lyricsState.load,
      getCached: () => lyricsState.cached,
    }),
  },
  pinLyrics: pinMock,
}));

function track() {
  return {
    id: 'itunes:lyrics',
    title: 'Song',
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 180_000,
    providerIds: {},
    explicit: false,
  };
}

describe('download assets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    lyricsState.cached = null;
    lyricsState.load.mockImplementation(async () => null);
  });

  it('snapshots the requested assets from preferences', () => {
    expect(
      requestedAssetsFor({
        audioQuality: 'high',
        downloadLyrics: true,
        downloadCanvas: false,
        atOnce: 'auto',
      })
    ).toEqual({ lyrics: true, canvas: false });
  });

  it('labels every documented state', () => {
    expect(assetStateLabel('waiting')).toBe('Waiting');
    expect(assetStateLabel('downloading')).toBe('Downloading');
    expect(assetStateLabel('verifying')).toBe('Verifying');
    expect(assetStateLabel('downloaded')).toBe('Saved');
    expect(assetStateLabel('unavailable')).toBe('Unavailable');
    expect(assetStateLabel('failed')).toBe('Failed');
    expect(assetStateLabel('disabled')).toBe('Off');
    expect(isPendingAsset('waiting')).toBe(true);
    expect(isPendingAsset('downloaded')).toBe(false);
    expect(assetStateTone('downloaded')).toBe('success');
    expect(assetStateTone('failed')).toBe('error');
  });

  it('normalizes an interrupted asset instead of resuming blindly', () => {
    expect(normalizeInterruptedAsset({ state: 'downloading' })).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('Interrupted'),
    });
    expect(normalizeInterruptedAsset({ state: 'verifying' })?.state).toBe('failed');
    expect(normalizeInterruptedAsset({ state: 'downloaded' })).toEqual({ state: 'downloaded' });
    expect(normalizeInterruptedAsset(undefined)).toBeUndefined();
  });

  it('keeps audio success independent from optional asset failures', () => {
    const summary = summarizeOfflineAssets({
      phase: 'completed',
      localUri: 'file:///song.mp3',
      lyricsAsset: { state: 'failed' },
      canvasAsset: { state: 'unavailable' },
    });
    expect(summary.audio).toBe('downloaded');
    expect(summary.lyrics).toBe('failed');
    expect(summary.canvas).toBe('unavailable');
    expect(summary.line).toContain('Lyrics Failed');
    expect(summary.line).toContain('Canvas Unavailable');
  });

  it('reports the audio phase honestly', () => {
    expect(summarizeOfflineAssets({ phase: 'failed' }).audio).toBe('failed');
    expect(summarizeOfflineAssets({ phase: 'transfer' }).audio).toBe('pending');
    // A completed row without a file is not presented as downloaded audio.
    expect(summarizeOfflineAssets({ phase: 'completed' }).audio).toBe('none');
  });

  it('pins timed lyrics for offline use', async () => {
    lyricsState.cached = {
      trackId: 'itunes:lyrics',
      provider: 'lrclib',
      synced: true,
      lines: [{ timeMs: 1000, text: 'hello' }],
    };
    const result = await ensureLyricsOffline(track() as never);
    expect(result).toMatchObject({ state: 'downloaded', provider: 'lrclib', synced: true });
    expect(pinMock).toHaveBeenCalledWith('itunes:lyrics');
  });

  it('does not claim synchronized lyrics when only plain text exists', async () => {
    lyricsState.cached = {
      trackId: 'itunes:lyrics',
      provider: 'lyrics.ovh',
      synced: false,
      lines: [],
      plain: 'hello',
    };
    const result = await ensureLyricsOffline(track() as never);
    expect(result.state).toBe('downloaded');
    expect(result.synced).toBe(false);
  });

  it('reports a definitive miss as unavailable without pinning', async () => {
    lyricsState.cached = {
      trackId: 'itunes:lyrics',
      provider: 'unknown',
      synced: false,
      lines: [],
    };
    const result = await ensureLyricsOffline(track() as never);
    expect(result.state).toBe('unavailable');
    expect(pinMock).not.toHaveBeenCalled();
  });

  it('reports a transport failure as retryable failure', async () => {
    const result = await ensureLyricsOffline(track() as never);
    expect(result.state).toBe('failed');
  });
});

describe('a Canvas that turns up after the download', () => {
  const done = { phase: 'completed', requestedAssets: { lyrics: true, canvas: true } };
  it('is saved when it was asked for and is still missing', async () => {
    const { downloadStillWantsCanvas: wants } = await import('./downloadAssets');
    expect(wants({ ...done, canvasAsset: { state: 'unavailable' } }, true)).toBe(true);
    expect(wants({ ...done, canvasAsset: { state: 'failed' } }, true)).toBe(true);
    expect(wants({ phase: 'completed' }, true)).toBe(true);
  });
  it('is left alone when removed, saved, unwanted or not downloaded', async () => {
    const { downloadStillWantsCanvas: wants } = await import('./downloadAssets');
    for (const state of ['off', 'disabled', 'downloaded', 'downloading'] as const) {
      expect(wants({ ...done, canvasAsset: { state } }, true)).toBe(false);
    }
    expect(wants({ phase: 'completed' }, false)).toBe(false);
    expect(wants({ ...done, phase: 'transfer' }, true)).toBe(false);
    expect(wants(undefined, true)).toBe(false);
  });
});
