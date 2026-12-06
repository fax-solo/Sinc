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
 * (MAX_CONCURRENT_DOWNLOADS = 2).
 *
 * This is a bulk request: the on-device engine is off unless a caller
 * explicitly says otherwise, and a bulk request can never be converted into an
 * engine download by a later retry. The licensing policy is persisted on each
 * record so it survives an app restart.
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
  const allowEngine = requestType === 'bulk' ? false : (opts?.allowEngine ?? false);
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
    // Start jobs at a short cadence so source resolution does not stampede.
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  return { queued, skipped };
}
