import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebPlayer } from './webPlayer';

class FakeAudio {
  static last: FakeAudio;
  static count = 0;
  src = '';
  currentTime = 0;
  error: { message: string } | null = null;
  load = vi.fn();
  play = vi.fn(async () => {});
  pause = vi.fn();
  private listeners: { name: string; listener: () => void; signal?: AbortSignal }[] = [];

  constructor() {
    FakeAudio.last = this;
    FakeAudio.count += 1;
  }
  addEventListener(name: string, listener: () => void, options?: { signal?: AbortSignal }) {
    this.listeners.push({ name, listener, signal: options?.signal });
  }
  emit(name: string) {
    for (const entry of this.listeners) {
      if (entry.name === name && !entry.signal?.aborted) entry.listener();
    }
  }
  fail(message = 'Format error') {
    this.error = { message };
    this.emit('error');
  }
}

const info = { title: 'IT GIRL', artist: "Aliyah's Interlude" };

describe('web player', () => {
  const errors: string[] = [];

  async function start(id = 'a') {
    const player = createWebPlayer();
    player.addErrorListener((message) => errors.push(message));
    await player.load(id, `https://audio.test/${id}`, undefined, undefined, info);
    const playing = player.play();
    await vi.advanceTimersByTimeAsync(60);
    await playing;
    return { player, audio: FakeAudio.last };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('HTMLMediaElement', { HAVE_FUTURE_DATA: 3 });
    errors.length = 0;
    FakeAudio.count = 0;
    delete (globalThis as { __sincPlayerSession?: unknown }).__sincPlayerSession;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('tries the same address once more before reporting a failure', async () => {
    const { audio } = await start();
    audio.fail();
    expect(errors).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(audio.load).toHaveBeenCalledTimes(2);
    expect(audio.play).toHaveBeenCalledTimes(2);

    audio.fail('Still refused');
    expect(errors).toEqual(['Still refused']);
  });

  it('does not touch the next song, nor play after a pause', async () => {
    const { player, audio } = await start();
    audio.fail();
    await player.load('b', 'https://audio.test/b', undefined, undefined, info);
    await vi.advanceTimersByTimeAsync(500);
    expect(audio.load).toHaveBeenCalledTimes(2);

    audio.fail();
    await player.pause();
    await vi.advanceTimersByTimeAsync(500);
    expect(audio.play).toHaveBeenCalledTimes(1);
  });

  it('reports a song that breaks off in the middle at once', async () => {
    const { audio } = await start();
    audio.currentTime = 40;
    audio.fail('Network error');
    expect(errors).toEqual(['Network error']);
  });

  it('hands the playing song to reloaded code instead of adding a second player', async () => {
    const { player: before, audio } = await start('a');
    const heardBefore = vi.fn();
    before.addCompletionListener(heardBefore);

    const after = createWebPlayer();
    const heardAfter = vi.fn();
    after.addCompletionListener(heardAfter);

    expect(FakeAudio.count).toBe(1);
    expect((await after.getState()).trackId).toBe('a');

    audio.emit('ended');
    expect(heardAfter).toHaveBeenCalledExactlyOnceWith('a');
    expect(heardBefore).not.toHaveBeenCalled();

    await after.pause();
    expect(audio.pause).toHaveBeenCalledTimes(1);
  });
});
