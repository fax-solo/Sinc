import type { CanonicalTrack } from '@sinc/shared';
import {
  type DownloadPriority,
  type DownloadRequestType,
  isDownloadInProgress,
  useDownloadsStore,
} from './downloadsStore';

export interface QueueDownloadResult {
  queued: number;
  skipped: number;
}

export interface QueueDownloadOptions {
  allowEngine?: boolean;
  priority?: DownloadPriority;
  requestType?: DownloadRequestType;
}

/**
 * Queues a user-selected batch of songs. Completed downloads and jobs already
 * in the queue are skipped. Concurrency is capped by the store scheduler
 * (downloadLimit).
 *
 * Each track tries direct licensed sources (Archive/Jamendo/FMA) first and
 * falls back to the on-device engine unless a caller explicitly passes
 * `allowEngine: false`. The policy is persisted on each record so it survives
 * an app restart.
 */
export async function queueTracksForDownload(
  tracks: CanonicalTrack[],
  opts?: QueueDownloadOptions
): Promise<QueueDownloadResult> {
  let queued = 0;
  let skipped = 0;
  const priority = opts?.priority ?? 'bulk';
  const requestType: DownloadRequestType =
    opts?.requestType ?? (priority === 'bulk' ? 'bulk' : 'individual');
  const allowEngine = opts?.allowEngine ?? true;
  for (const track of tracks) {
    const store = useDownloadsStore.getState();
    const existing = store.getDownload(track.id);
    if (
      (existing?.phase === 'completed' && existing.localUri) ||
      (existing && isDownloadInProgress(existing.phase))
    ) {
      skipped += 1;
      continue;
    }
    void store.downloadTrack(track, { priority, allowEngine, requestType }).catch(() => undefined);
    queued += 1;
  }
  return { queued, skipped };
}

/** Deletes the saved files of these songs, and stops the ones still on their way. */
export async function deleteDownloads(
  trackIds: readonly string[]
): Promise<{ deleted: number; failed: number }> {
  let deleted = 0;
  let failed = 0;
  for (const trackId of new Set(trackIds)) {
    const { downloads, removeDownload } = useDownloadsStore.getState();
    const records = downloads.filter((record) => record.track.id === trackId);
    if (records.length === 0) continue;
    try {
      for (const record of records) await removeDownload(record.jobId);
      deleted += 1;
    } catch {
      failed += 1;
    }
  }
  return { deleted, failed };
}
