import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import type {
  NativeDownloaderModule,
  NativePlaybackMetrics,
  NativePlaybackState,
  NativePlayerCommandEvent,
  NativePlayerModule,
  NativeProgressEvent,
} from '../native/types';
import { playerService } from './PlayerService';
import { selectCurrentTrack, selectIsPreview, usePlayerStore } from './playerStore';
import { usePlayerProgressStore } from './playerProgressStore';
import { useLibraryStore } from '../library/libraryStore';
import { useDownloadsStore, type DownloadRecord } from '../library/downloadsStore';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useCrossfade } from './crossfade';

// The native keystore is unavailable under Node; keep anything that reaches
// for it inert.
vi.mock('react-native-keychain', () => ({
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whitelist' },
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET: 'biometryCurrentSet' },
  setGenericPassword: vi.fn(async () => ({ service: 'default', storage: 'keychain' })),
  getGenericPassword: vi.fn(async () => false),
  resetGenericPassword: vi.fn(async () => true),
}));

type ProgressListener = (event: NativeProgressEvent) => void;
type CompletionListener = (trackId: string) => void;
type ErrorListener = (message: string, trackId?: string) => void;
type StateListener = (event: NativePlaybackState) => void;
type CommandListener = (event: NativePlayerCommandEvent) => void;
type MetricsListener = (event: NativePlaybackMetrics) => void;

const {
  progressListeners,
  completionListeners,
  errorListeners,
  stateListeners,
  commandListeners,
  metricsListeners,
  fakePlayer,
  fakeDownloader,
  fakeYt,
  resolvePlayback,
  rejectQuickSource,
} = vi.hoisted(() => {
  const progressListeners: ProgressListener[] = [];
  const completionListeners: CompletionListener[] = [];
  const errorListeners: ErrorListener[] = [];
  const stateListeners: StateListener[] = [];
  const commandListeners: CommandListener[] = [];
  const metricsListeners: MetricsListener[] = [];
  const resolvePlayback = vi.fn();
  const rejectQuickSource = vi.fn();

  const fakePlayer: NativePlayerModule = {
    available: () => true,
    load: vi.fn(async () => {}),
    prepareNext: vi.fn(async () => true),
    clearNext: vi.fn(async () => {}),
    setCrossfade: vi.fn(async () => {}),
    preloadStream: vi.fn(async () => true),
    cancelPreload: vi.fn(async () => {}),
    cancelPreloads: vi.fn(async () => {}),
    getMetrics: vi.fn(async () => null),
    play: vi.fn(async () => {}),
    pause: vi.fn(async () => {}),
    seekTo: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    addProgressListener: (listener) => {
      progressListeners.push(listener);
      return () => {};
    },
    addCompletionListener: (listener) => {
      completionListeners.push(listener);
      return () => {};
    },
    addErrorListener: (listener) => {
      errorListeners.push(listener);
      return () => {};
    },
    addStateListener: (listener) => {
      stateListeners.push(listener);
      return () => {};
    },
    addCommandListener: (listener) => {
      commandListeners.push(listener);
      return () => {};
    },
    addMetricsListener: (listener) => {
      metricsListeners.push(listener);
      return () => {};
    },
    requestNotificationPermission: vi.fn(async () => {}),
    getState: vi.fn(async () => ({
      trackId: null,
      isPlaying: false,
      playbackState: 'idle' as const,
      positionMs: 0,
      durationMs: 0,
      favorite: false,
      shuffle: false,
      repeat: 'off' as const,
    })),
    setFavorite: vi.fn(async () => {}),
  };

  const fakeDownloader: NativeDownloaderModule = {
    available: () => false,
    download: async () => {
      throw new Error('unavailable');
    },
    remove: async () => {},
    addProgressListener: () => () => {},
  };

  const fakeYt = {
    available: () => true,
    resolveStream: async () => null,
    resolveByQuery: async () => null,
    prefetch: vi.fn(async () => true),
    download: async () => null,
  };

  return {
    progressListeners,
    completionListeners,
    errorListeners,
    stateListeners,
    commandListeners,
    metricsListeners,
    fakePlayer,
    fakeDownloader,
    fakeYt,
    resolvePlayback,
    rejectQuickSource,
  };
});

const { similarSongsFor } = vi.hoisted(() => ({
  similarSongsFor: vi.fn(async (): Promise<CanonicalTrack[]> => []),
}));
vi.mock('./autoplay', () => ({ similarSongsFor }));

vi.mock('../../api/music', () => ({
  musicApi: { resolvePlaybackForTrack: resolvePlayback, rejectQuickSource },
}));

vi.mock('../native', () => ({
  nativeBridge: {
    player: fakePlayer,
    downloader: fakeDownloader,
    yt: fakeYt,
    downloads: {
      available: () => false,
      addActionListener: vi.fn(() => () => {}),
      addYtProgressListener: vi.fn(() => () => {}),
    },
  },
}));

