/**
 * Single player orchestration layer. UI talks to `playerService`, which
 * resolves playback sources through the API, drives the native player, and
 * mirrors playback state into the player store.
 *
 * Robustness rules:
 * - Commands (play/pause/seek/next/previous/load) are serialized through a
 *   promise chain so rapid taps can never interleave mid-flight.
 * - Every load gets a generation token; async continuations bail out if a
 *   newer command superseded them.
 * - Completion events only advance the queue when they belong to the current
 *   track and playback actually started (`hasStarted`). This prevents the
 *   "ended -> reload -> ended" loop when a load never really begins.
 * - Progress events only ever promote `loading` -> `playing`; nothing else can
 *   change status from the progress callback.
 */
import { AppState } from 'react-native';
import type { CanonicalTrack } from '@sinc/shared';
import { musicApi, type PlaybackSource } from '../../api/music';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { nativeBridge } from '../native';
import { useLibraryStore } from '../library/libraryStore';
import { recordPlay } from '../library/sync';
import {
  downloadFileName,
  isDeviceOnline,
  mimeForLocalUri,
  useDownloadsStore,
} from '../library/downloadsStore';
import { recheckDownloadedFile } from '../library/storedCopies';
import { useProfileStore } from '../../features/profile/profileStore';
import { track } from '../analytics/analytics';
import type {
  NativePlaybackMetrics,
  NativePlaybackState,
  NativeProgressEvent,
} from '../native/types';
import { similarSongsFor } from './autoplay';
import { continuesAlbum, useCrossfade } from './crossfade';
import { peekShuffled, selectCurrentTrack, usePlayerStore } from './playerStore';
import { coverForSystem } from '../../api/artwork';
import { usePlayerProgressStore } from './playerProgressStore';
import { usePersonalizationStore } from '../local/personalizationStore';
import { playbackTracker } from '../history/playbackTracker';
import { listeningJournal } from '../history/listeningJournal';

/**
 * Recently resolved stream URLs. googlevideo URLs live ~6h; entries younger
 * than the TTL play instantly without waiting for a fresh yt-dlp resolve.
 * A stale entry that fails playback falls back to a fresh resolve once.
 */
const STREAM_CACHE_TTL_MS = 5 * 60 * 60 * 1000;
const STREAM_CACHE_MAX = 50;
/** How long a tapped song waits for its early lookup before the tool joins in. */
const EARLY_LOOKUP_MS = 3_000;
/** Touches come in bursts while scrolling; YouTube should not notice them. */
const TOUCH_LOOKUP_GAP_MS = 2_000;

/** Failures in a row before playback stops instead of trying the next song. */
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * Errors that are definitive for this track/session and cannot be fixed by
 * immediately repeating the same yt-dlp resolve. Retrying them only delays the
 * user with another full extraction pass.
 */
function isDeterministicResolveError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /no playable (source|stream)|short preview|yt-dlp module is unavailable/i.test(message);
}

/** Sleeps, but wakes immediately when the load is superseded. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/** Settles with [promise], or with null as soon as the load is superseded. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const onAbort = (): void => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

type ResolvedSource = Pick<
  Awaited<ReturnType<typeof musicApi.resolvePlaybackForTrack>>,
  'uri' | 'mimeType' | 'preview'
>;

/** A lookup for a song that is not the current one yet. */
interface SharedResolution {
  promise: Promise<PlaybackSource | null>;
  controller: AbortController;
  /** Only the quick lookup was tried, so null does not mean "no source". */
  speculative: boolean;
}

interface CachedStream {
  uri: string;
  mimeType?: string;
  at: number;
}

function readStreamCache(): Record<string, CachedStream> {
  return storage.getObject<Record<string, CachedStream>>(STORAGE_KEYS.STREAM_CACHE) ?? {};
}

function getCachedStream(trackId: string): CachedStream | null {
  const entry = readStreamCache()[trackId];
  if (!entry || Date.now() - entry.at > STREAM_CACHE_TTL_MS) return null;
  return entry;
}

function putCachedStream(trackId: string, uri: string, mimeType?: string): void {
  const cache = readStreamCache();
  cache[trackId] = { uri, mimeType, at: Date.now() };
  const keys = Object.keys(cache);
  if (keys.length > STREAM_CACHE_MAX) {
    const oldest = keys
      .map((k) => [k, cache[k].at] as const)
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - STREAM_CACHE_MAX);
    for (const [k] of oldest) delete cache[k];
  }
  storage.setObject(STORAGE_KEYS.STREAM_CACHE, cache);
}

function clearCachedStream(trackId: string): void {
  const cache = readStreamCache();
  if (cache[trackId] === undefined) return;
  delete cache[trackId];
  storage.setObject(STORAGE_KEYS.STREAM_CACHE, cache);
}

class PlayerService {
  private initialized = false;
  /** Track id currently playing from a cached URL (enables one fresh retry). */
  private staleTrackId: string | null = null;
  /** Current track when it plays from a fresh quick lookup (enables a retry with the tool). */
  private quickTrackId: string | null = null;
  /** Song whose quick address failed once; a second failure goes to the tool. */
  private quickRetriedTrackId: string | null = null;
  /** First song of the list on screen; worth warming although it is not queued. */
  private openedTrackId: string | null = null;
  /** Song under the finger; its lookup starts before the tap is complete. */
  private touchedTrackId: string | null = null;
  private touchedAt = 0;
  /** True once the native player actually started playing the current load. */
  private hasStarted = false;
  /** The downloaded file handed to the player; null while streaming. */
  private loadedFile: { trackId: string; uri: string } | null = null;
  /** Downloaded files that failed to play; those songs stream instead. */
  private unplayableFiles = new Set<string>();
  /** Id of the track already recorded as "recently played" for the current load. */
  private recordedTrackId: string | null = null;
  /** Id of the track already credited for most played (>= 50% duration reached). */
  private recordedFiftyPercentTrackId: string | null = null;
  /** Track replay detection fields. */
  private lastPlayedTrackId: string | null = null;
  private lastPlayedTrackTime = 0;
  /** Bumped on every load so stale async work is discarded. */
  private generation = 0;
  /** Aborts an in-flight source resolve when a newer command supersedes it. */
  private loadAbort: AbortController | null = null;
  /** Android 13+ notification permission is asked once per session. */
  private notificationPermissionRequested = false;
  /** Track id already queued as the native next item (avoids duplicate prepares). */
  private preparedNextTrackId: string | null = null;
  /** The downloaded file it was prepared from; null when it streams. */
  private preparedNextFile: string | null = null;
  /** Records about the previous song, written once the next one is under way. */
  private deferred: (() => void)[] = [];
  /** Dedupes URL resolutions shared by prefetch and next-track preparation. */
  private sourceResolutions = new Map<string, SharedResolution>();
  /** URI currently warming in the native disk cache, keyed by track id. */
  private warmRequests = new Map<string, string>();
  /** Last latency/rebuffer metrics reported by native (diagnostics and tests). */
  private lastPlaybackMetrics: NativePlaybackMetrics | null = null;
  /** Serializes commands to keep rapid taps from interleaving. */
  private commandChain: Promise<unknown> = Promise.resolve();

