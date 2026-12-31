/**
 * Resolves a Canvas for the current track without ever blocking the lyrics
 * screen. Resolution has a short timeout, failures are remembered briefly so a
 * permanently unavailable video is not retried in a loop, and a native decode
 * error drops straight back to the artwork treatment.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CanonicalTrack } from '@sinc/shared';
import { canvasStorageKey } from '../../services/canvas/canvasIdentity';
import { resolveCanvas } from '../../services/canvas/canvasResolver';
import {
  forgetCanvas,
  foundCanvas,
  onCanvasChanged,
  rememberCanvas,
} from '../../services/canvas/canvasMemory';
import {
  canvasRecentlyFailed,
  markCanvasFailed,
  onCanvasFailureForgotten,
} from '../../services/canvas/canvasFailureCache';
import {
  forgetStreamedClip,
  musicVideoClip,
  musicVideoUnderway,
  renewOldPick,
} from '../../services/canvas/musicVideoCanvas';
import { downloadStillWantsCanvas } from '../../services/library/downloadAssets';
import { useDownloadPreferences } from '../../services/library/downloadPreferences';
import { useDownloadsStore } from '../../services/library/downloadsStore';

export type CanvasPlaybackStatus = 'idle' | 'resolving' | 'ready' | 'unavailable' | 'failed';

export interface CanvasPlayback {
  uri: string | null;
  status: CanvasPlaybackStatus;
  provider?: string;
  /** The search is over; without a uri there is no Canvas. */
  settled: boolean;
  /** Native reported a decode/format error; artwork takes over. */
  handleError: (message?: string) => void;
}

export const CANVAS_RESOLVE_TIMEOUT_MS = 3500;
/** A skipped song should cost nothing, and its audio always goes first. */
const MUSIC_VIDEO_DELAY_MS = 2500;
/** Nobody answered: ask again while the song is still playing. */
const RETRY_AFTER_MS = [2_000, 15_000, 60_000];
/**
 * How often the Canvas of a song broke, over all pages. An online address may
 * simply have run out, so the first times it is only replaced.
 */
const broken = new Map<string, number>();
const MAX_BROKEN = 3;

interface ResolvedCanvas {
  key: string;
  status: CanvasPlaybackStatus;
}

/** The song is on the phone but its Canvas is not: keep it for offline too. */
function saveForDownload(track: CanonicalTrack): void {
  const downloads = useDownloadsStore.getState();
  const record = downloads.downloads.find((entry) => entry.track.id === track.id);
  if (!record) return;
  if (!downloadStillWantsCanvas(record, useDownloadPreferences.getState().downloadCanvas)) return;
  void downloads.retryCanvasAsset(record.jobId);
}

/** A downloaded song keeps its new Canvas for offline, like the one before. */
export function keepWithDownload(trackId: string): void {
  const { downloads, retryCanvasAsset } = useDownloadsStore.getState();
  const record = downloads.find((entry) => entry.track.id === trackId);
  if (record?.canvasAsset?.state === 'downloaded') void retryCanvasAsset(record.jobId);
}

const EMPTY: ResolvedCanvas = { key: '', status: 'idle' };

