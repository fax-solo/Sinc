/**
 * Keeps one copy of each downloaded song instead of two.
 *
 * Native prepares a download in app storage and copies it to Music/Sinc. This
 * routine later moves the library onto the public copy and removes the app
 * copy, for new downloads and for ones made by older versions:
 *
 *   1. native reads both files completely; only identical ones continue
 *   2. the row is saved with the public URI, remembering the app copy
 *   3. native compares once more and deletes the app copy
 *
 * A crash between any two steps leaves a playable row and is picked up on the
 * next launch. Whenever something does not match, both files stay.
 */
import { nativeBridge } from '../native';
import { usePlayerStore } from '../player/playerStore';
import {
  deriveDownloadedIds,
  isPrivateDownloadUri,
  queueCleanupTask,
  useDownloadsStore,
  type DownloadRecord,
} from './downloadsStore';

/** Rows saved together, so a large library does not rewrite its state per song. */
const BATCH_SIZE = 25;
const LAUNCH_DELAY_MS = 15_000;
const CHANGE_DELAY_MS = 5_000;

export const MISSING_FILE_ERROR =
  'The saved file is no longer on this phone. Download the song again.';

/** App copies that could not be handled; not read again until the next launch. */
const skippedThisSession = new Set<string>();
let running: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function needsCompare(record: DownloadRecord): boolean {
  return (
    record.phase === 'completed' &&
    !record.privateCopy &&
    !record.copiesDiffer &&
    record.localUri != null &&
    isPrivateDownloadUri(record.localUri) &&
    Boolean(record.publishedUri || record.publishedName) &&
    !skippedThisSession.has(record.localUri)
  );
}

function needsRelease(record: DownloadRecord): boolean {
  return (
    record.phase === 'completed' &&
    record.privateCopy != null &&
    record.localUri != null &&
    !isPrivateDownloadUri(record.localUri) &&
    !skippedThisSession.has(record.privateCopy)
  );
}

/** The player may still hold the app copy of these songs open. */
export function isNearPlayback(trackId: string): boolean {
  const { queue, currentIndex, status } = usePlayerStore.getState();
  if (status === 'idle') return false;
  return queue
    .slice(Math.max(0, currentIndex - 1), currentIndex + 2)
    .some((track) => track.id === trackId);
}

/** Applies patches in one save. A row that changed meanwhile is left alone. */
function patchRecords(
  patches: Map<string, { expected: DownloadRecord; patch: Partial<DownloadRecord> }>
): void {
  if (patches.size === 0) return;
  useDownloadsStore.setState((state) => {
    const downloads = state.downloads.map((record) => {
      const entry = patches.get(record.jobId);
      if (
        !entry ||
        record.phase !== 'completed' ||
        record.localUri !== entry.expected.localUri ||
        record.privateCopy !== entry.expected.privateCopy
      ) {
        return record;
      }
      return { ...record, ...entry.patch };
    });
    return { downloads, downloadedIds: deriveDownloadedIds(downloads) };
  });
}

async function comparePass(): Promise<void> {
  const compare = nativeBridge.downloader.comparePublicCopy;
  if (!compare) return;
  const candidates = useDownloadsStore.getState().downloads.filter(needsCompare);
  for (let start = 0; start < candidates.length; start += BATCH_SIZE) {
    const patches = new Map<string, { expected: DownloadRecord; patch: Partial<DownloadRecord> }>();
    for (const record of candidates.slice(start, start + BATCH_SIZE)) {
      const localUri = record.localUri!;
      const result = await compare(localUri, record.publishedUri, record.publishedName).catch(
        () => null
      );
      const uri = result?.uri;
      // A public file found by name may belong to another song's row. Sharing
      // it would let removing one song delete the other.
      const shared =
        uri != null &&
        ([...patches.values()].some(({ patch }) => patch.localUri === uri) ||
          useDownloadsStore
            .getState()
            .downloads.some(
              (other) =>
                other.jobId !== record.jobId &&
                (other.localUri === uri || other.publishedUri === uri)
            ));
      if (result?.status === 'identical' && uri && !shared) {
        patches.set(record.jobId, {
          expected: record,
          patch: { localUri: uri, publishedUri: uri, privateCopy: localUri },
        });
      } else if (result?.status === 'different' || shared) {
        patches.set(record.jobId, { expected: record, patch: { copiesDiffer: true } });
      } else {
        skippedThisSession.add(localUri);
      }
    }
    patchRecords(patches);
    await releasePass();
  }
}