  /** Runs a command after every previously queued command has settled. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.commandChain.then(task);
    this.commandChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /**
   * Runs [task] right after the current work, because native calls only leave
   * once JavaScript is done: writing first would hold back the next song.
   */
  private defer(task: () => void): void {
    this.deferred.push(task);
    if (this.deferred.length === 1) setTimeout(() => this.runDeferred(), 0);
  }

  /** Before anything about the next song is recorded, so the order stays right. */
  private runDeferred(): void {
    for (const task of this.deferred.splice(0)) task();
  }

  /** The downloaded file of a song, unless there is none or it failed to play. */
  private fileOf(track: CanonicalTrack): { uri: string; mimeType: string } | null {
    const download = useDownloadsStore.getState().getDownload(track.id);
    let uri = download?.localUri;
    if (!uri && download?.publishedName) {
      // Restored rows know the published name but not a live URI: rebuild
      // the path from the current download folder setting.
      const folder = useProfileStore.getState().downloadFolder || 'Music/Sinc';
      uri = `file:///storage/emulated/0/${folder}/${download.publishedName}`;
    }
    if (!uri || this.unplayableFiles.has(uri)) return null;
    return { uri, mimeType: mimeForLocalUri((download && downloadFileName(download)) ?? uri) };
  }

  /** Track the native player was last given; its audio may still be running. */
  private nativeTrackId: string | null = null;
  /** Songs that failed since one last played or the user last chose one. */
  private consecutiveFailures = 0;
  /** Songs autoplay added; songs the listener queues go before them. */
  private autoplayIds = new Set<string>();
  private trackSkippedListeners = new Set<(track: CanonicalTrack) => void>();

  /** Notified when a song that cannot be played is skipped automatically. */
  addTrackSkippedListener(listener: (track: CanonicalTrack) => void): () => void {
    this.trackSkippedListeners.add(listener);
    return () => {
      this.trackSkippedListeners.delete(listener);
    };
  }

  get isNativeAvailable(): boolean {
    return nativeBridge.player.available();
  }

  /** Subscribe to native events exactly once per service lifetime. */
  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;
    storage.remove(STORAGE_KEYS.LEGACY_STREAM_CACHE);

