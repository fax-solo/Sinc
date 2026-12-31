/**
 * Brings downloaded songs back after a restore.
 *
 * A reinstall wipes app storage: only the audio in Music/Sinc and the backup
 * file survive. Audio is reconnected by name and size; what is really gone
 * (a deleted song, every Canvas video) is fetched again in the background,
 * under the same connection rules as any other download.
 */
import { nativeBridge } from '../native';
import type { ScannedAudioFile } from '../native/types';
import { canvasStorageKey } from '../canvas/canvasIdentity';
import {
  deriveDownloadedIds,
  isDownloadInProgress,
  isPrivateDownloadUri,
  publicFileName,
  recordAllowsEngine,
  recordRequestType,
  refreshConnection,
  useDownloadsStore,
  type DownloadRecord,
} from '../library/downloadsStore';
import {
  LYRICS_CACHE_MAX,
  isLyricsPinned,
  pinLyrics,
  pinnedLyricsCount,
  useLyricsStore,
} from '../lyrics/lyricsStore';
import { storage, STORAGE_KEYS } from '../../utils/storage';

/** Written by versions that left missing songs for the user to fix. */
const LEGACY_MISSING_ERROR =
  'The backed-up audio file was not found on this device. Download it again.';
export const UNVERIFIED_FILE_ERROR =
  'Could not verify the backed-up audio file on this device. Allow storage access and download it again.';

const LAUNCH_DELAY_MS = 20_000;
const RESTORE_DELAY_MS = 3_000;
/** The connection was gone or not allowed; look again later. */
const HELD_BACK_DELAY_MS = 5 * 60_000;
/** Videos come one by one, so playing music keeps most of the connection. */
const BETWEEN_VIDEOS_MS = 1_500;

export type RestoreFile = Pick<ScannedAudioFile, 'fileName' | 'uri'> & { sizeBytes?: number };

/** "Song (1).mp3" and "Song.m4a" are both files of a song called "Song". */
function baseName(fileName: string): string {
  return fileName
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/, '')
    .replace(/ \(\d+\)$/, '')
    .trim();
}

/**
 * Finds the file of each song. Songs can share a title, and Android then adds a
 * number the backup may not know, so the size decides first. No file is ever
 * given to two songs.
 */
export function matchRestoredFiles(
  records: DownloadRecord[],
  scanned: RestoreFile[]
): Map<string, RestoreFile> {
  const files = [...new Map(scanned.map((file) => [file.uri, file])).values()];
  const found = new Map<string, RestoreFile>();
  const taken = new Set<string>();
  const byBase = new Map<string, RestoreFile[]>();
  for (const file of files) {
    const key = baseName(file.fileName);
    byBase.set(key, [...(byBase.get(key) ?? []), file]);
  }
  const pass = (accepts: (record: DownloadRecord, file: RestoreFile) => boolean): void => {
    for (const record of records) {
      if (found.has(record.jobId)) continue;
      const base = baseName(record.publishedName ?? publicFileName(record.track));
      const file = byBase.get(base)?.find((each) => !taken.has(each.uri) && accepts(record, each));
      if (!file) continue;
      found.set(record.jobId, file);
      taken.add(file.uri);
    }
  };
  const sameName = (record: DownloadRecord, file: RestoreFile): boolean =>
    record.publishedName?.toLowerCase() === file.fileName.toLowerCase();
  const sameSize = (record: DownloadRecord, file: RestoreFile): boolean =>
    Boolean(record.sizeBytes) && record.sizeBytes === file.sizeBytes;
  pass((record, file) => sameName(record, file) && sameSize(record, file));
  pass(sameSize);
  pass(sameName);
  return found;
}

/** App storage did not survive, so a saved Canvas has to be fetched again. */
function withoutOldCanvas(record: DownloadRecord): DownloadRecord {
  const had = record.canvasUri != null || record.canvasAsset?.state === 'downloaded';
  return {
    ...record,
    canvasUri: undefined,
    canvasSizeBytes: undefined,
    canvasAsset: had ? { state: 'waiting', updatedAt: Date.now() } : record.canvasAsset,
  };
}

function reconnected(record: DownloadRecord, file: RestoreFile): DownloadRecord {
  return {
    ...withoutOldCanvas(record),
    phase: 'completed',
    progress: 100,
    localUri: file.uri,
    // Adopt the name that actually exists on this device and drop the old URI:
    // after a reinstall it points at a dead MediaStore row, and removePublished
    // prefers a URI over the name fallback.
    publishedName: file.fileName,
    publishedUri: undefined,
    privateCopy: undefined,
    copiesDiffer: undefined,
    // The file was located, not re-verified. Never carry a previous "verified"
    // claim into a restored library.
    verificationStatus: 'unverified',
    verificationReason: 'restored from backup; not re-verified',
    failureCategory: undefined,
    attempts: 0,
    retryAt: undefined,
    error: undefined,
  };
}

