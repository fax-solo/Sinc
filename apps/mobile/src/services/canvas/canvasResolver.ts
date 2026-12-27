/**
 * Canvas resolution chain. Exact recording identity only, short timeout, and
 * every failure is a fallback - never an exception that reaches the lyrics
 * screen or playback.
 *
 * Order:
 *   1. locally stored, validated Canvas (offline-safe)
 *   2. cached, still-valid authorized source
 *   3. online authorized lookup, only when enabled
 *   4. unavailable (caller keeps the artwork treatment)
 */
import type { CanonicalTrack } from '@sinc/shared';
import { nativeBridge } from '../native';
import type { NativeCanvasAsset } from '../native/types';
import { canvasChoiceOf } from './canvasChoices';
import { canvasStorageKey, canvasTrackFingerprint } from './canvasIdentity';
import {
  canvasSourceIsValid,
  getAuthorizedCanvasSource,
  lookupOnlineCanvas,
  type AuthorizedCanvasSource,
} from './canvasSources';

/** `clip` is on the phone too, but only until the room is needed. */
export type CanvasSourceKind = 'local' | 'clip' | 'authorized' | 'online';

export type CanvasResolution =
  | {
      status: 'available';
      uri: string;
      source: CanvasSourceKind;
      /** A local copy exists (or was produced), so playback works offline. */
      offlineAvailable: boolean;
      width?: number;
      height?: number;
      durationMs?: number;
      sizeBytes?: number;
      provider?: string;
      authorization?: string;
    }
  | {
      status: 'unavailable';
      reason: string;
      /** Nobody answered (offline, slow, broken): worth asking again soon. */
      retryable?: boolean;
    };

export interface CanvasResolverDeps {
  local: (key: string) => Promise<NativeCanvasAsset | null>;
  authorizedSource: (track: CanonicalTrack) => AuthorizedCanvasSource | null;
  lookupOnline?: (
    track: CanonicalTrack,
    timeoutMs: number
  ) => Promise<AuthorizedCanvasSource | null>;
  now: () => number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(
      () => {
        if (settled) return;
        settled = true;
        resolve(fallback);
      },
      Math.max(0, timeoutMs)
    );
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      }
    );
  });
}

export function defaultCanvasResolverDeps(): CanvasResolverDeps {
  return {
    local: async (key) => {
      const canvas = nativeBridge.canvas;
      if (!canvas?.available()) return null;
      try {
        return await canvas.local(key);
      } catch {
        return null;
      }
    },
    authorizedSource: (track) => getAuthorizedCanvasSource(track),
    lookupOnline: (track, timeoutMs) => lookupOnlineCanvas(track, timeoutMs),
    now: () => Date.now(),
  };
}

/**
 * Resolves the best usable Canvas for a track. The `onlineEnabled` flag comes
 * from the user's settings; false still allows a stored Canvas, and saving one
 * that is already known. A video is only streamed when that is allowed too.
 */
export async function resolveCanvas(
  track: CanonicalTrack,
  deps: CanvasResolverDeps = defaultCanvasResolverDeps(),
  opts: { onlineEnabled?: boolean; timeoutMs?: number; purpose?: 'play' | 'save' } = {}
): Promise<CanvasResolution> {
  const key = canvasStorageKey(track);
  const timeoutMs = opts.timeoutMs ?? 3500;

  // 1. Local, already validated copy wins: it works offline and needs no
  // network round-trip.
  const local = await withTimeout(deps.local(key), timeoutMs, null);
  if (local?.localUri) {
    return {
      status: 'available',
      uri: local.localUri,
      source: local.kept === false ? 'clip' : 'local',
      offlineAvailable: true,
      ...(local.width !== undefined ? { width: local.width } : {}),
      ...(local.height !== undefined ? { height: local.height } : {}),
      ...(local.durationMs !== undefined ? { durationMs: local.durationMs } : {}),
      ...(local.sizeBytes !== undefined ? { sizeBytes: local.sizeBytes } : {}),
      provider: 'local',
    };
  }

  // The user's own pick goes before any other source.
  if (canvasChoiceOf(track.id)?.video) {
    return { status: 'unavailable', reason: 'Another video was chosen' };
  }

  // 2. Cached authorized source, still valid.
  let authorized = deps.authorizedSource(track);
  if (authorized && !canvasSourceIsValid(authorized, deps.now())) authorized = null;
  if (authorized && opts.purpose !== 'save') {
    if (opts.onlineEnabled === false) {
      return { status: 'unavailable', reason: 'Online Canvas is off' };
    }
    if (!authorized.streamAllowed) {
      return { status: 'unavailable', reason: 'This Canvas may only be played from a download' };
    }
  }
  if (authorized) {
    return {
      status: 'available',
      uri: authorized.url,
      source: 'authorized',
      offlineAvailable: authorized.offlineAllowed,
      provider: authorized.provider,
      authorization: authorized.authorization,
    };
  }

  // 3. Optional online lookup. Guarded by the same exact-identity checks.
  if (opts.onlineEnabled !== false && deps.lookupOnline) {
    let answered = false;
    const online = await withTimeout(
      deps.lookupOnline(track, timeoutMs).then((source) => {
        answered = true;
        if (!source) return null;
        if (!canvasSourceIsValid(source, deps.now())) return null;
        if (opts.purpose !== 'save' && !source.streamAllowed) return null;
        if (source.trackId !== track.id) return null;
        if (source.fingerprint !== canvasTrackFingerprint(track)) return null;
        return source;
      }),
      timeoutMs,
      null
    );
    if (online) {
      return {
        status: 'available',
        uri: online.url,
        source: 'online',
        offlineAvailable: online.offlineAllowed,
        provider: online.provider,
        authorization: online.authorization,
      };
    }
    if (!answered) {
      return { status: 'unavailable', reason: 'Canvas lookup did not answer', retryable: true };
    }
  }

  return { status: 'unavailable', reason: 'No authorized Canvas for this recording' };
}
