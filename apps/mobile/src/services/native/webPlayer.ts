/**
 * Browser stand-in for SincPlayer: an <audio> element that reports the same
 * events as the Media3 service, so the player, queue and lyrics screens can be
 * exercised on localhost. No lock screen or audio focus. As in the service, a
 * crossfade starts the next song in a second element, which then takes over.
 *
 * Saving a file makes the dev server run this code again in an open page. Like
 * the Media3 service, the session outlives that: the new code takes over the
 * song that is playing, and only the new code hears from it. A second <audio>
 * would play on with nothing on screen able to stop it.
 */
import { crossfadeGains, crossfadeLengthMs } from '../player/crossfade';
import type {
  NativeCrossfade,
  NativePlaybackState,
  NativePlayerModule,
  NativeProgressEvent,
} from './types';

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

const FADE_STEP_MS = 40;
/** How early the next song is loaded for a crossfade. */
const PREPARE_AHEAD_MS = 10_000;

interface Next {
  trackId: string;
  uri: string;
  continuesAlbum: boolean;
  /** Loaded and silent, once the current song is nearly over. */
  audio?: HTMLAudioElement;
}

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
  /** Replaced by the element of the next song in a crossfade. */
  let { audio } = session;
  const listeners: [event: string, listener: () => void][] = [];
  const connect = (element: HTMLAudioElement) => {
    for (const [event, listener] of listeners) {
      element.addEventListener(
        event,
        // An element that only fades out has nothing to say any more.
        () => {
          if (element === audio) listener();
        },
        { signal: listening.signal }
      );
    }
  };
  const listen = (event: string, listener: () => void) => {
    listeners.push([event, listener]);
  };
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
    planFade();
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

  connect(audio);

  let crossfade: NativeCrossfade | null = null;
  let next: Next | null = null;
  let fade: { old: HTMLAudioElement; timer: ReturnType<typeof setInterval> } | null = null;
  /** Already playing because of a crossfade, so loading it changes nothing. */
  let takenOver: string | null = null;

  const silence = (element: HTMLAudioElement | undefined) => {
    if (!element) return;
    element.pause();
    element.removeAttribute('src');
    element.load();
  };
  const endFade = () => {
    if (!fade) return;
    clearInterval(fade.timer);
    silence(fade.old);
    fade = null;
    audio.volume = 1;
  };
  const setNext = (value: Next | null) => {
    silence(next?.audio);
    next = value;
  };
  session.release = () => {
    listening.abort();
    endFade();
    setNext(null);
  };

  const startFade = (
    incoming: HTMLAudioElement,
    lengthMs: number,
    style: NativeCrossfade['style']
  ) => {
    const finished = session.trackId;
    const old = audio;
    takenOver = session.trackId = next?.trackId ?? null;
    next = null;
    session.audio = audio = incoming;
    session.retried = false;
    connect(audio);
    void audio.play().catch(() => {});
    const startedAt = Date.now();
    const step = () => {
      const progress = (Date.now() - startedAt) / lengthMs;
      if (progress >= 1) return endFade();
      const gains = crossfadeGains(style, progress);
      old.volume = gains.outgoing;
      audio.volume = gains.incoming;
    };
    fade = { old, timer: setInterval(step, FADE_STEP_MS) };
    if (finished) completion.emit(finished);
  };

  /** Runs with every progress event; those are frequent enough to start on time. */
  function planFade() {
    if (!crossfade?.enabled || !next || fade || audio.paused) return;
    if (crossfade.keepAlbums && next.continuesAlbum) return;
    const nextMs = (next.audio?.duration ?? 0) * 1000;
    const length = crossfadeLengthMs(crossfade.durationMs, durationMs(), nextMs);
    const remaining = durationMs() - positionMs();
    if (length === 0 || remaining > length + PREPARE_AHEAD_MS) return;
    if (!next.audio) {
      next.audio = new Audio();
      next.audio.volume = 0;
      next.audio.src = next.uri;
      next.audio.load();
    } else if (
      remaining <= length &&
      remaining > 500 &&
      next.audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
    ) {
      startFade(next.audio, Math.min(length, remaining), crossfade.style);
    }
  }

  return {
    available: () => true,
    setCrossfade: async (settings) => {
      crossfade = settings;
    },
    prepareNext: async (trackId, uri, _mimeType, metadata) => {
      if (next?.trackId !== trackId || next.uri !== uri) {
        setNext({ trackId, uri, continuesAlbum: metadata?.continuesAlbum === true });
      }
      return true;
    },
    clearNext: async () => setNext(null),
    load: async (id, uri) => {
      if (takenOver === id) {
        takenOver = null;
        return;
      }
      takenOver = null;
      endFade();
      setNext(null);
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
      endFade();
    },
    seekTo: async (ms) => {
      audio.currentTime = ms / 1000;
    },
    stop: async () => {
      session.trackId = null;
      takenOver = null;
      endFade();
      setNext(null);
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
