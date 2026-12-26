import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { resolveDirect, resolveByQuery, yt, NoMatch } = vi.hoisted(() => ({
  resolveDirect: vi.fn(),
  resolveByQuery: vi.fn(),
  yt: { previewOnly: false },
  NoMatch: class extends Error {},
}));
vi.mock('./ytmusic', () => ({ resolveDirect, NoDirectMatchError: NoMatch }));
vi.mock('./yt', () => ({ resolveByQuery }));
vi.mock('../native', () => ({ nativeBridge: { yt } }));

import {
  clearDirectMisses,
  markDirectFailed,
  resolvePlaybackSource,
  resolveSpeculatively,
} from './playbackSource';

const track = {
  id: 'deezer:1',
  title: 'Song',
  artists: [{ name: 'Artist' }],
  durationMs: 200_000,
} as unknown as CanonicalTrack;
const fast = { uri: 'https://fast', quality: 'high', provider: 'youtube-music' };
const slow = { uri: 'https://tool', quality: 'high', provider: 'youtube' };
const never = () => new Promise(() => {});

describe('resolvePlaybackSource', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearDirectMisses();
    resolveDirect.mockReset();
    resolveByQuery.mockReset();
    yt.previewOnly = false;
  });
  afterEach(() => vi.useRealTimers());

  it('never starts the tool when the fast lookup answers in time', async () => {
    resolveDirect.mockResolvedValue(fast);
    await expect(resolvePlaybackSource(track)).resolves.toBe(fast);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(resolveByQuery).not.toHaveBeenCalled();
  });

  it('turns to the tool at once after a miss, and skips the fast lookup next time', async () => {
    resolveDirect.mockRejectedValue(new NoMatch());
    resolveByQuery.mockResolvedValue(slow);
    await expect(resolvePlaybackSource(track)).resolves.toBe(slow);
    await expect(resolvePlaybackSource(track)).resolves.toBe(slow);
    expect(resolveDirect).toHaveBeenCalledTimes(1);
    expect(resolveByQuery).toHaveBeenCalledWith('Artist', 'Song', 200_000, expect.anything());
  });

  it('does not hold a network failure against the song', async () => {
    resolveDirect.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(fast);
    resolveByQuery.mockResolvedValue(slow);
    await resolvePlaybackSource(track);
    await expect(resolvePlaybackSource(track)).resolves.toBe(fast);
  });

  it('starts the tool alongside a slow lookup and cancels it if the lookup still wins', async () => {
    let answer: (value: unknown) => void = () => {};
    resolveDirect.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    resolveByQuery.mockImplementation(never);
    const pending = resolvePlaybackSource(track);
    await vi.advanceTimersByTimeAsync(3_400);
    expect(resolveByQuery).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    const toolSignal = resolveByQuery.mock.calls[0][3] as AbortSignal;
    expect(toolSignal.aborted).toBe(false);
    answer(fast);
    await expect(pending).resolves.toBe(fast);
    expect(toolSignal.aborted).toBe(true);
  });

  it('cancels both routes when the listener skips', async () => {
    resolveDirect.mockImplementation(never);
    resolveByQuery.mockImplementation(never);
    const controller = new AbortController();
    const pending = resolvePlaybackSource(track, controller.signal);
    const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(4_000);
    controller.abort();
    await outcome;
    expect((resolveDirect.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
    expect((resolveByQuery.mock.calls[0][3] as AbortSignal).aborted).toBe(true);
  });

  it('reports why the tool failed when both routes fail', async () => {
    resolveDirect.mockRejectedValue(new NoMatch());
    resolveByQuery.mockRejectedValue(new Error('No playable source found'));
    await expect(resolvePlaybackSource(track)).rejects.toThrow('No playable source found');
  });

  it('sends a song whose address failed to the tool', async () => {
    markDirectFailed(track.id);
    resolveByQuery.mockResolvedValue(slow);
    await expect(resolvePlaybackSource(track)).resolves.toBe(slow);
    expect(resolveDirect).not.toHaveBeenCalled();
  });

  it('uses a browser preview only as a last resort and marks it as one', async () => {
    yt.previewOnly = true;
    let fail: (error: Error) => void = () => {};
    resolveDirect.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    resolveByQuery.mockResolvedValue(slow);
    const pending = resolvePlaybackSource(track);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(resolveByQuery).not.toHaveBeenCalled();
    fail(new NoMatch());
    await expect(pending).resolves.toMatchObject({ uri: 'https://tool', preview: true });
  });

  it('never uses the tool for a speculative lookup', async () => {
    resolveDirect.mockRejectedValue(new NoMatch());
    await expect(resolveSpeculatively(track)).rejects.toBeInstanceOf(NoMatch);
    expect(resolveByQuery).not.toHaveBeenCalled();
  });
});