function track(id: string): CanonicalTrack {
  return {
    id,
    title: `Track ${id}`,
    artists: [{ id: `a-${id}`, name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 1000,
    artworkUrl: undefined,
    providerIds: { itunes: id },
    explicit: false,
  };
}

function makeResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/** Stubs the local playback resolver for the given tracks and blocks all real HTTP. */
function stubResolvePlayback(tracks: CanonicalTrack[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => makeResponse({ message: 'not found' }, 404))
  );
  resolvePlayback.mockReset();
  resolvePlayback.mockImplementation(async (t: CanonicalTrack) => {
    const match = tracks.find((c) => c.id === t.id);
    if (!match) throw new Error('no stream');
    return {
      uri: `https://example.com/${match.id}.m3u8`,
      mimeType: 'application/vnd.apple.mpegurl',
      quality: 'high' as const,
      provider: 'ytdlp' as const,
    };
  });
}

/** Simulates the native player reporting that playback actually started. */
function emitStartedPlaying() {
  progressListeners.forEach((l) =>
    l({ trackId: 'itunes:1', positionMs: 400, durationMs: 1000, isPlaying: true })
  );
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  storage.remove(STORAGE_KEYS.STREAM_CACHE);
  playerService.resetTransientState();
  similarSongsFor.mockReset().mockResolvedValue([]);
  vi.mocked(fakePlayer.load).mockClear();
  vi.mocked(fakePlayer.prepareNext!).mockClear();
  vi.mocked(fakePlayer.clearNext!).mockClear();
  vi.mocked(fakePlayer.preloadStream!).mockClear();
  vi.mocked(fakePlayer.cancelPreload!).mockClear();
  vi.mocked(fakePlayer.cancelPreloads!).mockClear();
  vi.mocked(fakePlayer.play).mockClear();
  vi.mocked(fakePlayer.pause).mockClear();
  vi.mocked(fakePlayer.stop).mockClear();
  vi.mocked(fakePlayer.seekTo).mockClear();
  vi.mocked(fakePlayer.getState).mockClear();
  vi.mocked(fakePlayer.setFavorite).mockClear();
  usePlayerStore.setState({
    status: 'idle',
    queue: [],
    currentIndex: -1,
    shuffle: 'off',
    repeat: 'off',
    errorMessage: null,
  });
  usePlayerProgressStore.setState({ positionMs: 0, durationMs: 0 });
  useLibraryStore.setState({
    favoriteTracks: [],
    favoriteIds: new Set<string>(),
    skipStats: {},
  });
  // Zustand store reset above is a test artifact; it must not count as a real
  // library favorite change.
  vi.mocked(fakePlayer.setFavorite).mockClear();
});

