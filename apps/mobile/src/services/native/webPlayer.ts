/**
 * Browser stand-in for SincPlayer: a single <audio> element that reports the
 * same events as the Media3 service, so the player, queue and lyrics screens
 * can be exercised on localhost. No preloading, lock screen or audio focus.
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

export function createWebPlayer(): NativePlayerModule {
  const audio = new Audio();
  const progress = emitter<NativeProgressEvent>();
  const completion = emitter<string>();
  const errors = emitter<string>();
  const states = emitter<NativePlaybackState>();
  let trackId: string | null = null;
  let favorite = false;

  const positionMs = () => Math.round(audio.currentTime * 1000);
  const durationMs = () =>
    Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0;

  const snapshot = (): NativePlaybackState => ({
    trackId,
    isPlaying: !audio.paused && !audio.ended,
    playbackState: !trackId
      ? 'idle'
      : audio.ended
        ? 'ended'
        : audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA
          ? 'ready'
          : 'buffering',
    positionMs: positionMs(),
    durationMs: durationMs(),
    favorite,
  });

  const emitState = () => {
    if (trackId) states.emit(snapshot());
  };
  for (const event of ['playing', 'pause', 'waiting', 'canplay', 'seeked']) {
    audio.addEventListener(event, emitState);
  }
  audio.addEventListener('timeupdate', () => {
    if (!trackId) return;
    progress.emit({
      trackId,
      positionMs: positionMs(),
      durationMs: durationMs(),
      isPlaying: !audio.paused,
    });
  });
  audio.addEventListener('ended', () => {
    if (trackId) completion.emit(trackId);
  });
  audio.addEventListener('error', () => {
    if (trackId) errors.emit(audio.error?.message || 'Playback error');
  });

  return {
    available: () => true,
    load: async (id, uri) => {
      trackId = id;
      audio.src = uri;
      audio.load();
    },
    play: () => audio.play(),
    pause: async () => audio.pause(),
    seekTo: async (ms) => {
      audio.currentTime = ms / 1000;
    },
    stop: async () => {
      trackId = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    },
    requestNotificationPermission: async () => {},
    getState: async () => snapshot(),
    setFavorite: async (value) => {
      favorite = value;
    },
    addProgressListener: progress.add,
    addCompletionListener: completion.add,
    addErrorListener: errors.add,
    addStateListener: states.add,
    addCommandListener: () => () => {},
  };
}
