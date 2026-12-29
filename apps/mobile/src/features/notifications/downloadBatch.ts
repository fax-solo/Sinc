/**
 * Follows the download list and tells when a batch is over: the songs that ran
 * from the first one started to the moment nothing is left to do. A playlist is
 * one event this way, not sixty.
 */
import type { DownloadRecord } from '../../services/library/downloadsStore';
import type { DownloadQueueState } from '../../services/notifications';

export interface DownloadQueue {
  /** Songs that are neither finished nor paused by the user. */
  left: number;
  state: DownloadQueueState;
  /** Jobs that wait for a connection. */
  waiting: string[];
}

export interface FinishedBatch {
  completed: DownloadRecord[];
  failed: DownloadRecord[];
}

interface Rules {
  inProgress: (record: DownloadRecord) => boolean;
  /** The job goes on by itself once there is internet or Wi-Fi. */
  waits: (record: DownloadRecord) => boolean;
  awaited: () => 'offline' | 'wifi';
}

export class DownloadBatch {
  private running = new Set<string>();
  private ended = new Map<string, DownloadRecord>();

  constructor(private readonly rules: Rules) {}

  /** Starts over with a list whose past does not matter, as after a restore. */
  reset(downloads: readonly DownloadRecord[]): void {
    this.ended.clear();
    this.running = new Set(
      downloads.filter((record) => this.rules.inProgress(record)).map((record) => record.jobId)
    );
  }

  observe(
    downloads: readonly DownloadRecord[],
    pausedIds: ReadonlySet<string>
  ): { queue: DownloadQueue; started: boolean; finished: FinishedBatch | null } {
    const waiting: string[] = [];
    const running = new Set<string>();
    let started = false;
    let left = 0;
    let retrying = 0;

    for (const record of downloads) {
      const { jobId } = record;
      if (this.rules.inProgress(record)) {
        running.add(jobId);
        if (!this.running.has(jobId)) started = true;
        // Tried again within the batch: only its last result counts.
        this.ended.delete(jobId);
        const waits = this.rules.waits(record);
        if (pausedIds.has(jobId) && !waits) continue;
        left += 1;
        if (waits) waiting.push(jobId);
        else if (record.retryAt) retrying += 1;
      } else if (this.running.has(jobId)) {
        this.ended.set(jobId, record);
      }
    }
    // Whatever is gone from the list was cancelled or deleted by the user.
    this.running = running;

    let state: DownloadQueueState = 'running';
    if (left > 0 && waiting.length + retrying === left) {
      state = retrying > 0 ? 'retrying' : this.rules.awaited();
    }
    const queue = { left, state, waiting };
    if (left > 0 || this.ended.size === 0) return { queue, started, finished: null };

    const results = [...this.ended.values()];
    this.ended.clear();
    return {
      queue,
      started,
      finished: {
        completed: results.filter((record) => record.phase === 'completed'),
        failed: results.filter((record) => record.phase === 'failed'),
      },
    };
  }
}

const songs = (count: number) => `${count} ${count === 1 ? 'song' : 'songs'}`;

/** Up to three titles, then a count. */
function titles(records: DownloadRecord[]): string {
  const named = records.slice(0, 3).map((record) => record.track.title);
  const more = records.length - named.length;
  return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
}

export interface BatchNews {
  /** The job of a single song, or null for several. */
  jobId: string | null;
  title: string;
  body: string;
  failed: boolean;
}

export function newsOf({ completed, failed }: FinishedBatch): BatchNews {
  const [only] = [...completed, ...failed];
  if (only && completed.length + failed.length === 1) {
    return failed.length === 1
      ? {
          jobId: only.jobId,
          title: 'Download failed',
          body: only.error
            ? `${only.track.title}: ${only.error}`
            : `${only.track.title} could not be downloaded.`,
          failed: true,
        }
      : {
          jobId: only.jobId,
          title: 'Download complete',
          body: `${only.track.title} is ready offline.`,
          failed: false,
        };
  }
  const parts = [
    ...(completed.length > 0 ? [`${songs(completed.length)} downloaded`] : []),
    ...(failed.length > 0
      ? [completed.length > 0 ? `${failed.length} failed` : `${songs(failed.length)} failed`]
      : []),
  ];
  return {
    jobId: null,
    title: parts.join(', '),
    body: failed.length > 0 ? `Not downloaded: ${titles(failed)}` : titles(completed),
    failed: failed.length > 0,
  };
}
