/**
 * Optional offline assets attached to a downloaded track.
 *
 * Audio is the essential download. Lyrics and Canvas are independent extras:
 * each has its own state, its own retry and its own removal, and a failure in
 * either never reopens or invalidates a completed audio record.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { useLyricsStore, pinLyrics } from '../lyrics/lyricsStore';
import type { DownloadPreferencesData } from './downloadPreferences';

export type OptionalAssetState =
  | 'off'
  | 'waiting'
  | 'downloading'
  | 'verifying'
  | 'downloaded'
  | 'unavailable'
  | 'failed'
  | 'disabled';

export interface OptionalAssetInfo {
  state: OptionalAssetState;
  reason?: string;
  provider?: string;
  /** True only when the stored lyrics document actually has timed lines. */
  synced?: boolean;
  uri?: string;
  sizeBytes?: number;
  updatedAt?: number;
}

export interface RequestedAssets {
  lyrics: boolean;
  canvas: boolean;
}

/** Snapshot of the settings at the moment the download started. */
export function requestedAssetsFor(prefs: DownloadPreferencesData): RequestedAssets {
  return { lyrics: prefs.downloadLyrics, canvas: prefs.downloadCanvas };
}

export function isPendingAsset(state: OptionalAssetState | undefined): boolean {
  return state === 'waiting' || state === 'downloading' || state === 'verifying';
}

export function assetStateLabel(state: OptionalAssetState | undefined): string {
  switch (state) {
    case 'waiting':
      return 'Waiting';
    case 'downloading':
      return 'Downloading';
    case 'verifying':
      return 'Verifying';
    case 'downloaded':
      return 'Saved';
    case 'unavailable':
      return 'Unavailable';
    case 'failed':
      return 'Failed';
    case 'disabled':
      return 'Off';
    default:
      return 'Not saved';
  }
}

/**
 * A Canvas can turn up after its song was downloaded. True when that download
 * should get it now: asked for, not there yet, and not removed by the user.
 */
export function downloadStillWantsCanvas(
  record:
    | { phase: string; requestedAssets?: RequestedAssets; canvasAsset?: OptionalAssetInfo }
    | undefined,
  downloadCanvas: boolean
): boolean {
  if (record?.phase !== 'completed') return false;
  if (!(record.requestedAssets?.canvas ?? downloadCanvas)) return false;
  const state = record.canvasAsset?.state;
  return state === undefined || state === 'unavailable' || state === 'failed';
}

/** Short tone for compact badges: success, error, muted. */
export function assetStateTone(
  state: OptionalAssetState | undefined
): 'success' | 'error' | 'warning' | 'muted' {
  if (state === 'downloaded') return 'success';
  if (state === 'failed') return 'error';
  if (state === 'unavailable') return 'warning';
  if (state === 'downloading' || state === 'verifying' || state === 'waiting') return 'success';
  return 'muted';
}

/**
 * A process death during an optional asset leaves a persisted in-flight state.
 * It is normalized to a retryable failure instead of resuming silently (the
 * native partial cannot be trusted across processes).
 */
export function normalizeInterruptedAsset(
  info: OptionalAssetInfo | undefined
): OptionalAssetInfo | undefined {
  if (!info) return info;
  if (info.state !== 'downloading' && info.state !== 'verifying') return info;
  return {
    ...info,
    state: 'failed',
    reason: 'Interrupted by app restart. Retry to continue.',
    updatedAt: Date.now(),
  };
}

export interface OfflineAssetSummary {
  audio: 'downloaded' | 'pending' | 'failed' | 'none';
  lyrics: OptionalAssetState;
  canvas: OptionalAssetState;
  /** Compact line for the downloads list. */
  line: string;
}

export function summarizeOfflineAssets(record: {
  phase: string;
  localUri?: string;
  lyricsAsset?: OptionalAssetInfo;
  canvasAsset?: OptionalAssetInfo;
}): OfflineAssetSummary {
  const audio =
    record.phase === 'completed' && record.localUri
      ? 'downloaded'
      : record.phase === 'failed'
        ? 'failed'
        : record.phase === 'completed'
          ? 'none'
          : 'pending';
  const lyrics = record.lyricsAsset?.state ?? 'off';
  const canvas = record.canvasAsset?.state ?? 'off';
  const audioLabel = audio === 'downloaded' ? 'Audio' : audio === 'pending' ? 'Audio…' : 'Audio';
  return {
    audio,
    lyrics,
    canvas,
    line: `${audioLabel} · Lyrics ${assetStateLabel(lyrics)} · Canvas ${assetStateLabel(canvas)}`,
  };
}

export interface LyricsAssetResult {
  state: 'downloaded' | 'unavailable' | 'failed';
  provider?: string;
  synced?: boolean;
  reason?: string;
}

/**
 * Ensures the exact recording's lyrics are in the shared MMKV cache and pins
 * them against eviction. Reuses the existing resolver; no second database and
 * no invented timestamps.
 */
export async function ensureLyricsOffline(
  track: CanonicalTrack,
  opts: { forceRefresh?: boolean } = {}
): Promise<LyricsAssetResult> {
  try {
    const store = useLyricsStore.getState();
    if (opts.forceRefresh) {
      // An explicit retry may clear a definitive miss, but never the user's
      // own imported document.
      const existing = store.getCached?.(track.id) ?? null;
      if (existing && existing.provider !== 'imported') {
        store.clearLyrics?.(track.id);
      }
    }
    await store.loadLyrics(track);
    const cached = useLyricsStore.getState().getCached?.(track.id) ?? null;
    if (!cached) {
      return { state: 'failed', reason: 'Lyrics could not be fetched right now' };
    }
    if (cached.lines.length === 0 && !cached.plain) {
      return { state: 'unavailable', reason: 'No lyrics found for this recording' };
    }
    pinLyrics(track.id);
    return {
      state: 'downloaded',
      provider: cached.provider,
      synced: cached.synced === true && cached.lines.length > 0,
    };
  } catch (error) {
    return {
      state: 'failed',
      reason: error instanceof Error ? error.message : 'Lyrics download failed',
    };
  }
}