describe('playerService', () => {
  it('isNativeAvailable reflects the bridge', () => {
    expect(playerService.isNativeAvailable).toBe(true);
  });

  it('playQueue resolves the stream, loads and plays the native track', async () => {
    stubResolvePlayback([track('itunes:1')]);

    await playerService.playQueue([track('itunes:1')]);

    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledWith(
      'itunes:1',
      'https://example.com/itunes:1.m3u8',
      'application/vnd.apple.mpegurl',
      undefined,
      {
        albumTitle: undefined,
        title: 'Track itunes:1',
        artist: 'Artist',
        artworkUrl: undefined,
        durationMs: 1000,
        favorite: false,
      }
    );
    expect(vi.mocked(fakePlayer.play)).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('playTrack queues a single track and loads it', async () => {
    stubResolvePlayback([track('itunes:1')]);

    await playerService.playTrack(track('itunes:1'));

    expect(usePlayerStore.getState().queue).toHaveLength(1);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
  });

  it('pre-resolves the next queued track into the stream cache', async () => {
    stubResolvePlayback([track('itunes:warm-1'), track('itunes:warm-2')]);

    await playerService.playQueue([track('itunes:warm-1'), track('itunes:warm-2')]);
    await flush();

    const cache = storage.getObject<Record<string, { uri: string }>>(STORAGE_KEYS.STREAM_CACHE);
    expect(cache?.['itunes:warm-2']?.uri).toBe('https://example.com/itunes:warm-2.m3u8');
  });

  it('progress events update the store and promote loading to playing', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    usePlayerStore.setState({ status: 'loading' });

    emitStartedPlaying();

    const state = usePlayerStore.getState();
    expect(usePlayerProgressStore.getState().positionMs).toBe(400);
    expect(usePlayerProgressStore.getState().durationMs).toBe(1000);
    expect(state.status).toBe('playing');
  });

  it('progress events never downgrade playing to paused', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    usePlayerStore.setState({ status: 'playing' });

    progressListeners.forEach((l) =>
      l({ trackId: 'itunes:1', positionMs: 400, durationMs: 1000, isPlaying: false })
    );

    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('native transport snapshots sync notification pauses into the store', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    expect(usePlayerStore.getState().status).toBe('playing');

    stateListeners.forEach((l) =>
      l({
        trackId: 'itunes:1',
        isPlaying: false,
        playbackState: 'ready',
        positionMs: 250,
        durationMs: 1000,
      })
    );

    expect(usePlayerStore.getState().status).toBe('paused');
    expect(usePlayerProgressStore.getState().positionMs).toBe(250);
  });

  it('native transport snapshots sync notification playback into the store', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    usePlayerStore.setState({ status: 'paused' });

    stateListeners.forEach((l) =>
      l({
        trackId: 'itunes:1',
        isPlaying: true,
        playbackState: 'ready',
        positionMs: 250,
        durationMs: 1000,
      })
    );

    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('notification favorite toggles the library store and mirrors the heart', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    expect(useLibraryStore.getState().isFavorite('itunes:1')).toBe(false);

    commandListeners.forEach((l) => l({ command: 'favorite', trackId: 'itunes:1' }));
    await flush();

    expect(useLibraryStore.getState().isFavorite('itunes:1')).toBe(true);
    expect(vi.mocked(fakePlayer.setFavorite)).toHaveBeenCalledWith(true);
  });

  it('ignores favorite commands from a superseded track', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    await playerService.next();
    expect(useLibraryStore.getState().isFavorite('itunes:2')).toBe(false);

    commandListeners.forEach((l) => l({ command: 'favorite', trackId: 'itunes:1' }));
    await flush();

    expect(useLibraryStore.getState().isFavorite('itunes:2')).toBe(false);
    expect(useLibraryStore.getState().isFavorite('itunes:1')).toBe(false);
    expect(vi.mocked(fakePlayer.setFavorite)).not.toHaveBeenCalled();
  });

  it('completion advances to the next track in the queue', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    emitStartedPlaying();

    completionListeners.forEach((l) => l('itunes:1'));
    await flush();

    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenLastCalledWith(
      'itunes:2',
      'https://example.com/itunes:2.m3u8',
      'application/vnd.apple.mpegurl',
      undefined,
      expect.objectContaining({ title: 'Track itunes:2' })
    );
  });

  it('completion with repeat one reloads the same track', async () => {
    const t1 = track('itunes:1');
    stubResolvePlayback([t1]);
    await playerService.playQueue([t1]);
    usePlayerStore.getState().setRepeat('one');
    emitStartedPlaying();

    completionListeners.forEach((l) => l('itunes:1'));
    await flush();

    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(2);
  });

  describe('when the queue runs out', () => {
    const similar = [track('itunes:8'), track('itunes:9')];
    const queueIds = () => usePlayerStore.getState().queue.map((entry) => entry.id);

    it('lines up similar songs while the last song still plays', async () => {
      stubResolvePlayback([track('itunes:1'), ...similar]);
      similarSongsFor.mockResolvedValueOnce(similar);
      await playerService.playQueue([track('itunes:1')]);
      await flush();

      expect(queueIds()).toEqual(['itunes:1', 'itunes:8', 'itunes:9']);
      expect(usePlayerStore.getState().currentIndex).toBe(0);
    });

    it('keeps playing when the answer arrives only after the last song ended', async () => {
      stubResolvePlayback([track('itunes:1'), ...similar]);
      let answer: (songs: CanonicalTrack[]) => void = () => undefined;
      similarSongsFor.mockReturnValue(
        new Promise<CanonicalTrack[]>((resolve) => {
          answer = resolve;
        })
      );
      await playerService.playQueue([track('itunes:1')]);
      emitStartedPlaying();
      completionListeners.forEach((l) => l('itunes:1'));
      await flush();
      answer(similar);
      await flush();
      await flush();

      expect(queueIds()).toEqual(['itunes:1', 'itunes:8', 'itunes:9']);
      expect(selectCurrentTrack(usePlayerStore.getState())?.id).toBe('itunes:8');
      expect(usePlayerStore.getState().status).toBe('playing');
    });

    it('plays songs the listener queues before the similar ones', async () => {
      stubResolvePlayback([track('itunes:1'), track('itunes:2'), ...similar]);
      similarSongsFor.mockResolvedValueOnce(similar);
      await playerService.playQueue([track('itunes:1')]);
      await flush();
      await playerService.addToQueue(track('itunes:2'));

      expect(queueIds()).toEqual(['itunes:1', 'itunes:2', 'itunes:8', 'itunes:9']);
    });

    it('adds nothing when repeating or when the queue was replaced meanwhile', async () => {
      stubResolvePlayback([track('itunes:1'), track('itunes:2'), track('itunes:3')]);
      usePlayerStore.setState({ repeat: 'all' });
      await playerService.playQueue([track('itunes:1')]);
      await flush();
      expect(similarSongsFor).not.toHaveBeenCalled();

      usePlayerStore.setState({ repeat: 'off' });
      let answer: (songs: CanonicalTrack[]) => void = () => undefined;
      similarSongsFor.mockReturnValueOnce(
        new Promise<CanonicalTrack[]>((resolve) => {
          answer = resolve;
        })
      );
      await playerService.playQueue([track('itunes:2')]);
      await playerService.playQueue([track('itunes:3')]);
      answer(similar);
      await flush();
      expect(queueIds()).toEqual(['itunes:3']);
    });
  });

  it('completion of the last track keeps the session alive for the lockscreen', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    emitStartedPlaying();

    completionListeners.forEach((l) => l('itunes:1'));
    await flush();

    expect(usePlayerStore.getState().status).toBe('ended');
    // Native must NOT tear down the service: the media session has to survive
    // so the notification/lockscreen controls remain after the queue ends.
    expect(vi.mocked(fakePlayer.stop)).not.toHaveBeenCalled();
  });

  it('next on the last track pauses but keeps the media session alive', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);

    await playerService.next();

    expect(usePlayerStore.getState().status).toBe('ended');
    expect(vi.mocked(fakePlayer.pause)).toHaveBeenCalled();
    expect(vi.mocked(fakePlayer.stop)).not.toHaveBeenCalled();
  });

  it('completion before playback started surfaces an error instead of advancing', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);

    completionListeners.forEach((l) => l('itunes:1'));
    await flush();

    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(usePlayerStore.getState().status).toBe('error');
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fakePlayer.stop)).toHaveBeenCalled();
  });

  it('a completion for a non-current track is ignored', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    emitStartedPlaying();

    completionListeners.forEach((l) => l('itunes:2'));
    await flush();

    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
  });

  it('togglePlayPause pauses a playing track', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    expect(usePlayerStore.getState().status).toBe('playing');

    await playerService.togglePlayPause();

    expect(vi.mocked(fakePlayer.pause)).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().status).toBe('paused');
  });

  it('togglePlayPause resumes a paused track', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);
    await playerService.togglePlayPause();
    expect(usePlayerStore.getState().status).toBe('paused');

    await playerService.togglePlayPause();

    expect(vi.mocked(fakePlayer.play)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('next advances and loads the following track', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    emitStartedPlaying();

    await playerService.next();

    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(2);
  });

  it('only records manual skips near the beginning of a track', async () => {
    useLibraryStore.setState({ skipStats: {} });
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);

    usePlayerProgressStore.setState({ positionMs: 500, durationMs: 200_000 });
    await playerService.next();
    expect(useLibraryStore.getState().skipStats['itunes:1']).toBe(1);

    usePlayerProgressStore.setState({ positionMs: 190_000, durationMs: 200_000 });
    await playerService.next();
    expect(useLibraryStore.getState().skipStats['itunes:2']).toBeUndefined();
  });

  it('a lock-screen next command advances the queue', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    emitStartedPlaying();

    commandListeners.forEach((l) => l({ command: 'next' }));
    await flush();

    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(2);
  });

  it('a lock-screen previous command goes back in the queue', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks, 1);
    emitStartedPlaying();

    commandListeners.forEach((l) => l({ command: 'previous' }));
    await flush();

    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(2);
  });

  it('previous clamps at the first track', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks, 1);
    emitStartedPlaying();

    await playerService.previous();

    expect(usePlayerStore.getState().currentIndex).toBe(0);
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(2);
  });

  it('seekTo updates the store and the native player', async () => {
    stubResolvePlayback([track('itunes:1')]);
    await playerService.playQueue([track('itunes:1')]);

    await playerService.seekTo(30000);

    expect(usePlayerProgressStore.getState().positionMs).toBe(30000);
    expect(vi.mocked(fakePlayer.seekTo)).toHaveBeenCalledWith(30000);
  });

  it('a failed stream resolve surfaces an error', async () => {
    stubResolvePlayback([track('itunes:1')]);
    resolvePlayback.mockRejectedValue(new Error('no stream'));

    await playerService.playTrack(track('itunes:1'));

    expect(usePlayerStore.getState().status).toBe('error');
    expect(usePlayerStore.getState().errorMessage).toBe('no stream');
    expect(vi.mocked(fakePlayer.load)).not.toHaveBeenCalled();
  });

  it('does not repeat a definitive no-source resolve', async () => {
    stubResolvePlayback([track('itunes:1')]);
    resolvePlayback.mockRejectedValue(new Error('No playable source found'));

    await playerService.playTrack(track('itunes:1'));

    expect(resolvePlayback).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().status).toBe('error');
  });

  it('retries a flaky resolve before playing', async () => {
    stubResolvePlayback([track('itunes:1')]);
    resolvePlayback
      .mockRejectedValueOnce(new Error('flaky dns'))
      .mockRejectedValueOnce(new Error('flaky dns'));

    await playerService.playTrack(track('itunes:1'));

    // Two transient failures, then the stub's success path wins.
    expect(resolvePlayback).toHaveBeenCalledTimes(3);
    expect(usePlayerStore.getState().status).toBe('playing');
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a superseded resolve when skipping', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => makeResponse({ message: 'not found' }, 404))
    );
    resolvePlayback.mockReset();
    resolvePlayback.mockImplementation(
      (t: CanonicalTrack, signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          if (t.id === 'itunes:2') {
            resolve({
              uri: 'https://example.com/itunes:2.m3u8',
              mimeType: 'application/vnd.apple.mpegurl',
              quality: 'high',
              provider: 'ytdlp',
            });
            return;
          }
          // The first track's resolve hangs until the skip aborts it.
          signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        })
    );

    const first = playerService.playQueue([track('itunes:1'), track('itunes:2')]);
    await flush();
    const skip = playerService.next();
    await Promise.all([first, skip]);

    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fakePlayer.load).mock.calls[0][0]).toBe('itunes:2');
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('pauses even while a track is still resolving', async () => {
    stubResolvePlayback([track('itunes:1')]);
    usePlayerStore.setState({
      status: 'loading',
      queue: [track('itunes:1')],
      currentIndex: 0,
    });

    await playerService.togglePlayPause();

    expect(usePlayerStore.getState().status).toBe('paused');
    expect(vi.mocked(fakePlayer.pause)).toHaveBeenCalled();
  });

  it('resets stale progress when a new track loads', async () => {
    stubResolvePlayback([track('itunes:1')]);
    usePlayerProgressStore.setState({ positionMs: 200000, durationMs: 300000 });

    await playerService.playTrack(track('itunes:1'));

    expect(usePlayerProgressStore.getState().positionMs).toBe(0);
    expect(usePlayerProgressStore.getState().durationMs).toBe(1000);
  });

  it('plays a fresh cached stream instantly without resolving', async () => {
    stubResolvePlayback([track('itunes:1')]);
    storage.setObject(STORAGE_KEYS.STREAM_CACHE, {
      'itunes:1': { uri: 'https://cdn.example/a.m4a', mimeType: 'audio/mp4', at: Date.now() },
    });

    await playerService.playTrack(track('itunes:1'));

    expect(resolvePlayback).not.toHaveBeenCalled();
    expect(vi.mocked(fakePlayer.load)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fakePlayer.load).mock.calls[0][1]).toBe('https://cdn.example/a.m4a');
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('drops a dead cached stream and resolves fresh', async () => {
    stubResolvePlayback([track('itunes:1')]);
    storage.setObject(STORAGE_KEYS.STREAM_CACHE, {
      'itunes:1': { uri: 'https://cdn.example/dead.m4a', mimeType: 'audio/mp4', at: Date.now() },
    });

    await playerService.playTrack(track('itunes:1'));
    expect(usePlayerStore.getState().status).toBe('playing');

    playerService.initialize();
    errorListeners.forEach((l) => l('403 Forbidden'));
    await new Promise((r) => setTimeout(r, 50));

    expect(resolvePlayback).toHaveBeenCalled();
    const cache = storage.getObject<Record<string, { uri: string }>>(STORAGE_KEYS.STREAM_CACHE);
    expect(cache?.['itunes:1']?.uri).toBe('https://example.com/itunes:1.m3u8');
  });

  it('ignores the old song and silences it while the next one resolves', async () => {
    const [a, b] = [track('itunes:old'), track('itunes:new')];
    stubResolvePlayback([a, b]);
    await playerService.playQueue([a, b]);
    await flush();
    // Drop the prefetched stream so the skip takes the slow resolve path.
    storage.remove(STORAGE_KEYS.STREAM_CACHE);
    vi.mocked(fakePlayer.pause).mockClear();
    let release: (value: unknown) => void = () => {};
    resolvePlayback.mockImplementation(() => new Promise((resolve) => (release = resolve)));

    const skip = playerService.next();
    await flush();
    progressListeners.forEach((l) =>
      l({ trackId: 'itunes:old', positionMs: 90_000, durationMs: 200_000, isPlaying: true })
    );
    errorListeners.forEach((l) => l('late error', 'itunes:old'));

    expect(vi.mocked(fakePlayer.pause)).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().status).toBe('loading');
    expect(usePlayerProgressStore.getState().positionMs).toBe(0);
    release({ uri: 'https://example.com/new.m4a', mimeType: 'audio/mp4' });
    await skip;
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('skips a dead song and says which one', async () => {
    const [dead, good] = [track('itunes:dead'), track('itunes:good')];
    stubResolvePlayback([good]);
    resolvePlayback.mockImplementation(async (t: CanonicalTrack) => {
      if (t.id === dead.id) throw new Error('No playable source was found');
      return { uri: 'https://example.com/good.m4a', mimeType: 'audio/mp4' };
    });
    const skipped: string[] = [];
    const unsubscribe = playerService.addTrackSkippedListener((t) => skipped.push(t.id));

    await playerService.playQueue([dead, good]);
    unsubscribe();

    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(usePlayerStore.getState().status).toBe('playing');
    expect(skipped).toEqual(['itunes:dead']);
  });

  it('skips when the native player reports an error', async () => {
    const [a, b] = [track('itunes:n1'), track('itunes:n2')];
    stubResolvePlayback([a, b]);
    await playerService.playQueue([a, b]);

    errorListeners.forEach((l) => l('Source error', 'itunes:n1'));
    await new Promise((r) => setTimeout(r, 30));

    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('stops after three dead songs in a row', async () => {
    const all = ['d1', 'd2', 'd3', 'd4', 'd5'].map((id) => track(id));
    stubResolvePlayback([]);
    resolvePlayback.mockRejectedValue(new Error('No playable source was found'));

    await playerService.playQueue(all);

    expect(usePlayerStore.getState().currentIndex).toBe(2);
    expect(usePlayerStore.getState().status).toBe('error');
  });

  it('does not skip on repeat one or at the end of the queue', async () => {
    const all = [track('e1'), track('e2')];
    stubResolvePlayback([]);
    resolvePlayback.mockRejectedValue(new Error('No playable source was found'));
    usePlayerStore.getState().setRepeat('one');
    await playerService.playQueue(all);
    expect(usePlayerStore.getState().currentIndex).toBe(0);

    usePlayerStore.getState().setRepeat('off');
    await playerService.playQueue(all, 1);
    expect(usePlayerStore.getState().currentIndex).toBe(1);
    expect(usePlayerStore.getState().status).toBe('error');
    expect(usePlayerStore.getState().errorMessage).toBe('No playable source was found');
  });

  it('native errors surface into the store', async () => {
    playerService.initialize();
    errorListeners.forEach((l) => l('Player crashed'));

    expect(usePlayerStore.getState().status).toBe('error');
    expect(usePlayerStore.getState().errorMessage).toBe('Player crashed');
  });

  it('records playStats and artistPlayStats only after reaching at least 50% of the song', async () => {
    stubResolvePlayback([track('itunes:50')]);
    useLibraryStore.setState({ playStats: {}, artistPlayStats: {} });

    await playerService.playTrack(track('itunes:50'));
    playerService.initialize();

    // Progress at 20% (< 50%)
    progressListeners.forEach((l) =>
      l({
        trackId: 'itunes:50',
        positionMs: 20_000,
        durationMs: 100_000,
        isPlaying: true,
      })
    );

    // Most played stats should NOT be bumped yet
    expect(useLibraryStore.getState().playStats['itunes:50']).toBeUndefined();
    expect(useLibraryStore.getState().artistPlayStats['Solo Artist']).toBeUndefined();

    // Progress reaches 50%
    progressListeners.forEach((l) =>
      l({
        trackId: 'itunes:50',
        positionMs: 50_000,
        durationMs: 100_000,
        isPlaying: true,
      })
    );

    // Most played stats should now be credited!
    expect(useLibraryStore.getState().playStats['itunes:50']?.count).toBe(1);
    expect(useLibraryStore.getState().artistPlayStats['Artist']).toBe(1);

    // Later progress at 80% should not double-count
    progressListeners.forEach((l) =>
      l({
        trackId: 'itunes:50',
        positionMs: 80_000,
        durationMs: 100_000,
        isPlaying: true,
      })
    );
    expect(useLibraryStore.getState().playStats['itunes:50']?.count).toBe(1);
  });

  it('prepares the following track natively after a load', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);

    await playerService.playQueue(tracks);

    await vi.waitFor(() =>
      expect(fakePlayer.prepareNext).toHaveBeenCalledWith(
        'itunes:2',
        'https://example.com/itunes:2.m3u8',
        'application/vnd.apple.mpegurl',
        expect.objectContaining({ title: 'Track itunes:2' })
      )
    );
  });

  it('tells the native player how to blend songs, and which belong together', async () => {
    const album = { id: 'album:1', title: 'Album' } as CanonicalTrack['album'];
    const tracks = [track('itunes:1'), track('itunes:2'), track('itunes:3')].map((item, index) =>
      index < 2 ? { ...item, album } : item
    );
    stubResolvePlayback(tracks);
    playerService.initialize();

    useCrossfade.setState({ enabled: true, seconds: 8, style: 'soft', keepAlbums: true });
    expect(fakePlayer.setCrossfade).toHaveBeenLastCalledWith({
      enabled: true,
      durationMs: 8000,
      style: 'soft',
      keepAlbums: true,
    });

    await playerService.playQueue(tracks);
    await vi.waitFor(() =>
      expect(vi.mocked(fakePlayer.prepareNext!).mock.calls.at(-1)).toEqual([
        'itunes:2',
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ continuesAlbum: true }),
      ])
    );
  });

  it('byte-preloads warmed tracks beyond the native next item', async () => {
    const tracks = [track('itunes:1'), track('itunes:2'), track('itunes:3')];
    stubResolvePlayback(tracks);

    await playerService.playQueue(tracks);

    await vi.waitFor(() =>
      expect(fakePlayer.preloadStream).toHaveBeenCalledWith(
        'https://example.com/itunes:3.m3u8',
        'application/vnd.apple.mpegurl'
      )
    );
    // The immediate next track is prepared by Media3; it must not be fetched twice.
    expect(fakePlayer.preloadStream).not.toHaveBeenCalledWith(
      'https://example.com/itunes:2.m3u8',
      expect.anything()
    );
  });

  it('clears the native next item when nothing follows', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    await vi.waitFor(() => expect(fakePlayer.prepareNext).toHaveBeenCalled());

    playerService.removeFromQueue(1);

    await vi.waitFor(() => expect(fakePlayer.clearNext).toHaveBeenCalled());
  });

  it('captures native latency metrics', async () => {
    const metrics: NativePlaybackMetrics = {
      trackId: 'itunes:1',
      preloaded: false,
      prepareMs: 120,
      playMs: 180,
      audibleMs: 240,
      rebufferCount: 0,
      rebufferMs: 0,
    };
    playerService.initialize();
    metricsListeners.forEach((l) => l(metrics));

    expect(playerService.getPlaybackMetrics()).toEqual(metrics);
  });

  it('cancels a byte warm when its track leaves the queue', async () => {
    const tracks = [track('itunes:1'), track('itunes:2'), track('itunes:3')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    await vi.waitFor(() =>
      expect(fakePlayer.preloadStream).toHaveBeenCalledWith(
        'https://example.com/itunes:3.m3u8',
        'application/vnd.apple.mpegurl'
      )
    );

    playerService.removeFromQueue(2);

    await vi.waitFor(() =>
      expect(fakePlayer.cancelPreload).toHaveBeenCalledWith('https://example.com/itunes:3.m3u8')
    );
  });

  it('cancels every byte warm when playback stops', async () => {
    const tracks = [track('itunes:1'), track('itunes:2'), track('itunes:3')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    await vi.waitFor(() => expect(fakePlayer.preloadStream).toHaveBeenCalled());

    await playerService.stop();

    expect(fakePlayer.cancelPreloads).toHaveBeenCalled();
  });

  it('does not prepare the same next track twice', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    await playerService.playQueue(tracks);
    await vi.waitFor(() => expect(fakePlayer.prepareNext).toHaveBeenCalledTimes(1));

    // A queue edit that leaves the same next item must not duplicate it.
    playerService.setShuffle(false);
    await flush();

    expect(fakePlayer.prepareNext).toHaveBeenCalledTimes(1);
  });

  it('prepares nothing for repeat one, and the chosen song for shuffle', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);

    usePlayerStore.setState({ repeat: 'one' });
    await playerService.playQueue(tracks);
    await flush();
    await flush();
    expect(fakePlayer.prepareNext).not.toHaveBeenCalled();

    usePlayerStore.setState({ repeat: 'off', shuffle: 'on' });
    const many = [...tracks, track('itunes:3'), track('itunes:4')];
    stubResolvePlayback(many);
    await playerService.playQueue(many);
    await vi.waitFor(() => expect(fakePlayer.prepareNext).toHaveBeenCalledTimes(1));
    await playerService.next();
    const prepared = vi.mocked(fakePlayer.prepareNext!).mock.calls[0][0];
    expect(selectCurrentTrack(usePlayerStore.getState())?.id).toBe(prepared);
  });

  it('prepares the first track when repeat all wraps the queue', async () => {
    const tracks = [track('itunes:1'), track('itunes:2')];
    stubResolvePlayback(tracks);
    usePlayerStore.setState({ repeat: 'all' });

    await playerService.playQueue(tracks, 1);

    await vi.waitFor(() =>
      expect(fakePlayer.prepareNext).toHaveBeenCalledWith(
        'itunes:1',
        'https://example.com/itunes:1.m3u8',
        'application/vnd.apple.mpegurl',
        expect.objectContaining({ title: 'Track itunes:1' })
      )
    );
  });
});

