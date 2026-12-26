/**
 * Browser stand-in for SincPlayer: a single <audio> element that reports the
 * same events as the Media3 service, so the player, queue and lyrics screens
 * can be exercised on localhost. No preloading, lock screen or audio focus.
 *
 * Saving a file makes the dev server run this code again in an open page. Like
 * the Media3 service, the session outlives that: the new code takes over the
 * song that is playing, and only the new code hears from it. A second <audio>
 * would play on with nothing on screen able to stop it.
 */
import type { NativePlaybackState, NativePlayerModule, NativeProgressEvent } from './types';

function emitter<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    emit: (event: T) => listeners.forEach((listener) => listener(event)),
    add: (listener: (event: T) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Audio servers refuse a good address now and then; asking again works. */
const RETRY_DELAY_MS = 400;

interface Session {
  audio: HTMLAudioElement;
  trackId: string | null;
  favorite: boolean;
  wantsToPlay: boolean;
  retried: boolean;
  /** Disconnects the code that used the session before. */
  release: () => void;
}

const page = globalThis as typeof globalThis & { __sincPlayerSession?: Session };

export function createWebPlayer(): NativePlayerModule {
  page.__sincPlayerSession?.release();
  const listening = new AbortController();
  const session: Session = (page.__sincPlayerSession ??= {
    audio: new Audio(),
    trackId: null,
    favorite: false,
    wantsToPlay: false,
    retried: false,
    release: () => {},
  });
  session.release = () => listening.abort();
  const { audio } = session;
  const listen = (event: string, listener: () => void) =>
    audio.addEventListener(event, listener, { signal: listening.signal });
  const progress = emitter<NativeProgressEvent>();
  const completion = emitter<string>();
  const errors = emitter<string>();
  const states = emitter<NativePlaybackState>();

  const positionMs = () => Math.round(audio.currentTime * 1000);
  const durationMs = () =>
    Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0;

  const snapshot = (): NativePlaybackState => ({
    trackId: session.trackId,
    isPlaying: !audio.paused && !audio.ended,
    playbackState: !session.trackId
      ? 'idle'
      : audio.ended
        ? 'ended'
        : audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
          ? 'ready'
          : 'buffering',
    positionMs: positionMs(),
    durationMs: durationMs(),
    favorite: session.favorite,
  });

  const emitState = () => {
    if (session.trackId) states.emit(snapshot());
  };
  for (const event of ['playing', 'pause', 'waiting', 'canplay', 'seeked']) {
    listen(event, emitState);
  }
  listen('timeupdate', () => {
    if (!session.trackId) return;
    progress.emit({
      trackId: session.trackId,
      positionMs: positionMs(),
      durationMs: durationMs(),
      isPlaying: !audio.paused,
    });
  });
  listen('ended', () => {
    if (session.trackId) completion.emit(session.trackId);
  });
  listen('error', () => {
    if (!session.trackId) return;
    const message = audio.error?.message || 'Playback error';
    // Reporting this makes the app look the song up again, or skip it. The same
    // address costs nothing to try once more while no sound was heard yet.
    if (session.retried || audio.currentTime > 0) {
      errors.emit(message);
      return;
    }
    session.retried = true;
    const failed = audio.src;
    setTimeout(() => {
      if (!session.trackId || audio.src !== failed) return;
      audio.load();
      if (session.wantsToPlay) void audio.play().catch(() => {});
    }, RETRY_DELAY_MS);
  });

  return {
    available: () => true,
    load: async (id, uri) => {
      session.trackId = id;
      session.wantsToPlay = false;
      session.retried = false;
      audio.src = uri;
      audio.load();
    },
    play: async () => {
      session.wantsToPlay = true;
      // Like Media3, a source that cannot be played is reported by the error
      // event only, and one replaced by a newer load is no failure at all.
      const started = audio.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
      });
      // The browser answers only once audio arrives. Waiting that long would
      // hold up a skip; a refusal to autoplay comes at once.
      await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 50))]);
    },
    pause: async () => {
      session.wantsToPlay = false;
      audio.pause();
    },
    seekTo: async (ms) => {
      audio.currentTime = ms / 1000;
    },
    stop: async () => {
      session.trackId = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    },
    requestNotificationPermission: async () => {},
    getState: async () => snapshot(),
    setFavorite: async (value) => {
      session.favorite = value;
    },
    addProgressListener: progress.add,
    addCompletionListener: completion.add,
    addErrorListener: errors.add,
    addStateListener: states.add,
    addCommandListener: () => () => {},
  };
}