async function releasePass(): Promise<void> {
  const release = nativeBridge.downloader.releasePrivateCopy;
  if (!release) return;
  const candidates = useDownloadsStore
    .getState()
    .downloads.filter((record) => needsRelease(record) && !isNearPlayback(record.track.id));
  for (let start = 0; start < candidates.length; start += BATCH_SIZE) {
    const patches = new Map<string, { expected: DownloadRecord; patch: Partial<DownloadRecord> }>();
    for (const record of candidates.slice(start, start + BATCH_SIZE)) {
      const privateCopy = record.privateCopy!;
      // Shares the queue with cancel/remove cleanup: a new download of the same
      // song, which reuses this path, waits until this is finished.
      await queueCleanupTask(record.jobId, async () => {
        const current = useDownloadsStore
          .getState()
          .downloads.find((candidate) => candidate.jobId === record.jobId);
        if (
          current?.phase !== 'completed' ||
          current.privateCopy !== privateCopy ||
          !current.localUri ||
          isPrivateDownloadUri(current.localUri)
        ) {
          return;
        }
        const status = await release(privateCopy, current.localUri).catch(() => 'unavailable');
        if (status === 'removed') {
          patches.set(record.jobId, { expected: current, patch: { privateCopy: undefined } });
        } else if (status === 'missing' || status === 'different') {
          // The public file was deleted or edited since the comparison: play
          // the untouched app copy again.
          patches.set(record.jobId, {
            expected: current,
            patch: { localUri: privateCopy, privateCopy: undefined, copiesDiffer: true },
          });
        } else {
          skippedThisSession.add(privateCopy);
        }
      });
    }
    patchRecords(patches);
  }
}

/** Runs one full pass; concurrent calls share it. */
export function tidyStoredCopies(): Promise<void> {
  running ??= releasePass()
    .then(comparePass)
    .catch((err: unknown) => console.warn('Sinc could not tidy stored songs:', err))
    .finally(() => {
      running = null;
    });
  return running;
}

/**
 * Called when a downloaded song could not be played. Points its row at a copy
 * that still exists, or marks it as needing a new download when the file is
 * certainly gone. An unclear answer changes nothing.
 */
export async function recheckDownloadedFile(trackId: string): Promise<void> {
  const record = useDownloadsStore.getState().getDownload(trackId);
  if (record?.phase !== 'completed' || !record.localUri?.startsWith('content://')) return;
  const exists = await (
    nativeBridge.downloader.publicCopyExists?.(record.localUri) ?? Promise.resolve(null)
  ).catch(() => null);
  if (exists !== false) return;
  const patch: Partial<DownloadRecord> = record.privateCopy
    ? { localUri: record.privateCopy, privateCopy: undefined, copiesDiffer: true }
    : {
        phase: 'failed',
        progress: 0,
        error: MISSING_FILE_ERROR,
        localUri: undefined,
        // Keeping the name could later delete another song with the same title.
        publishedName: undefined,
        publishedUri: undefined,
      };
  patchRecords(new Map([[record.jobId, { expected: record, patch }]]));
}

function schedule(delayMs: number): void {
  if (timer != null) return;
  const next = setTimeout(() => {
    timer = null;
    void tidyStoredCopies();
  }, delayMs);
  (next as unknown as { unref?: () => void }).unref?.();
  timer = next;
}

function hasWork(): boolean {
  return useDownloadsStore
    .getState()
    .downloads.some(
      (record) => needsCompare(record) || (needsRelease(record) && !isNearPlayback(record.track.id))
    );
}

/** Tidies shortly after launch, after each download, and as playback moves on. */
export function startStoredCopyCleanup(): () => void {
  if (!nativeBridge.downloader.comparePublicCopy) return () => undefined;
  if (hasWork()) schedule(LAUNCH_DELAY_MS);
  const stopDownloads = useDownloadsStore.subscribe((state, previous) => {
    if (state.downloads !== previous.downloads && hasWork()) schedule(CHANGE_DELAY_MS);
  });
  const stopPlayer = usePlayerStore.subscribe((state, previous) => {
    if (state.currentIndex !== previous.currentIndex && hasWork()) schedule(CHANGE_DELAY_MS);
  });
  return () => {
    stopDownloads();
    stopPlayer();
    if (timer != null) clearTimeout(timer);
    timer = null;
  };
}

export function resetStoredCopiesForTests(): void {
  skippedThisSession.clear();
  if (timer != null) clearTimeout(timer);
  timer = null;
  running = null;
}