describe('downloaded songs', () => {
  const songs = [track('itunes:1'), track('itunes:2'), track('itunes:3')];
  const fileUri = (song: CanonicalTrack) => `file:///data/${song.id}.m4a`;
  const record = (song: CanonicalTrack): DownloadRecord => ({
    jobId: `dl-${song.id}`,
    track: song,
    phase: 'completed',
    progress: 100,
    createdAt: 1,
    localUri: fileUri(song),
  });
  const prepared = () => vi.mocked(fakePlayer.prepareNext!).mock.calls.map((call) => call[1]);

  beforeEach(() => {
    stubResolvePlayback(songs);
    useDownloadsStore.setState({ downloads: songs.map(record) });
  });
  afterEach(() => useDownloadsStore.setState({ downloads: [] }));

  it('prepares the next one from its file, without any lookup', async () => {
    await playerService.playQueue(songs);
    expect(prepared()).toEqual([fileUri(songs[1])]);
    await flush();
    expect(resolvePlayback).not.toHaveBeenCalled();
    expect(fakePlayer.preloadStream).not.toHaveBeenCalled();
  });

  it('switches without a loading state and records the skip after the load', async () => {
    await playerService.playQueue(songs);
    usePlayerProgressStore.setState({ positionMs: 500, durationMs: 200_000 });
    const seen: string[] = [];
    const stop = usePlayerProgressStore.subscribe(() =>
      seen.push(usePlayerStore.getState().status)
    );
    let skipsAtLoad = -1;
    vi.mocked(fakePlayer.load).mockImplementationOnce(async () => {
      skipsAtLoad = useLibraryStore.getState().skipStats[songs[0].id] ?? 0;
      seen.push(usePlayerStore.getState().status);
    });
    await playerService.next();
    stop();
    expect(seen.at(-1)).toBe('playing');
    expect(skipsAtLoad).toBe(0);
    expect(useLibraryStore.getState().skipStats[songs[0].id]).toBe(1);
  });

  it('records the skip before anything about the next song', async () => {
    await playerService.playQueue(songs);
    usePlayerProgressStore.setState({ positionMs: 500, durationMs: 200_000 });
    let skips = 0;
    vi.mocked(fakePlayer.load).mockImplementationOnce(async () => {
      progressListeners.forEach((listener) =>
        listener({ trackId: songs[1].id, positionMs: 100, durationMs: 1000, isPlaying: true })
      );
      skips = useLibraryStore.getState().skipStats[songs[0].id] ?? 0;
    });
    await playerService.next();
    expect(skips).toBe(1);
  });

  it('changes to the file once the next song is downloaded, and back', async () => {
    useDownloadsStore.setState({ downloads: [record(songs[0])] });
    await playerService.playQueue(songs);
    await vi.waitFor(() => expect(prepared()).toEqual(['https://example.com/itunes:2.m3u8']));
    useDownloadsStore.setState({ downloads: [record(songs[0]), record(songs[1])] });
    expect(prepared().at(-1)).toBe(fileUri(songs[1]));
    useDownloadsStore.setState({ downloads: [record(songs[0])] });
    await vi.waitFor(() => expect(prepared().at(-1)).toContain('https://'));
    expect(prepared()).toHaveLength(3);
  });
});