function withoutFile(record: DownloadRecord, patch: Partial<DownloadRecord>): DownloadRecord {
  return {
    ...withoutOldCanvas(record),
    progress: 0,
    localUri: undefined,
    // The public row was not found; keeping its name/URI could delete a
    // different song with the same title later.
    publishedName: undefined,
    publishedUri: undefined,
    privateCopy: undefined,
    copiesDiffer: undefined,
    verificationStatus: undefined,
    verificationReason: undefined,
    attempts: 0,
    retryAt: undefined,
    ...patch,
  };
}

/** An earlier restore could not find the file of this song. */
function lostInRestore(record: DownloadRecord): boolean {
  return (
    record.phase === 'failed' &&
    (record.error === LEGACY_MISSING_ERROR || record.error === UNVERIFIED_FILE_ERROR)
  );
}

/** The song was on the phone once, or was on its way. */
function wasWanted(record: DownloadRecord): boolean {
  return record.phase !== 'failed' || record.completedAt != null || lostInRestore(record);
}

/** A song this install already has must not be replaced by an older record. */
function stillOnPhone(record: DownloadRecord, files: RestoreFile[] | null): boolean {
  if (record.phase !== 'completed' || !record.localUri) return false;
  if (!files || !record.localUri.startsWith('file://') || isPrivateDownloadUri(record.localUri)) {
    return true;
  }
  return files.some((file) => file.uri === record.localUri);
}

/**
 * The download list after a restore. `files` is null when the folders could not
 * be read: then nothing is known to be missing, and nothing is downloaded twice.
 */
export function restoreDownloadRecords(
  backedUp: DownloadRecord[],
  current: DownloadRecord[],
  files: RestoreFile[] | null
): DownloadRecord[] {
  const kept = new Map(
    current
      .filter((record) => stillOnPhone(record, files))
      .map((record) => [record.track.id, record])
  );
  const open = backedUp.filter((record) => !kept.has(record.track.id));
  const keptUris = new Set([...kept.values()].map((record) => record.localUri));
  const found = matchRestoredFiles(
    open,
    (files ?? []).filter((file) => !keptUris.has(file.uri))
  );
  const restored = open.map((record) => {
    const file = found.get(record.jobId);
    if (file) return reconnected(record, file);
    if (!wasWanted(record)) return withoutFile(record, { phase: 'failed' });
    return files
      ? withoutFile(record, { phase: 'queued', error: undefined })
      : withoutFile(record, { phase: 'failed', error: UNVERIFIED_FILE_ERROR });
  });
  return [...restored, ...kept.values()];
}

/** Null without storage access, or when the folders cannot be read. */
export async function scanRestoreFiles(): Promise<RestoreFile[] | null> {
  if (!nativeBridge.backup.available()) return null;
  try {
    const scanned = await nativeBridge.backup.scanDownloadedFiles();
    return scanned.filter(
      (file) => typeof file?.fileName === 'string' && typeof file?.uri === 'string'
    );
  } catch (error) {
    console.warn('Could not scan downloaded files during restore:', error);
    return null;
  }
}

export function hasLyrics(trackId: string): boolean {
  const cached = useLyricsStore.getState().cache[trackId];
  return Boolean(cached && (cached.lines?.length > 0 || cached.plain));
}

/** Restored lyrics of downloaded songs must not be the first ones cleared. */
export function protectRestoredLyrics(): void {
  for (const record of useDownloadsStore.getState().downloads) {
    if (pinnedLyricsCount() >= LYRICS_CACHE_MAX) return;
    if (record.lyricsAsset?.state === 'downloaded' && hasLyrics(record.track.id)) {
      pinLyrics(record.track.id);
    }
  }
}

