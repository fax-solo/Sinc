import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';

const { resolveDirect, resolveByQuery, resolveStream, resolvePreviewUrl, yt, NoMatch } = vi.hoisted(
  () => ({
    resolvePreviewUrl: vi.fn(),
    resolveDirect: vi.fn(),
    resolveByQuery: vi.fn(),
    resolveStream: vi.fn(),
    yt: { previewOnly: false },
    NoMatch: class extends Error {},
  })
);
vi.mock('./ytmusic', () => ({
  resolveDirect,
  forgetMatch: vi.fn(),
  NoDirectMatchError: NoMatch,
}));
vi.mock('./preview', () => ({ resolvePreviewUrl }));
vi.mock('./yt', () => ({ resolveByQuery, resolveStream }));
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
  providerIds: {},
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

  it('opens the exact video of a playlist song, and searches only when it is gone', async () => {
    const listed = { ...track, id: 'ytmusic:v1', providerIds: { ytmusic: 'v1' } };
    resolveDirect.mockRejectedValue(new NoMatch());
    resolveStream.mockResolvedValueOnce(slow).mockRejectedValueOnce(new Error('gone'));
    await expect(resolvePlaybackSource(listed)).resolves.toBe(slow);
    expect(resolveStream.mock.calls[0]?.[0]).toBe('https://music.youtube.com/watch?v=v1');
    expect(resolveByQuery).not.toHaveBeenCalled();
    resolveByQuery.mockResolvedValue(fast);
    await expect(resolvePlaybackSource(listed)).resolves.toBe(fast);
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
    resolvePreviewUrl.mockResolvedValueOnce('https://clip.mp3').mockResolvedValueOnce(null);
    resolveStream.mockResolvedValue({ ...slow, uri: 'https://clip.mp3' });
    const pending = resolvePlaybackSource(track);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(resolvePreviewUrl).not.toHaveBeenCalled();
    fail(new NoMatch());
    await expect(pending).resolves.toMatchObject({ uri: 'https://clip.mp3', preview: true });
    // The song itself is handed over, with its own preview and catalog ids.
    expect(resolvePreviewUrl).toHaveBeenCalledWith(track);
    await expect(resolvePlaybackSource(track)).rejects.toThrow('No playable source found');
    expect(resolveByQuery).not.toHaveBeenCalled();
  });

  it('plays an Audius song straight from Audius', async () => {
    const own = {
      ...track,
      id: 'audius:7',
      providerIds: { audius: '7', audiusPublicId: 'aB7' },
      providerMetadata: { audiusStreamable: true },
    } as unknown as CanonicalTrack;
    const source = await resolvePlaybackSource(own);
    expect(source).toMatchObject({ provider: 'audius', mimeType: 'audio/mpeg' });
    expect(source.uri).toContain('/tracks/aB7/stream');
    expect(resolveDirect).not.toHaveBeenCalled();
    // Once its stream has failed, the other routes get their turn.
    markDirectFailed(own.id);
    resolveByQuery.mockResolvedValue(slow);
    await expect(resolvePlaybackSource(own)).resolves.toBe(slow);
  });

  it('joins a slow lookup that is under way and starts the tool next to it at once', async () => {
    let answer: (value: unknown) => void = () => {};
    const underway = new Promise<never>((resolve) => (answer = resolve as typeof answer));
    resolveByQuery.mockImplementation(never);
    const pending = resolvePlaybackSource(track, undefined, underway);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolveByQuery).toHaveBeenCalledTimes(1);
    expect(resolveDirect).not.toHaveBeenCalled();
    answer(fast);
    await expect(pending).resolves.toBe(fast);
  });

  it('never uses the tool for a speculative lookup', async () => {
    resolveDirect.mockRejectedValue(new NoMatch());
    await expect(resolveSpeculatively(track)).rejects.toBeInstanceOf(NoMatch);
    expect(resolveByQuery).not.toHaveBeenCalled();
  });
});
