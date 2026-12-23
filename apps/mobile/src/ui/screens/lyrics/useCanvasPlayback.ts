/**
 * Resolves a Canvas for the current track without ever blocking the lyrics
 * screen. Resolution has a short timeout, failures are remembered briefly so a
 * permanently unavailable video is not retried in a loop, and a native decode
 * error drops straight back to the artwork treatment.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CanonicalTrack } from '@sinc/shared';
import { canvasStorageKey } from '../../../services/canvas/canvasIdentity';
import { resolveCanvas } from '../../../services/canvas/canvasResolver';
import {
  canvasRecentlyFailed,
  markCanvasFailed,
} from '../../../services/canvas/canvasFailureCache';

export type CanvasPlaybackStatus = 'idle' | 'resolving' | 'ready' | 'unavailable' | 'failed';

export interface CanvasPlayback {
  uri: string | null;
  status: CanvasPlaybackStatus;
  provider?: string;
  /** Native reported a decode/format error; artwork takes over. */
  handleError: (message?: string) => void;
}

export const CANVAS_RESOLVE_TIMEOUT_MS = 3500;
export {
  CANVAS_FAILURE_TTL_MS,
  resetCanvasFailureCacheForTests as resetCanvasFailureMemoForTests,
} from '../../../services/canvas/canvasFailureCache';

interface ResolvedCanvas {
  key: string;
  uri: string | null;
  status: CanvasPlaybackStatus;
  provider?: string;
}

const EMPTY: ResolvedCanvas = { key: '', uri: null, status: 'idle' };

export function useCanvasPlayback(
  track: CanonicalTrack | null,
  opts: { enabled: boolean; active: boolean; onlineEnabled: boolean }
): CanvasPlayback {
  const { enabled, active, onlineEnabled } = opts;
  const key = track ? canvasStorageKey(track) : '';
  const [resolved, setResolved] = useState<ResolvedCanvas>(EMPTY);
  // Track object identity changes on queue reorders; only the ref is updated
  // for those, so the lookup is keyed by the exact recording instead.
  const trackRef = useRef(track);
  useEffect(() => {
    trackRef.current = track;
  }, [track]);

  useEffect(() => {
    const current = trackRef.current;
    if (!current || !enabled || !active) return;
    if (canvasRecentlyFailed(key)) return;
    let cancelled = false;
    void resolveCanvas(current, undefined, {
      onlineEnabled,
      timeoutMs: CANVAS_RESOLVE_TIMEOUT_MS,
    }).then((resolution) => {
      if (cancelled) return;
      if (resolution.status === 'available') {
        setResolved({
          key,
          uri: resolution.uri,
          status: 'ready',
          provider: resolution.provider,
        });
      } else {
        markCanvasFailed(key);
        setResolved({ key, uri: null, status: 'unavailable' });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key, enabled, active, onlineEnabled]);

  const handleError = useCallback(
    (_message?: string) => {
      markCanvasFailed(key);
      setResolved({ key, uri: null, status: 'failed' });
    },
    [key]
  );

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
      handleError,
    };
  }
  return {
    uri: resolved.uri,
    status: resolved.status,
    provider: resolved.provider,
    handleError,
  };
}