export function useCanvasPlayback(
  track: CanonicalTrack | null,
  opts: { enabled: boolean; active: boolean; onlineEnabled: boolean; playing: boolean }
): CanvasPlayback {
  const { enabled, active, onlineEnabled, playing } = opts;
  const key = track ? canvasStorageKey(track) : '';
  // Shared by all pages: they show the same Canvas and lose it together.
  const known = useSyncExternalStore(onCanvasChanged, () => foundCanvas(key, onlineEnabled));
  const [resolved, setResolved] = useState<ResolvedCanvas>(EMPTY);
  const [attempt, setAttempt] = useState(0);
  /** The song without a Canvas of its own; its music video comes next. */
  const [wantsVideo, setWantsVideo] = useState('');
  const [retry, setRetry] = useState({ key: '', count: 0 });
  const tries = retry.key === key ? retry.count : 0;
  // Track object identity changes on queue reorders; only the ref is updated
  // for those, so the lookup is keyed by the exact recording instead.
  const trackRef = useRef(track);
  useEffect(() => {
    trackRef.current = track;
  }, [track]);

  useEffect(
    () =>
      onCanvasFailureForgotten((forgotten) => {
        if (forgotten === key) setAttempt((now) => now + 1);
      }),
    [key]
  );

  useEffect(() => {
    const current = trackRef.current;
    if (!current || !enabled || !active) return;
    if (known || canvasRecentlyFailed(key)) return;
    let cancelled = false;
    void resolveCanvas(current, undefined, {
      onlineEnabled,
      timeoutMs: CANVAS_RESOLVE_TIMEOUT_MS,
    }).then((resolution) => {
      if (cancelled) return;
      if (resolution.status === 'available') {
        rememberCanvas(key, { uri: resolution.uri, provider: resolution.provider });
        setResolved({ key, status: 'ready' });
        if (resolution.source !== 'local' && resolution.offlineAvailable) saveForDownload(current);
      } else {
        setResolved({ key, status: 'unavailable' });
        setWantsVideo(key);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key, known, enabled, active, onlineEnabled, attempt]);

  useEffect(() => {
    const current = trackRef.current;
    if (!current || !enabled || !active || !onlineEnabled) return;
    const underway = musicVideoUnderway(current);
    if (!playing && !underway) return;
    if (known || wantsVideo !== key || resolved.key !== key) return;
    if (canvasRecentlyFailed(key)) return;
    let cancelled = false;
    const timer = setTimeout(
      () => {
        musicVideoClip(current).then(
          (clip) => {
            if (!clip) {
              markCanvasFailed(key);
              if (!cancelled) setResolved({ key, status: 'failed' });
            } else rememberCanvas(key, { uri: clip.uri, provider: 'music video' });
            if (cancelled || !clip) return;
            saveForDownload(current);
          },
          // Being offline says nothing about the song.
          () => {
            if (cancelled) return;
            if (tries < RETRY_AFTER_MS.length) setRetry({ key, count: tries + 1 });
            else markCanvasFailed(key);
          }
        );
      },
      tries > 0 ? RETRY_AFTER_MS[tries - 1] : underway ? 0 : MUSIC_VIDEO_DELAY_MS
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, known, wantsVideo, resolved, enabled, active, onlineEnabled, playing, tries]);

  const onPhone = known?.uri.startsWith('file:') ?? false;
  useEffect(() => {
    if (!onPhone || !enabled || !active || !onlineEnabled || !playing) return;
    const timer = setTimeout(() => {
      const current = trackRef.current;
      if (!current) return;
      void renewOldPick(current).then((changed) => {
        if (changed) keepWithDownload(current.id);
      });
    }, MUSIC_VIDEO_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key, onPhone, enabled, active, onlineEnabled, playing]);

  const handleError = useCallback(
    (_message?: string) => {
      const times = (broken.get(key) ?? 0) + 1;
      broken.set(key, times % MAX_BROKEN);
      if (times >= MAX_BROKEN) {
        markCanvasFailed(key);
        setResolved({ key, status: 'failed' });
      }
      forgetStreamedClip(key);
      // Every page that showed it now looks for a working one, together.
      forgetCanvas(key);
    },
    [key]
  );

  if (known && enabled) {
    return {
      uri: known.uri,
      status: 'ready',
      provider: known.provider,
      settled: true,
      handleError,
    };
  }

  // A result from another recording is never shown, even for one frame.
  const stale = resolved.key !== key;
  if (stale) {
    return {
      uri: null,
      status: !enabled
        ? 'idle'
        : canvasRecentlyFailed(key)
          ? 'unavailable'
          : active
            ? 'resolving'
            : 'idle',
      settled: canvasRecentlyFailed(key),
      handleError,
    };
  }
  return {
    uri: null,
    status: resolved.status,
    settled: resolved.status === 'failed' || canvasRecentlyFailed(key),
    handleError,
  };
}
