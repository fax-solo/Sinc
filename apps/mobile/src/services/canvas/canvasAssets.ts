/**
 * Canvas asset management: local storage inspection, authorized caching and
 * removal. The native module owns the files; this module owns the policy.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { nativeBridge } from '../native';
import type { NativeCanvasAsset, NativeCanvasStorageStats } from '../native/types';
import { canvasStorageKey } from './canvasIdentity';
import { resolveCanvas, type CanvasResolverDeps } from './canvasResolver';

export type CanvasAssetState = 'downloaded' | 'unavailable' | 'failed';

export interface CanvasAssetResult {
  state: CanvasAssetState;
  uri?: string;
  sizeBytes?: number;
  provider?: string;
  reason?: string;
}

/** True when this build can persist Canvas files at all. */
export function canvasStorageAvailable(): boolean {
  return Boolean(nativeBridge.canvas?.available?.());
}

export async function localCanvasAsset(
  track: Pick<CanonicalTrack, 'id' | 'title'>
): Promise<NativeCanvasAsset | null> {
  const canvas = nativeBridge.canvas;
  if (!canvas?.available()) return null;
  try {
    return await canvas.local(canvasStorageKey(track));
  } catch {
    return null;
  }
}

export async function removeCanvasAsset(
  track: Pick<CanonicalTrack, 'id' | 'title'>
): Promise<void> {
  const canvas = nativeBridge.canvas;
  if (!canvas?.available()) return;
  await canvas.remove(canvasStorageKey(track));
}

export async function canvasStorageStats(): Promise<NativeCanvasStorageStats> {
  const canvas = nativeBridge.canvas;
  if (!canvas?.available()) return { canvasBytes: 0, count: 0 };
  try {
    return await canvas.stats();
  } catch {
    return { canvasBytes: 0, count: 0 };
  }
}

export async function canvasAssetList(): Promise<NativeCanvasAsset[]> {
  const canvas = nativeBridge.canvas;
  if (!canvas?.available()) return [];
  try {
    return await canvas.list();
  } catch {
    return [];
  }
}

/**
 * Deletes every stored Canvas file. Used by the storage screen after the
 * per-download records are updated; returns the bytes that were freed.
 */
export async function clearAllCanvasAssets(): Promise<number> {
  const canvas = nativeBridge.canvas;
  if (!canvas?.available()) return 0;
  const assets = await canvasAssetList();
  let freed = 0;
  for (const asset of assets) {
    try {
      await canvas.remove(asset.key);
      freed += asset.sizeBytes ?? 0;
    } catch {
      // Best effort: the next stats() shows what remains.
    }
  }
  return freed;
}

/**
 * Resolves and persists an authorized Canvas for offline playback.
 *
 * Returns a state instead of throwing: a missing Canvas is a normal outcome
 * and must never fail the audio download that owns this track. Only a source
 * whose authorization explicitly allows offline storage is written to disk.
 */
export async function ensureCanvasOffline(
  track: CanonicalTrack,
  opts: {
    resolverDeps?: CanvasResolverDeps;
    onlineEnabled?: boolean;
    timeoutMs?: number;
    /** Where to look when the song has no authorized Canvas. */
    musicVideo?: (track: CanonicalTrack) => Promise<{ uri: string; sizeBytes?: number } | null>;
  } = {}
): Promise<CanvasAssetResult> {
  let resolution;
  try {
    resolution = await resolveCanvas(track, opts.resolverDeps, {
      onlineEnabled: opts.onlineEnabled,
      timeoutMs: opts.timeoutMs,
      purpose: 'save',
    });
  } catch {
    return { state: 'failed', reason: 'Canvas lookup failed' };
  }
  const videoAllowed = opts.musicVideo && opts.onlineEnabled !== false;
  const fromVideo = resolution.status === 'available' ? resolution.source === 'clip' : videoAllowed;
  if (fromVideo && opts.musicVideo) {
    try {
      const clip = await opts.musicVideo(track);
      if (!clip) return { state: 'unavailable', reason: 'No music video found for this song' };
      return { state: 'downloaded', ...clip, provider: 'music video' };
    } catch {
      return { state: 'failed', reason: 'The music video could not be fetched right now' };
    }
  }
  if (resolution.status !== 'available') {
    return {
      state: resolution.retryable ? 'failed' : 'unavailable',
      reason: resolution.reason,
    };
  }
  if (resolution.source === 'local') {
    return {
      state: 'downloaded',
      uri: resolution.uri,
      ...(resolution.sizeBytes !== undefined ? { sizeBytes: resolution.sizeBytes } : {}),
      provider: resolution.provider,
    };
  }
  if (!resolution.offlineAvailable) {
    return {
      state: 'unavailable',
      reason: 'This Canvas is not authorized for offline storage',
    };
  }
  const canvas = nativeBridge.canvas;
  if (!canvas?.available()) {
    return { state: 'unavailable', reason: 'Canvas storage is unavailable on this build' };
  }
  try {
    const stored = await canvas.cache(resolution.uri, canvasStorageKey(track));
    if (!stored?.localUri) {
      return { state: 'failed', reason: 'Canvas was not stored' };
    }
    return {
      state: 'downloaded',
      uri: stored.localUri,
      sizeBytes: stored.sizeBytes,
      provider: resolution.provider,
    };
  } catch (error) {
    return {
      state: 'failed',
      reason: error instanceof Error ? error.message : 'Canvas download failed',
    };
  }
}