describe('downloaded file that cannot be played', () => {
  const song = track('itunes:local');
  const uri = 'content://media/external/audio/media/7';
  const save = (patch: Partial<DownloadRecord> = {}) =>
    useDownloadsStore.setState({
      downloads: [
        {
          jobId: 'dl-local',
          track: song,
          phase: 'completed',
          progress: 100,
          createdAt: 1,
          localUri: uri,
          publishedUri: uri,
          publishedName: 'Local.m4a',
          ...patch,
        },
      ],
    });
  const loaded = () => vi.mocked(fakePlayer.load).mock.calls.map((call) => call[1]);
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await flush();
  };

  beforeEach(() => {
    stubResolvePlayback([song]);
    fakeDownloader.publicCopyExists = vi.fn(async () => false);
  });

  it('streams the song and marks a deleted file as missing', async () => {
    save();
    await playerService.playQueue([song]);
    expect(loaded()).toEqual([uri]);
    expect(vi.mocked(fakePlayer.load).mock.calls[0][2]).toBe('audio/mp4');

    errorListeners.forEach((listener) => listener('source error', song.id));
    await settle();
    expect(loaded()).toEqual([uri, 'https://example.com/itunes:local.m3u8']);
    expect(useDownloadsStore.getState().getDownload(song.id)).toMatchObject({
      phase: 'failed',
      localUri: undefined,
    });
    expect(useDownloadsStore.getState().isDownloaded(song.id)).toBe(false);
  });

  it('keeps the download when it is unclear whether the file still exists', async () => {
    fakeDownloader.publicCopyExists = vi.fn(async () => null);
    save();
    await playerService.playQueue([song]);
    errorListeners.forEach((listener) => listener('source error', song.id));
    await settle();
    expect(loaded()[1]).toContain('https://');
    expect(useDownloadsStore.getState().getDownload(song.id)?.phase).toBe('completed');
  });

  it('goes back to the app copy when that one still exists', async () => {
    const privateCopy = 'file:///data/files/sinc_yt/local.m4a';
    save({ privateCopy });
    await playerService.playQueue([song]);
    errorListeners.forEach((listener) => listener('source error', song.id));
    await settle();
    expect(loaded()).toEqual([uri, privateCopy]);
  });
});