function needsLyrics(record: DownloadRecord): boolean {
  if (record.phase !== 'completed') return false;
  const state = record.lyricsAsset?.state;
  if (state !== 'waiting' && state !== 'downloaded') return false;
  return !hasLyrics(record.track.id);
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> | null = null;
/** Changes with each restore, so work for the previous list stops. */
let generation = 0;

function replaceRecords(change: (record: DownloadRecord) => DownloadRecord): void {
  useDownloadsStore.setState((state) => {
    const downloads = state.downloads.map(change);
    return { downloads, downloadedIds: deriveDownloadedIds(downloads) };
  });
}

/** Songs an earlier restore could not find. False when that is still unclear. */
async function reconnectMissing(): Promise<boolean> {
  const { downloads } = useDownloadsStore.getState();
  if (!downloads.some(lostInRestore)) return true;
  const files = await scanRestoreFiles();
  if (!files) return false;
  const used = new Set(downloads.map((record) => record.localUri));
  const found = matchRestoredFiles(
    downloads.filter(lostInRestore),
    files.filter((file) => !used.has(file.uri))
  );
  replaceRecords((record) => {
    if (!lostInRestore(record)) return record;
    const file = found.get(record.jobId);
    return file
      ? reconnected(record, file)
      : withoutFile(record, { phase: 'queued', error: undefined });
  });
  return true;
}

function startQueued(): void {
  const { downloads, downloadTrack, pausedIds } = useDownloadsStore.getState();
  for (const record of downloads) {
    if (record.phase !== 'queued' || pausedIds.has(record.jobId)) continue;
    void downloadTrack(record.track, {
      priority: 'bulk',
      allowEngine: recordAllowsEngine(record),
      requestType: recordRequestType(record),
    }).catch(() => undefined);
  }
}

/** Rows that say a Canvas is saved although its file is gone. */
export async function findLostCanvases(): Promise<boolean> {
  const { canvas } = nativeBridge;
  if (!canvas?.available()) return true;
  const claims = (record: DownloadRecord): boolean =>
    record.phase === 'completed' && record.canvasAsset?.state === 'downloaded';
  if (!useDownloadsStore.getState().downloads.some(claims)) return true;
  const saved = await canvas.list().catch(() => null);
  if (!saved) return false;
  const keys = new Set(saved.map((asset) => asset.key));
  replaceRecords((record) =>
    claims(record) && !keys.has(canvasStorageKey(record.track)) ? withoutOldCanvas(record) : record
  );
  return true;
}

async function repair(pauseMs: number): Promise<void> {
  const mine = generation;
  const reconnectedAll = await reconnectMissing();
  if (mine !== generation) return;
  startQueued();
  protectRestoredLyrics();
  const canvasesKnown = await findLostCanvases();

  const canvasReady = Boolean(nativeBridge.canvas?.available());
  const jobs = useDownloadsStore.getState().downloads.map((record) => record.jobId);
  for (const jobId of jobs) {
    const find = (): DownloadRecord | undefined =>
      useDownloadsStore.getState().downloads.find((record) => record.jobId === jobId);
    const record = find();
    if (!record || record.phase !== 'completed') continue;
    // More lyrics than the app keeps would only push each other out.
    const lyrics =
      needsLyrics(record) &&
      (isLyricsPinned(record.track.id) || pinnedLyricsCount() < LYRICS_CACHE_MAX);
    const video = canvasReady && record.canvasAsset?.state === 'waiting';
    if (!lyrics && !video) continue;
    if ((await refreshConnection()) !== null) {
      schedule(HELD_BACK_DELAY_MS);
      return;
    }
    if (mine !== generation) return;
    if (lyrics) await useDownloadsStore.getState().retryLyricsAsset(jobId);
    if (mine !== generation) return;
    // Not if it was removed, or fetched by playing the song, in the meantime.
    if (video && find()?.canvasAsset?.state === 'waiting') {
      await useDownloadsStore.getState().retryCanvasAsset(jobId);
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    if (mine !== generation) return;
  }
  if (reconnectedAll && canvasesKnown) storage.setString(STORAGE_KEYS.RESTORE_REPAIRED, '1');
}

/** Runs one pass; concurrent calls share it. Failures are kept per song. */
export function repairRestoredDownloads(pauseMs = BETWEEN_VIDEOS_MS): Promise<void> {
  running ??= repair(pauseMs)
    .catch((error: unknown) => console.warn('Sinc could not finish the restore:', error))
    .finally(() => {
      running = null;
    });
  return running;
}

function schedule(delayMs: number): void {
  if (timer != null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    // A pass for the previous list is stopping; the new list needs its own.
    void Promise.resolve(running).then(() => repairRestoredDownloads());
  }, delayMs);
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** Call after the download list was replaced by a restored one. */
export function startRestoreRepair(): void {
  generation += 1;
  storage.remove(STORAGE_KEYS.RESTORE_REPAIRED);
  if (nativeBridge.downloader.available()) schedule(RESTORE_DELAY_MS);
}

/**
 * Finishes a restore that was cut short. Also runs once after an update, for
 * libraries restored by a version that left songs without lyrics or Canvas.
 */
export function continueRestoreRepair(): void {
  if (storage.getString(STORAGE_KEYS.RESTORE_REPAIRED) === '1') return;
  if (!nativeBridge.downloader.available()) return;
  if (useDownloadsStore.getState().downloads.length === 0) return;
  schedule(LAUNCH_DELAY_MS);
}

/** Songs that still have to be downloaded again. */
export function pendingRestoredDownloads(records: DownloadRecord[]): number {
  return records.filter((record) => isDownloadInProgress(record.phase)).length;
}

export function resetRestoreRepairForTests(): void {
  generation += 1;
  if (timer != null) clearTimeout(timer);
  timer = null;
  running = null;
}