    const player = nativeBridge.player;
    player.addProgressListener((event) => this.onProgress(event));
    player.addCompletionListener((trackId) => {
      void this.enqueue(() => this.handleCompletion(trackId));
    });
    player.addErrorListener((message, trackId) => this.onError(message, trackId));
    player.addStateListener((event) => this.onState(event));
    player.addCommandListener((event) => {
      // next()/previous() serialize themselves through the command chain;
      // wrapping them in another enqueue here would deadlock the chain.
      if (event.command === 'next') void this.next();
      else if (event.command === 'previous') void this.previous();
      else if (event.command === 'favorite') void this.handleFavoriteCommand(event.trackId);
    });
    player.addMetricsListener?.((event) => {
      this.lastPlaybackMetrics = event;
    });
    // The native side keeps the latest snapshot; restore it after a JS reload
    // so the diagnostics view is not blank until the next playback event.
    void nativeBridge.player
      .getMetrics?.()
      .then((metrics) => {
        if (metrics) this.lastPlaybackMetrics = metrics;
      })
      .catch(() => undefined);
    useLibraryStore.subscribe((state, previous) => {
      if (state.favoriteIds === previous.favoriteIds) return;
      const current = selectCurrentTrack(usePlayerStore.getState());
      if (!current) return;
      void nativeBridge.player
        .setFavorite(state.favoriteIds.has(current.id))
        .catch(() => undefined);
    });
    useDownloadsStore.subscribe((state, previous) => {
      if (state.downloads === previous.downloads || this.preparedNextTrackId === null) return;
      const next = this.peekNextTrack();
      if (next && (this.fileOf(next)?.uri ?? null) !== this.preparedNextFile) {
        this.prepareNextForQueue();
      }
    });
    this.sendCrossfade();
    useCrossfade.subscribe(() => this.sendCrossfade());
    void this.syncFromNative();
  }

  private sendCrossfade(): void {
    const { enabled, seconds, style, keepAlbums } = useCrossfade.getState();
    void nativeBridge.player
      .setCrossfade?.({ enabled, durationMs: seconds * 1000, style, keepAlbums })
      .catch(() => undefined);
  }

  playQueue(tracks: CanonicalTrack[], startIndex = 0): Promise<void> {
    this.initialize();
    // A new queue supersedes any resolve still running for the old one; abort
    // it before queueing so the command chain is not blocked behind it.
    this.invalidateLoad();
    usePlayerStore.getState().playQueue(tracks, startIndex);
    return this.enqueue(() => this.loadAndPlayCurrent());
  }

  playTrack(track: CanonicalTrack): Promise<void> {
    this.initialize();
    this.invalidateLoad();
    usePlayerStore.getState().playTrack(track);
    return this.enqueue(() => this.loadAndPlayCurrent());
  }

  /** Add a track after the queue. Starts playback if the queue was empty. */
  addToQueue(track: CanonicalTrack): Promise<boolean> {
    this.initialize();
    const before = selectCurrentTrack(usePlayerStore.getState());
    const added = usePlayerStore.getState().addToQueue(track);
    if (!added) return Promise.resolve(false);
    this.moveBeforeAutoplay(1);
    return before
      ? Promise.resolve(true)
      : this.enqueue(() => this.loadAndPlayCurrent()).then(() => true);
  }

  /** Append an album/playlist, skipping duplicates already in the queue. */
  addTracksToQueue(tracks: CanonicalTrack[]): Promise<number> {
    this.initialize();
    const before = selectCurrentTrack(usePlayerStore.getState());
    const added = usePlayerStore.getState().addTracksToQueue(tracks);
    if (added === 0) return Promise.resolve(0);
    this.moveBeforeAutoplay(added);
    if (before) return Promise.resolve(added);
    return this.enqueue(() => this.loadAndPlayCurrent()).then(() => added);
  }

  /** Insert one track immediately after the current one. */
  playNext(track: CanonicalTrack): Promise<boolean> {
    this.initialize();
    const before = selectCurrentTrack(usePlayerStore.getState());
    const added = usePlayerStore.getState().playNext(track);
    if (!added) return Promise.resolve(false);
    if (before) {
      this.refreshNextPreparation();
      return Promise.resolve(true);
    }
    return this.enqueue(() => this.loadAndPlayCurrent()).then(() => true);
  }

  /** Jump to an absolute index in the queue and start it. */
  jumpToQueueIndex(index: number): Promise<void> {
    this.initialize();
    this.invalidateLoad();
    return this.enqueue(async () => {
      const moved = usePlayerStore.getState().jumpTo(index);
      if (!moved) return;
      await this.loadAndPlayCurrent();
    });
  }

  /** Removing/reordering upcoming items never touches the current audio. */
  removeFromQueue(index: number): boolean {
    const removed = usePlayerStore.getState().removeFromQueue(index);
    if (removed) this.refreshNextPreparation();
    return removed;
  }

  reorderQueue(fromIndex: number, toIndex: number): boolean {
    const reordered = usePlayerStore.getState().reorderQueue(fromIndex, toIndex);
    if (reordered) this.refreshNextPreparation();
    return reordered;
  }

  /** Stops audio and empties the queue. Callers should confirm first. */
  clearQueue(): Promise<void> {
    this.initialize();
    this.invalidateLoad();
    return this.enqueue(async () => {
      await this.stopSoftly();
      usePlayerStore.getState().clearQueue();
      this.preparedNextTrackId = null;
      this.cancelAllWarmRequests();
    });
  }

  setShuffle(enabled: boolean): void {
    usePlayerStore.getState().setShuffle(enabled ? 'on' : 'off');
    this.refreshNextPreparation();
  }

  setRepeatMode(mode: 'off' | 'one' | 'all'): void {
    usePlayerStore.getState().setRepeat(mode);
    this.refreshNextPreparation();
  }

  /** Retry a failed load of the current queue item. */
  retry(): Promise<void> {
    this.initialize();
    this.consecutiveFailures = 0;
    return this.enqueue(() => this.loadAndPlayCurrent());
  }

  togglePlayPause(): Promise<void> {
    this.initialize();
    if (usePlayerStore.getState().status === 'loading') {
      // Abort the in-flight resolve now so the queued pause runs immediately
      // instead of waiting for a slow provider.
      this.invalidateLoad();
    }
    return this.enqueue(async () => {
      const store = usePlayerStore.getState();

      if (store.status === 'playing') {
        this.hasStarted = true;
        try {
          playbackTracker.onPause();
        } catch {
          // Tracker fail-safe
        }
        await nativeBridge.player.pause();
        store.setStatus('paused');
        return;
      }
      // Pausing mid-resolve: invalidate the in-flight load (its continuations
      // become no-ops via the generation token) and make sure the native
      // player — which may finish loading a moment later — ends up paused.
      // Because commands serialize through the queue, this runs after the
      // in-flight load settles, so the pause always wins.
      if (store.status === 'loading') {
        this.invalidateLoad();
        try {
          playbackTracker.onPause();
        } catch {
          // Tracker fail-safe
        }
        try {
          await nativeBridge.player.pause();
        } catch {
          // Native may be idle; the status is what the UI follows.
        }
        store.setStatus('paused');
        return;
      }
      if (!selectCurrentTrack(store)) return;
      if (store.status === 'error' || store.status === 'ended' || !this.hasStarted) {
        this.consecutiveFailures = 0;
        await this.loadAndPlayCurrent();
        return;
      }
      try {
        playbackTracker.onResume();
      } catch {
        // Tracker fail-safe
      }
      await nativeBridge.player.play();
      store.setStatus('playing');
    });
  }

  next(): Promise<void> {
    this.initialize();
    // Skipping while a track is still resolving must not wait for that resolve.
    this.invalidateLoad();
    return this.enqueue(async () => {
      const store = usePlayerStore.getState();
      // Snapshot progress before the next load resets it. The skip itself is
      // recorded once the load is on its way.
      const progress = usePlayerProgressStore.getState();
      store.next();
      // Snapshot caveat: re-read after the mutation (see handleCompletion).
      if (usePlayerStore.getState().status === 'ended' && !(await this.continueWithSimilar())) {
        this.recordSkipped(store, progress);
        // Exhausted queue: silence the audio but keep the media session so the
        // notification and lockscreen controls stay available (resume/replay).
        try {
          await nativeBridge.player.pause();
        } catch {
          // Native may already be idle; the store status is still correct.
        }
        return;
      }
      this.defer(() => this.recordSkipped(store, progress));
      await this.loadAndPlayCurrent();
      this.runDeferred();
    });
  }

  previous(): Promise<void> {
    this.initialize();
    this.invalidateLoad();
    return this.enqueue(async () => {
      const store = usePlayerStore.getState();
      const current = selectCurrentTrack(store);
      const progress = usePlayerProgressStore.getState();
      // Familiar player behaviour: inside the track, "previous" restarts it;
      // only near the beginning does it move to the previous queue item.
      if (
        current &&
        (store.status === 'playing' || store.status === 'paused') &&
        progress.positionMs > 3_000
      ) {
        try {
          playbackTracker.onSeek(0);
        } catch {
          // Tracker fail-safe
        }
        await nativeBridge.player.seekTo(0);
        progress.setProgress(0, progress.durationMs);
        return;
      }
      this.defer(() => this.recordSkipped(store, progress));
      // previous() always lands on a valid index with status 'loading'
      // (playerStore.previous clamps at 0) — no end-of-queue branch exists.
      store.previous();
      if (usePlayerStore.getState().status === 'ended') {
        this.runDeferred();
        await this.stopSoftly();
        return;
      }
      await this.loadAndPlayCurrent();
      this.runDeferred();
    });
  }

  /**
   * A manual next/previous counts as a skip only when it happens early. The
   * old rule counted a tap at 95% (or after a pause near the end) too, which
   * could blacklist songs the listener actually finished.
   */
  private recordSkipped(
    store: ReturnType<typeof usePlayerStore.getState>,
    progress = usePlayerProgressStore.getState()
  ): void {
    if (store.status !== 'playing' && store.status !== 'paused') return;
    const current = selectCurrentTrack(store);
    if (!current) return;
    const duration = progress.durationMs;
    const early =
      progress.positionMs < 30_000 || (duration > 0 && progress.positionMs / duration < 0.25);
    if (early) {
      useLibraryStore.getState().recordSkip(current);
      usePersonalizationStore.getState().recordEvent({
        trackId: current.id,
        trackTitle: current.title,
        artistId: current.artists[0]?.id,
        artistName: current.artists[0]?.name ?? 'Unknown Artist',
        albumId: current.album?.id,
        albumTitle: current.album?.title,
        genres: current.artists[0]?.genres,
        eventType: 'track_skipped',
        playbackDurationMs: progress.positionMs,
        trackDurationMs: duration || current.durationMs || 0,
        completionRatio: duration > 0 ? Math.min(1, progress.positionMs / duration) : 0,
      });
    }
    try {
      const skipEvent = playbackTracker.onSkip();
      if (skipEvent) {
        listeningJournal.append(skipEvent);
      }
    } catch (err) {
      console.warn('PlaybackTracker onSkip error:', err);
    }
  }

  seekTo(positionMs: number): Promise<void> {
    this.initialize();
    return this.enqueue(async () => {
      try {
        playbackTracker.onSeek(positionMs);
      } catch {
        // Tracker fail-safe
      }
      const target = Math.max(0, positionMs);
      const progress = usePlayerProgressStore.getState();
      progress.markSeek(target);
      await nativeBridge.player.seekTo(target);
    });
  }

  stop(): Promise<void> {
    this.initialize();
    this.invalidateLoad();
    return this.enqueue(async () => {
      try {
        playbackTracker.onFailureOrInterruption();
      } catch {
        // Tracker fail-safe
      }
      this.nativeTrackId = null;
      await nativeBridge.player.stop();
      this.preparedNextTrackId = null;
      this.cancelAllWarmRequests();
      const store = usePlayerStore.getState();
      store.setStatus('idle');
      usePlayerProgressStore.getState().reset();
    });
  }

  /** Invalidates any in-flight load so its continuations become no-ops. */
  private invalidateLoad(): void {
    this.generation += 1;
    this.consecutiveFailures = 0;
    this.hasStarted = false;
    this.staleTrackId = null;
    this.quickTrackId = null;
    this.recordedFiftyPercentTrackId = null;
    // Wakes a resolve that is still waiting on a provider or a retry delay.
    this.loadAbort?.abort();
    this.loadAbort = null;
  }

  private onProgress(event: NativeProgressEvent): void {
    this.runDeferred();
    const owner = selectCurrentTrack(usePlayerStore.getState());
    // While the next song resolves, the native player still reports the old one.
    if (event.trackId && owner && event.trackId !== owner.id) return;
    if (event.isPlaying) {
      this.hasStarted = true;
      if (event.positionMs > 0) this.consecutiveFailures = 0;
      if (event.trackId && this.recordedTrackId !== event.trackId) {
        this.recordedTrackId = event.trackId;
        this.recordedFiftyPercentTrackId = null;
        const current = selectCurrentTrack(usePlayerStore.getState());
        if (current && current.id === event.trackId) {
          useLibraryStore.getState().recordPlayed(current);
          recordPlay(current);
          track('playback:start', current.id);
          const isReplay =
            this.lastPlayedTrackId === current.id &&
            Date.now() - this.lastPlayedTrackTime < 300_000;
          this.lastPlayedTrackId = current.id;
          this.lastPlayedTrackTime = Date.now();
          usePersonalizationStore.getState().recordEvent({
            trackId: current.id,
            trackTitle: current.title,
            artistId: current.artists[0]?.id,
            artistName: current.artists[0]?.name ?? 'Unknown Artist',
            albumId: current.album?.id,
            albumTitle: current.album?.title,
            genres: current.artists[0]?.genres,
            eventType: isReplay ? 'track_replayed' : 'track_started',
            playbackDurationMs: 0,
            trackDurationMs: event.durationMs || current.durationMs || 0,
            completionRatio: 0,
          });

          // Phase 1: Initialize listening tracker session
          try {
            const download = useDownloadsStore.getState().getDownload(current.id);
            const sourceKind = download?.localUri ? 'download' : 'stream';
            playbackTracker.startSession(current, sourceKind);
          } catch (err) {
            console.warn('PlaybackTracker start error:', err);
          }
        }
      }

      // Only credit the song and artist in "most played" stats once at least 50% of the song is played
      const reachedFiftyPercent =
        event.durationMs > 0
          ? event.positionMs >= event.durationMs * 0.5
          : event.positionMs >= 30_000;

      if (
        event.trackId &&
        this.recordedFiftyPercentTrackId !== event.trackId &&
        reachedFiftyPercent
      ) {
        this.recordedFiftyPercentTrackId = event.trackId;
        const current = selectCurrentTrack(usePlayerStore.getState());
        if (current && current.id === event.trackId) {
          useLibraryStore.getState().recordPlayStarted(current);
        }
      }

      // Phase 1: Accrue continuous playback and record checkpoints/qualification
      try {
        const trackerEvents = playbackTracker.onProgress(
          event.positionMs,
          event.durationMs,
          event.isPlaying
        );
        for (const ev of trackerEvents) {
          listeningJournal.append(ev);
        }
      } catch (err) {
        console.warn('PlaybackTracker progress error:', err);
      }
    }
    const store = usePlayerStore.getState();
    usePlayerProgressStore.getState().setProgress(event.positionMs, event.durationMs);
    if (event.isPlaying && store.status === 'loading') {
      store.setStatus('playing');
    }
  }

  /** Restores the store from the still-running service after app start/reload. */
  private async syncFromNative(): Promise<void> {
    try {
      const snapshot = await nativeBridge.player.getState();
      if (!snapshot) return;
      this.nativeTrackId ??= snapshot.trackId ?? null;
      // The service may have auto-advanced to a prepared next item while JS was
      // reloading. Adopt the native item instead of showing the old one.
      const store = usePlayerStore.getState();
      const current = selectCurrentTrack(store);
      if (snapshot.trackId && current?.id !== snapshot.trackId) {
        const index = store.queue.findIndex((t) => t.id === snapshot.trackId);
        if (index >= 0) store.jumpTo(index);
      }
      this.onState(snapshot);
    } catch {
      // No native session yet; the store simply stays idle.
    }
  }

  /**
   * Native owns the actual transport; JS owns the queue/user intent. Progress
   * events only ever promote `loading` to playing, but transport snapshots are
   * authoritative when the change came from the notification or lockscreen.
   */
  private onState(event: NativePlaybackState): void {
    const store = usePlayerStore.getState();
    const current = selectCurrentTrack(store);
    if (event.trackId && current && event.trackId !== current.id) {
      // A stale snapshot from a track that no longer owns the session.
      return;
    }
    usePlayerProgressStore.getState().setProgress(event.positionMs, event.durationMs);
    if (event.isPlaying) this.hasStarted = true;

    switch (event.playbackState) {
      case 'ready':
        if (event.isPlaying) {
          if (store.status !== 'playing') store.setStatus('playing');
          try {
            playbackTracker.onResume();
          } catch {
            // Tracker fail-safe
          }
        } else if (store.status === 'playing' || store.status === 'loading') {
          store.setStatus('paused');
          try {
            playbackTracker.onPause();
          } catch {
            // Tracker fail-safe
          }
        }
        break;
      case 'buffering':
        if (store.status === 'idle' || store.status === 'ended') store.setStatus('loading');
        break;
      case 'ended':
        if (store.status === 'playing' || store.status === 'paused') store.setStatus('ended');
        break;
      case 'idle':
        if (store.status !== 'idle' && store.status !== 'error') store.setStatus('idle');
        break;
      default:
        break;
    }
  }

  /** Notification heart tap. The library store remains the favorite authority. */
  private async handleFavoriteCommand(trackId?: string): Promise<void> {
    const current = selectCurrentTrack(usePlayerStore.getState());
    if (!current || (trackId && trackId !== current.id)) return;
    // The library-store subscription registered in initialize() mirrors the
    // new state to the native session, so no direct push is needed here.
    useLibraryStore.getState().toggleFavorite(current);
  }

  private onError(message: string, trackId?: string): void {
    const failed = selectCurrentTrack(usePlayerStore.getState());
    // A late error from a song that is no longer the current one.
    if (trackId && failed && trackId !== failed.id) return;
    // A cached stream URL may have expired server-side (or been revoked):
    // drop it and resolve fresh once instead of stranding the user on error.
    if (this.staleTrackId) {
      const trackId = this.staleTrackId;
      this.staleTrackId = null;
      // Capture the dead URL before clearing the JS cache: the native module
      // may still serve the very same URL from its resolve caches, and a
      // fresh re-resolve must not just hand it back.
      const dead = getCachedStream(trackId);
      clearCachedStream(trackId);
      if (dead && typeof nativeBridge.yt?.evictStream === 'function') {
        void nativeBridge.yt.evictStream(dead.uri).catch(() => false);
      }
      console.warn('Sinc cached stream failed, resolving fresh:', message);
      void this.enqueue(() => this.loadAndPlayCurrent());
      return;
    }
    // The quick lookup's address did not play at all. A new one usually does;
    // if that fails too, let the tool find one.
    const quickTrackId = this.quickTrackId;
    this.quickTrackId = null;
    const neverPlayed = !this.hasStarted || usePlayerProgressStore.getState().positionMs === 0;
    if (quickTrackId && neverPlayed) {
      clearCachedStream(quickTrackId);
      if (this.quickRetriedTrackId === quickTrackId) musicApi.rejectQuickSource(quickTrackId);
      this.quickRetriedTrackId = quickTrackId;
      console.warn('Sinc quick source failed, resolving again:', message);
      const generation = this.generation;
      void this.enqueue(async () => {
        if (generation !== this.generation) return;
        await this.loadAndPlayCurrent();
      });
      return;
    }
    // The downloaded file may have been deleted or damaged outside the app:
    // play another copy, or stream the song, instead of giving up on it.
    const file = this.loadedFile;
    if (file && failed && file.trackId === failed.id) {
      this.loadedFile = null;
      this.unplayableFiles.add(file.uri);
      console.warn('Sinc downloaded file failed, trying another source:', message);
      const generation = this.generation;
      void this.enqueue(async () => {
        await recheckDownloadedFile(failed.id);
        if (generation !== this.generation) return;
        await this.loadAndPlayCurrent();
      });
      return;
    }
    console.warn('Sinc player native error:', message);
    try {
      playbackTracker.onFailureOrInterruption();
    } catch {
      // Tracker fail-safe
    }
    const store = usePlayerStore.getState();
    store.setError(message);
    store.setStatus('error');
    if (!failed) return;
    const generation = this.generation;
    void this.enqueue(async () => {
      if (generation !== this.generation) return;
      await this.skipFailedTrack(failed);
    });
  }

  /**
   * Moves on from a song that cannot be played, so one dead song does not end
   * the queue. Resolves false, leaving the queue alone, when there is nothing
   * to move on to, the device is offline (every stream would fail), or too many
   * songs failed in a row.
   */
  private async skipFailedTrack(failed: CanonicalTrack): Promise<boolean> {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) return false;
    const { queue, repeat } = usePlayerStore.getState();
    if (queue.length < 2 || repeat === 'one') return false;
    const generation = this.generation;
    const online = await isDeviceOnline();
    if (generation !== this.generation) return true;
    if (!online) return false;

    usePlayerStore.getState().next();
    // End of the queue: next() leaves the index on the failed song.
    if (usePlayerStore.getState().status === 'ended') {
      usePlayerStore.getState().setStatus('error');
      return false;
    }
    for (const listener of this.trackSkippedListeners) listener(failed);
    await this.loadAndPlayCurrent();
    return true;
  }

  /** Silences the previous song while a different one is being resolved. */
  private async pausePreviousAudio(trackId: string): Promise<void> {
    if (this.nativeTrackId === null || this.nativeTrackId === trackId) return;
    // In the background a pause gives up the foreground service, and Android may
    // refuse to start it again. The old song then plays on until the next loads.
    if (AppState.currentState !== 'active') return;
    try {
      await nativeBridge.player.pause();
    } catch {
      // Nothing was playing.
    }
  }

  private async handleCompletion(trackId: string): Promise<void> {
    const store = usePlayerStore.getState();
    const current = selectCurrentTrack(store);

    // Event from a superseded player/load: ignore it.
    if (!current || current.id !== trackId) return;

    // The native player already finished this song or moved past it.
    this.nativeTrackId = null;

    if (!this.hasStarted) {
      // The track never actually played (failed/instant load). Surface an
      // error instead of advancing or re-queuing forever.
      store.setError('Playback failed to start');
      store.setStatus('error');
      await this.stopSoftly();
      return;
    }

    if (store.repeat === 'one') {
      await this.loadAndPlayCurrent();
      return;
    }

    // Ensure the 50% milestone is credited if playback reached completion
    if (current && this.recordedFiftyPercentTrackId !== trackId) {
      this.recordedFiftyPercentTrackId = trackId;
      useLibraryStore.getState().recordPlayStarted(current);
    }

    // The current track actually played to completion.
    useLibraryStore.getState().recordPlayCompleted(current);
    track('playback:complete', trackId);

    const completionDuration =
      current.durationMs || usePlayerProgressStore.getState().durationMs || 0;
    usePersonalizationStore.getState().recordEvent({
      trackId: current.id,
      trackTitle: current.title,
      artistId: current.artists[0]?.id,
      artistName: current.artists[0]?.name ?? 'Unknown Artist',
      albumId: current.album?.id,
      albumTitle: current.album?.title,
      genres: current.artists[0]?.genres,
      eventType: 'track_completed',
      playbackDurationMs: completionDuration,
      trackDurationMs: completionDuration,
      completionRatio: 1.0,
    });
    try {
      const compEvent = playbackTracker.onCompletion();
      if (compEvent) {
        listeningJournal.append(compEvent);
      }
    } catch (err) {
      console.warn('PlaybackTracker onCompletion error:', err);
    }
    store.next();
    // Re-read state: `store` is a snapshot — after next() the queue may have
    // moved to 'ended' (repeat off, queue exhausted). Keep the media session
    // alive on the last track so the notification/lockscreen controls remain:
    // the native routing player rewinds to 0 when play is pressed from ENDED.
    if (usePlayerStore.getState().status === 'ended' && !(await this.continueWithSimilar())) {
      return;
    }
    await this.loadAndPlayCurrent();
  }

  /** The queue is over: continues with similar songs. False when there are none. */
  private async continueWithSimilar(): Promise<boolean> {
    const generation = this.generation;
    const before = usePlayerStore.getState().queue.length;
    await this.appendSimilar();
    // The listener may have chosen something else in the meantime.
    if (generation !== this.generation) return false;
    // Counting the queue also covers songs that extendQueueBeforeItEnds, still
    // waiting for the same answer, added first.
    const { status, queue } = usePlayerStore.getState();
    if (status !== 'ended' || queue.length <= before) return false;
    usePlayerStore.getState().next();
    return usePlayerStore.getState().status !== 'ended';
  }

  /**
   * Adds similar songs behind the last one. Done while that song still plays,
   * so the next can be prepared and starts without a pause.
   */
  private async extendQueueBeforeItEnds(): Promise<void> {
    const { queue, currentIndex, shuffle, repeat } = usePlayerStore.getState();
    if (repeat !== 'off' || shuffle === 'on' || currentIndex !== queue.length - 1) return;
    if (await this.appendSimilar()) this.prefetchUpcoming();
  }

  private async appendSimilar(): Promise<boolean> {
    const { queue, currentIndex, repeat } = usePlayerStore.getState();
    const current = queue[currentIndex];
    if (!current || repeat !== 'off') return false;
    const similar = await similarSongsFor(current, queue);
    const latest = usePlayerStore.getState();
    // A changed queue has its own next song, or none because it was cleared.
    if (similar.length === 0 || latest.queue !== queue || latest.repeat !== 'off') return false;
    if (latest.currentIndex !== currentIndex) return false;
    latest.addTracksToQueue(similar);
    for (const song of similar) this.autoplayIds.add(song.id);
    return true;
  }

  /** Moves the last [count] songs in front of the ones autoplay had added. */
  private moveBeforeAutoplay(count: number): void {
    const { queue, currentIndex, reorderQueue } = usePlayerStore.getState();
    const firstAdded = queue.length - count;
    const target = queue.findIndex(
      (song, index) => index > currentIndex && index < firstAdded && this.autoplayIds.has(song.id)
    );
    if (target < 0) return;
    for (let i = 0; i < count; i += 1) reorderQueue(firstAdded + i, target + i);
    this.refreshNextPreparation();
  }

  /** Best-effort stop that never rejects on the fire-and-forget paths. */
  private async stopSoftly(): Promise<void> {
    this.nativeTrackId = null;
    try {
      await nativeBridge.player.stop();
    } catch {
      // The native session is already releasing/end-of-queue; nothing to do.
    }
  }

  private async loadAndPlayCurrent(): Promise<void> {
    const store = usePlayerStore.getState();
    const track = selectCurrentTrack(store);
    if (!track) return;

    // A fresh controller per load; invalidateLoad() aborts it when the user
    // skips or pauses, so a slow provider never blocks the next command.
    this.loadAbort?.abort();
    const controller = new AbortController();
    this.loadAbort = controller;
    const signal = controller.signal;
    const generation = ++this.generation;
    this.hasStarted = false;
    this.recordedTrackId = null;
    this.recordedFiftyPercentTrackId = null;
    this.staleTrackId = null;
    this.quickTrackId = null;
    this.loadedFile = null;
    if (this.openedTrackId === track.id) this.openedTrackId = null;
    this.touchedTrackId = null;
    this.abortUnneededResolutions(track.id);
    const file = this.fileOf(track);
    // A file on the phone starts at once: "loading" would only flash up.
    store.setStatus(file ? 'playing' : 'loading');
    store.setError(null);
    store.setPreviewTrack(null);
    // Drop the previous track's position/length immediately so the seek bar,
    // durations and lyrics highlight never show stale data for the new song.
    // The known catalog length seeds the bar until the player reports real values.
    usePlayerProgressStore.getState().setProgress(0, Math.max(0, track.durationMs ?? 0));

    // Lyrics are loaded on demand when the lyrics screen opens; fetching
    // them (or warming future tracks) here competes with stream resolution
    // for network and CPU on the playback-critical path.
    try {
      let uri: string;
      let mimeType: string | undefined;
      if (file) {
        uri = file.uri;
        mimeType = file.mimeType;
        this.loadedFile = { trackId: track.id, uri };
      } else {
        // A fresh cached URL (< 5h) plays instantly; otherwise resolve (with
        // retries for flaky mobile networks) and remember the URL for next time.
        const cached = getCachedStream(track.id);
        if (cached) {
          uri = cached.uri;
          mimeType = cached.mimeType;
          this.staleTrackId = track.id;
        } else {
          await this.pausePreviousAudio(track.id);
          // A lookup that is already under way for this song has a head start.
          const shared = this.sourceResolutions.get(track.id);
          const early = shared
            ? await untilAborted(
                shared.speculative
                  ? Promise.race([
                      shared.promise,
                      abortableDelay(EARLY_LOOKUP_MS, signal).then(() => 'slow' as const),
                    ])
                  : shared.promise,
                signal
              )
            : null;
          let resolved: ResolvedSource | null = early === 'slow' ? null : early;
          let underway = early === 'slow' ? shared?.promise : undefined;
          let resolveError: unknown = null;
          for (let attempt = 0; !resolved && attempt < 3; attempt += 1) {
            if (generation !== this.generation || signal.aborted) return;
            try {
              const joined = underway;
              underway = undefined;
              const found = await (joined
                ? musicApi.resolvePlaybackForTrack(track, signal, { underway: joined })
                : musicApi.resolvePlaybackForTrack(track, signal));
              resolved = found;
              this.rememberSource(track.id, found);
              resolveError = null;
              break;
            } catch (err) {
              resolveError = err;
              if (generation !== this.generation || signal.aborted) return;
              // A definitive "no source" / preview / unavailable answer will not
              // change on an immediate second yt-dlp run: retrying it triples
              // the time before the user sees the error (or a fallback).
              if (isDeterministicResolveError(err)) break;
              if (attempt < 2) await abortableDelay(1500, signal);
            }
          }
          if (generation !== this.generation || signal.aborted) return;
          if (!resolved?.uri) {
            throw resolveError instanceof Error
              ? resolveError
              : new Error('No playable source was found');
          }
          uri = resolved.uri;
          mimeType = resolved.mimeType;
          if (resolved.preview) store.setPreviewTrack(track.id);
          if (this.quickSources.has(track.id)) this.quickTrackId = track.id;
        }
      }
      if (generation !== this.generation) return;
      this.nativeTrackId = track.id;
      // The player fetches these bytes itself from here on.
      this.cancelWarmRequest(track.id);
      await nativeBridge.player.load(track.id, uri, mimeType, undefined, {
        title: track.title,
        artist: track.artists.map((a) => a.name).join(', '),
        albumTitle: track.album?.title,
        artworkUrl: coverForSystem(track.artworkUrl),
        durationMs: track.durationMs > 0 ? track.durationMs : undefined,
        favorite: useLibraryStore.getState().favoriteIds.has(track.id),
      });
      if (generation !== this.generation) return;
      // Re-derive what is next after every load: the native playlist may have
      // been rebuilt (or the prepared item consumed). prepareNext is idempotent.
      this.preparedNextTrackId = null;
      if (!this.notificationPermissionRequested) {
        this.notificationPermissionRequested = true;
        void nativeBridge.player.requestNotificationPermission();
      }
      if (generation !== this.generation) return;
      await nativeBridge.player.play();
      if (generation !== this.generation) return;
      store.setStatus('playing');
      this.prefetchUpcoming();
      void this.extendQueueBeforeItEnds();
    } catch (err) {
      if (generation !== this.generation) return;
      try {
        playbackTracker.onFailureOrInterruption();
      } catch {
        // Tracker fail-safe
      }
      const message = err instanceof Error ? err.message : 'Failed to load track';
      console.warn('Sinc playback failed:', message);
      store.setError(message);
      store.setStatus('error');
      if (await this.skipFailedTrack(track)) return;
      if (generation !== this.generation) return;
      if (this.nativeTrackId === null || this.nativeTrackId === track.id) return;
      // Nothing follows: do not leave the previous song playing under an error.
      try {
        await nativeBridge.player.pause();
      } catch {
        // Nothing was playing.
      }
    }
  }

  /**
   * Warms upcoming tracks and hands the immediate next one to the native
   * playlist so Media3 can prepare and pre-buffer it. URL resolution alone is
   * not enough: the player preloads actual audio bytes into the shared cache,
   * which is what makes a skip start without a network round trip.
   */
  private prefetchUpcoming(): void {
    // Prefetching is a pure optimisation: a missing/older bridge must never
    // turn a playing track into an error. warmTrack checks the yt module
    // itself, and cached URLs can still be prepared without it.
    const { queue, currentIndex, shuffle } = usePlayerStore.getState();
    if (queue.length < 2) {
      this.prepareNextForQueue();
      return;
    }
    const indices: number[] = [];
    // Shuffle has chosen one song, which is prepared below; others are a guess.
    if (shuffle === 'off') {
      if (currentIndex + 1 < queue.length) indices.push(currentIndex + 1);
      if (currentIndex + 2 < queue.length) indices.push(currentIndex + 2);
    }
    // Drop warms for tracks that left the queue/upcoming window before
    // starting new ones, so at most one warm per upcoming track is alive.
    this.pruneWarmRequests();
    for (const idx of indices) {
      const next = queue[idx];
      if (next) this.warmTrack(next);
    }
    this.prepareNextForQueue();
  }

  /** Cooldown per track so queue churn or repeat list-opens never prefetch-storm. */
  private static readonly WARM_COOLDOWN_MS = 4 * 60 * 1000;
  private warmedAt = new Map<string, number>();

  /**
   * Fire-and-forget URL warm (plus byte preload when useful) for one track.
   * [speculative] keeps it to the quick lookup: the song may never be played.
   */
  private warmTrack(track: CanonicalTrack, speculative = false): void {
    if (!nativeBridge.yt.available?.()) return;
    // Locally downloaded tracks play straight from disk; nothing to resolve.
    if (this.fileOf(track)) return;
    if (!this.isWarmCandidate(track.id)) return;
    const last = this.warmedAt.get(track.id) ?? 0;
    if (Date.now() - last < PlayerService.WARM_COOLDOWN_MS) return;
    this.warmedAt.set(track.id, Date.now());
    const cached = getCachedStream(track.id);
    if (cached) {
      this.preloadBytes(track.id, cached.uri, cached.mimeType);
      return;
    }
    // Resolve fully (not just the native query cache) and remember the URL in
    // the JS cache: skipping then goes straight to ExoPlayer with no resolve
    // round-trips at all.
    void this.resolveSource(track, speculative).then((source) => {
      // The queue may have moved while resolving: never start a stale warm.
      if (source && this.isWarmCandidate(track.id)) {
        this.preloadBytes(track.id, source.uri, source.mimeType);
      }
    });
  }

  /**
   * True when a track is worth warming: still ahead in the queue or heading the
   * list on screen, not the
   * current track (the player is already streaming it) and not the native next
   * item (Media3's preload pool owns that one, warming it twice would double
   * the transfer).
   */
  private isWarmCandidate(trackId: string): boolean {
    const { queue, currentIndex, shuffle } = usePlayerStore.getState();
    const index = queue.findIndex((t) => t.id === trackId);
    if (index >= 0 && index === currentIndex) return false;
    if (this.peekNextTrack()?.id === trackId) return false;
    if (trackId === this.openedTrackId || trackId === this.touchedTrackId) return true;
    if (index < 0) return false;
    return shuffle === 'on' || index > currentIndex;
  }

  /** Shared, de-duplicated URL resolution used by prefetch and next-prepare. */
  private resolveSource(
    track: CanonicalTrack,
    speculative = false
  ): Promise<ResolvedSource | null> {
    const cached = getCachedStream(track.id);
    if (cached) return Promise.resolve({ uri: cached.uri, mimeType: cached.mimeType });
    const existing = this.sourceResolutions.get(track.id);
    if (existing) {
      if (speculative || !existing.speculative) return existing.promise;
      return existing.promise.then((source) => source ?? this.resolveSource(track));
    }
    const controller = new AbortController();
    const promise = musicApi
      .resolvePlaybackForTrack(track, controller.signal, { speculative })
      .then((source) => {
        if (!source?.uri) return null;
        this.rememberSource(track.id, source);
        return source;
      })
      .catch(() => null)
      .finally(() => {
        if (this.sourceResolutions.get(track.id)?.controller === controller) {
          this.sourceResolutions.delete(track.id);
        }
      });
    this.sourceResolutions.set(track.id, { promise, controller, speculative });
    return promise;
  }

  /** Songs whose remembered address came from the quick lookup this session. */
  private quickSources = new Set<string>();

  private rememberSource(
    trackId: string,
    source: Awaited<ReturnType<typeof musicApi.resolvePlaybackForTrack>>
  ): void {
    if (source.provider === 'youtube-music' || source.provider === 'audius') {
      this.quickSources.add(trackId);
    } else this.quickSources.delete(trackId);
    if (source.uri && !source.preview) {
      putCachedStream(trackId, source.uri, source.mimeType);
    }
  }

  /** Stops lookups for songs that are neither playing nor coming up any more. */
  private abortUnneededResolutions(currentId: string): void {
    for (const [trackId, { controller }] of [...this.sourceResolutions]) {
      if (trackId === currentId || this.peekNextTrack()?.id === trackId) continue;
      if (this.isWarmCandidate(trackId)) continue;
      this.sourceResolutions.delete(trackId);
      this.warmedAt.delete(trackId);
      controller.abort();
    }
  }

  /** Warms the first bytes of a resolved stream into the shared disk cache. */
  private preloadBytes(trackId: string, uri: string, mimeType?: string): void {
    const preload = nativeBridge.player.preloadStream;
    if (!preload) return;
    const previous = this.warmRequests.get(trackId);
    if (previous && previous !== uri) this.cancelWarmRequest(trackId);
    this.warmRequests.set(trackId, uri);
    void preload(uri, mimeType)
      .then((accepted) => {
        if (!accepted && this.warmRequests.get(trackId) === uri) {
          this.warmRequests.delete(trackId);
        }
      })
      .catch(() => {
        if (this.warmRequests.get(trackId) === uri) this.warmRequests.delete(trackId);
      });
  }

  /** Cancels warms whose track left the queue or upcoming window. */
  private pruneWarmRequests(): void {
    for (const trackId of [...this.warmRequests.keys()]) {
      if (!this.isWarmCandidate(trackId)) this.cancelWarmRequest(trackId);
    }
  }

  private cancelWarmRequest(trackId: string): void {
    const uri = this.warmRequests.get(trackId);
    if (!uri) return;
    this.warmRequests.delete(trackId);
    const cancel = nativeBridge.player.cancelPreload;
    if (cancel) void cancel(uri).catch(() => undefined);
  }

  private cancelAllWarmRequests(): void {
    this.warmRequests.clear();
    const cancelAll = nativeBridge.player.cancelPreloads;
    if (cancelAll) void cancelAll().catch(() => undefined);
  }

  /**
   * The track the queue will play next, mirroring playerStore.next() without
   * mutating it. Repeat-one replays the loaded item, so it gets no second
   * native playlist entry.
   */
  private peekNextTrack(): CanonicalTrack | null {
    const { queue, currentIndex, shuffle, repeat } = usePlayerStore.getState();
    const current = queue[currentIndex];
    if (!current || repeat === 'one') return null;
    const next =
      shuffle === 'on'
        ? peekShuffled({ queue, currentIndex, repeat })
        : currentIndex + 1 < queue.length
          ? queue[currentIndex + 1]
          : repeat === 'all'
            ? queue[0]
            : null;
    // A duplicate id would make "current" ambiguous in the native playlist.
    return next && next.id !== current.id ? next : null;
  }

  /** Reconciles the native next item with the queue; cheap when unchanged. */
  private prepareNextForQueue(): void {
    const player = nativeBridge.player;
    if (!player.prepareNext) return;
    const next = this.peekNextTrack();
    if (!next) {
      if (this.preparedNextTrackId !== null) {
        this.preparedNextTrackId = null;
        const clearNext = player.clearNext;
        if (clearNext) void clearNext().catch(() => undefined);
      }
      return;
    }
    const file = this.fileOf(next);
    // Finishing a download, or losing one, changes where the song comes from.
    if (this.preparedNextTrackId === next.id && this.preparedNextFile === (file?.uri ?? null)) {
      return;
    }
    if (file) {
      this.handToNative(next, file, file.uri);
      return;
    }
    const generation = this.generation;
    void this.resolveSource(next).then((source) => {
      if (!source || generation !== this.generation) return;
      if (this.peekNextTrack()?.id !== next.id || this.fileOf(next)) return;
      this.handToNative(next, source, null);
    });
  }

  private handToNative(
    next: CanonicalTrack,
    source: Pick<ResolvedSource, 'uri' | 'mimeType'>,
    file: string | null
  ): void {
    // Media3's preload pool now owns this track; stop any byte warm so the
    // same bytes are not fetched twice.
    this.cancelWarmRequest(next.id);
    this.preparedNextTrackId = next.id;
    this.preparedNextFile = file;
    const forget = (): void => {
      if (this.preparedNextTrackId === next.id && this.preparedNextFile === file) {
        this.preparedNextTrackId = null;
      }
    };
    void nativeBridge.player
      .prepareNext?.(next.id, source.uri, source.mimeType, {
        title: next.title,
        artist: next.artists.map((a) => a.name).join(', '),
        albumTitle: next.album?.title,
        artworkUrl: coverForSystem(next.artworkUrl),
        durationMs: next.durationMs > 0 ? next.durationMs : undefined,
        favorite: useLibraryStore.getState().favoriteIds.has(next.id),
        continuesAlbum: continuesAlbum(selectCurrentTrack(usePlayerStore.getState()), next),
      })
      .then((prepared) => {
        if (!prepared) forget();
      })
      .catch(forget);
  }

  /** Queue edits can change what plays next; re-derive it only while loaded. */
  private refreshNextPreparation(): void {
    const store = usePlayerStore.getState();
    if (!selectCurrentTrack(store)) return;
    if (store.status === 'idle' || store.status === 'error') return;
    this.pruneWarmRequests();
    this.prepareNextForQueue();
  }

  /** Last native latency/rebuffer metrics (diagnostics and tests). */
  getPlaybackMetrics(): NativePlaybackMetrics | null {
    return this.lastPlaybackMetrics;
  }

  /** Clears transient optimization state (tests and post-teardown). */
  resetTransientState(): void {
    this.generation += 1;
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.preparedNextTrackId = null;
    this.preparedNextFile = null;
    this.deferred = [];
    for (const { controller } of this.sourceResolutions.values()) controller.abort();
    this.sourceResolutions.clear();
    this.quickSources.clear();
    this.quickTrackId = null;
    this.quickRetriedTrackId = null;
    this.openedTrackId = null;
    this.touchedTrackId = null;
    this.touchedAt = 0;
    this.warmRequests.clear();
    this.warmedAt.clear();
    this.lastPlaybackMetrics = null;
    this.nativeTrackId = null;
    this.loadedFile = null;
    this.unplayableFiles.clear();
    this.autoplayIds.clear();
    this.consecutiveFailures = 0;
  }

  /**
   * Warms the head track of a list the user just opened (album/playlist/detail
   * screens) so their most likely first tap hits the cache and starts
   * instantly. Fire-and-forget, cooldown-guarded.
   */
  warmUpcoming(tracks: CanonicalTrack[]): void {
    const head = tracks[0];
    if (!head || head.id === this.openedTrackId) return;
    this.openedTrackId = head.id;
    this.pruneWarmRequests();
    this.warmTrack(head, true);
  }

  /** A finger rests on this song: look it up now, the tap usually follows. */
  warmTouched(track: CanonicalTrack): void {
    const now = Date.now();
    if (now - this.touchedAt < TOUCH_LOOKUP_GAP_MS) return;
    this.touchedAt = now;
    this.touchedTrackId = track.id;
    this.abortUnneededResolutions(selectCurrentTrack(usePlayerStore.getState())?.id ?? '');
    this.pruneWarmRequests();
    this.warmTrack(track, true);
  }

  /** Gets the bundled tool ready before a song needs it. Safe to call anytime. */
  async warmEngine(): Promise<void> {
    try {
      await nativeBridge.yt.warmEngine?.();
    } catch {
      // The first lookup prepares it instead.
    }
  }
}

export const playerService = new PlayerService();
