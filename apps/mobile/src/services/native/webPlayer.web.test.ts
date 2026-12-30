import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebPlayer } from './webPlayer';

class FakeAudio {
  static last: FakeAudio;
  static count = 0;
  src = '';
  duration = 100;
  volume = 1;
  paused = false;
  readyState = 4;
  removeAttribute = vi.fn();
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

  describe('crossfade', () => {
    const settings = {
      enabled: true,
      durationMs: 6000,
      style: 'smooth',
      keepAlbums: false,
    } as const;

    /** Song a near its end with b waiting; returns the element b plays in. */
    async function nearTheEnd(change: Partial<typeof settings> | object = {}, album = false) {
      const { player, audio } = await start('a');
      const finished: string[] = [];
      player.addCompletionListener((id) => finished.push(id));
      await player.setCrossfade?.({ ...settings, ...change });
      await player.prepareNext?.('b', 'https://audio.test/b', undefined, {
        ...info,
        continuesAlbum: album,
      });
      audio.currentTime = 90;
      audio.emit('timeupdate');
      const loaded = FakeAudio.last;
      audio.currentTime = 94.5;
      audio.emit('timeupdate');
      return { player, old: audio, next: loaded, finished };
    }

    it('plays both songs while one fades into the other', async () => {
      const { player, old, next, finished } = await nearTheEnd();
      expect(next).not.toBe(old);
      expect(finished).toEqual(['a']);
      expect((await player.getState()).trackId).toBe('b');

      // The app answers a finished song by loading the next; it already plays.
      await player.load('b', 'https://audio.test/b', undefined, undefined, info);
      expect(next.load).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(2700);
      expect(old.pause).not.toHaveBeenCalled();
      expect(old.volume).toBeGreaterThan(0.5);
      expect(next.volume).toBeGreaterThan(0.5);

      // The old element reaching its end is no second change of song.
      old.emit('ended');
      expect(finished).toEqual(['a']);
      await vi.advanceTimersByTimeAsync(3500);
      expect(old.pause).toHaveBeenCalled();
      expect(next.volume).toBe(1);
    });

    it('stops at once when the listener pauses or picks another song', async () => {
      const paused = await nearTheEnd();
      await paused.player.pause();
      expect(paused.old.pause).toHaveBeenCalled();
      expect(paused.next.volume).toBe(1);

      const skipped = await nearTheEnd();
      await skipped.player.load('b', 'https://audio.test/b', undefined, undefined, info);
      await skipped.player.load('c', 'https://audio.test/c', undefined, undefined, info);
      expect(skipped.old.pause).toHaveBeenCalled();
      expect(skipped.next.src).toBe('https://audio.test/c');
    });

    it('leaves songs alone when off, and on albums that stay together', async () => {
      expect((await nearTheEnd({ enabled: false })).finished).toEqual([]);
      expect((await nearTheEnd({ keepAlbums: true }, true)).finished).toEqual([]);
      expect((await nearTheEnd({ keepAlbums: true }, false)).finished).toEqual(['a']);
    });
  });
});