describe('quick lookups and warming', () => {
  const quick = (id: string) => ({
    uri: `https://quick.example/${id}`,
    mimeType: 'audio/mp4',
    quality: 'high',
    provider: 'youtube-music',
  });

  beforeEach(() => {
    stubResolvePlayback([]);
    rejectQuickSource.mockClear();
    resolvePlayback.mockImplementation(async (t: CanonicalTrack) => quick(t.id));
  });

  it('warms the first song of an opened list with the quick lookup only', async () => {
    const [first, second] = [track('itunes:w1'), track('itunes:w2')];
    playerService.warmUpcoming([first, second]);
    await flush();

    expect(resolvePlayback).toHaveBeenCalledTimes(1);
    expect(resolvePlayback).toHaveBeenCalledWith(first, expect.anything(), { speculative: true });
    expect(fakePlayer.preloadStream).toHaveBeenCalledWith(quick(first.id).uri, 'audio/mp4');

    await playerService.playQueue([first]);
    expect(resolvePlayback).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fakePlayer.load).mock.calls[0][1]).toBe(quick(first.id).uri);
  });

  it('drops the warmed song when another list is opened', async () => {
    const [a, b] = [track('itunes:w1'), track('itunes:w2')];
    playerService.warmUpcoming([a]);
    await flush();
    playerService.warmUpcoming([b]);
    expect(fakePlayer.cancelPreload).toHaveBeenCalledWith(quick(a.id).uri);
  });

  it('joins a lookup that is already running for the tapped song', async () => {
    const song = track('itunes:w1');
    let answer: (value: unknown) => void = () => {};
    resolvePlayback.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    playerService.warmUpcoming([song]);
    const playing = playerService.playTrack(song);
    await flush();
    answer(quick(song.id));
    await playing;

    expect(resolvePlayback).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().status).toBe('playing');
  });

  it('looks a song up while it is touched, sparing YouTube a burst of touches', async () => {
    const [touched, next] = [track('itunes:w1'), track('itunes:w2')];
    playerService.warmTouched(touched);
    playerService.warmTouched(next);
    await flush();
    expect(resolvePlayback).toHaveBeenCalledTimes(1);
    await playerService.playTrack(touched);
    expect(resolvePlayback).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fakePlayer.load).mock.calls[0][1]).toBe(quick(touched.id).uri);
  });

  it('does a full lookup when the quick one found nothing', async () => {
    const song = track('itunes:w1');
    resolvePlayback.mockImplementation(async (t: CanonicalTrack, _signal, options) => {
      await flush();
      if (options?.speculative) throw new Error('no certain match');
      return { ...quick(t.id), uri: 'https://tool.example/a', provider: 'youtube' };
    });
    playerService.warmUpcoming([song]);
    await playerService.playTrack(song);
    expect(vi.mocked(fakePlayer.load).mock.calls[0][1]).toBe('https://tool.example/a');
  });

  it('stops the lookup of a warmed song when something else is played', async () => {
    const [warmed, chosen] = [track('itunes:w1'), track('itunes:w2')];
    resolvePlayback.mockImplementation((t: CanonicalTrack) =>
      t.id === warmed.id ? new Promise(() => {}) : Promise.resolve(quick(t.id))
    );
    playerService.warmUpcoming([warmed]);
    playerService.warmUpcoming([chosen]);
    await playerService.playTrack(chosen);
    expect((resolvePlayback.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
  });

  it('asks for a new address, then uses the tool, when the quick one does not play', async () => {
    const song = track('itunes:q1');
    await playerService.playTrack(song);
    resolvePlayback.mockImplementation(async () => quick('second'));
    errorListeners.forEach((listener) => listener('403', song.id));
    await flush();
    await flush();
    expect(rejectQuickSource).not.toHaveBeenCalled();
    expect(vi.mocked(fakePlayer.load).mock.calls.at(-1)?.[1]).toBe(quick('second').uri);

    resolvePlayback.mockImplementation(async (t: CanonicalTrack) => ({
      ...quick(t.id),
      uri: 'https://tool.example/a',
      provider: 'youtube',
    }));
    errorListeners.forEach((listener) => listener('403', song.id));
    await flush();
    await flush();

    expect(rejectQuickSource).toHaveBeenCalledWith(song.id);
    expect(vi.mocked(fakePlayer.load).mock.calls.at(-1)?.[1]).toBe('https://tool.example/a');

    // The tool's address failing too is a real error, not another retry.
    errorListeners.forEach((listener) => listener('403', song.id));
    await flush();
    expect(usePlayerStore.getState().status).toBe('error');
    expect(rejectQuickSource).toHaveBeenCalledTimes(1);
  });

  it('marks a preview as one and does not remember it', async () => {
    const song = track('itunes:p1');
    resolvePlayback.mockImplementation(async (t: CanonicalTrack) => ({
      ...quick(t.id),
      provider: 'youtube',
      preview: true,
    }));
    await playerService.playTrack(song);
    expect(usePlayerStore.getState().status).toBe('playing');
    expect(selectIsPreview(usePlayerStore.getState())).toBe(true);

    // The full song turned up: it is looked up again and no longer a preview.
    resolvePlayback.mockImplementation(async (t: CanonicalTrack) => quick(t.id));
    await playerService.playTrack(song);
    expect(resolvePlayback).toHaveBeenCalledTimes(2);
    expect(selectIsPreview(usePlayerStore.getState())).toBe(false);
  });
});
