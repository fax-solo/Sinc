/**
 * Downloads store (local build). Sources are resolved on-device, never on a
 * server:
 *   1. A direct, keyless (or config-keyed) URL is preferred: Internet Archive
 *      -> Jamendo (key) -> Free Music Archive (key). Those transfer through
 *      the native downloader and are published to the Music/Sinc MediaStore.
 *   2. Otherwise the bundled yt-dlp binary resolves + downloads the best
 *      SoundCloud/YouTube match to app storage.
 *
 * Every record is persisted, so a killed app never loses a download and
 * in-flight ones are resumed on the next launch. Native progress events are
 * throttled to keep the JS thread responsive during large transfers.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { CanonicalTrack } from '@sinc/shared';
import { config } from '../../app/config';
import { nativeBridge } from '../native';
import type { NativeDownloadStage } from '../native/types';
import { unpinLyrics, useLyricsStore } from '../lyrics/lyricsStore';
import { useLyricsPreferences } from '../lyrics/lyricsPreferences';
import { track as trackAnalytics } from '../analytics/analytics';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useDownloadProgressStore } from './downloadProgressStore';
import {
  ensureCanvasOffline,
  removeCanvasAsset as deleteLocalCanvas,
} from '../canvas/canvasAssets';
import { keepMusicVideoClip } from '../canvas/musicVideoCanvas';
import { forgetCanvasFailure } from '../canvas/canvasFailureCache';
import { canvasStorageKey } from '../canvas/canvasIdentity';
import {
  ensureLyricsOffline,
  normalizeInterruptedAsset,
  requestedAssetsFor,
  type OptionalAssetInfo,
  type RequestedAssets,
} from './downloadAssets';
import { getDevicePerformance } from '../display/devicePerformance';
import {
  automaticAtOnce,
  isAudioQualityTier,
  nativeQualityFor,
  sourceQualityFor,
  targetKbpsFor,
  useDownloadPreferences,
  type AudioQualityTier,
} from './downloadPreferences';
import {
  findArchiveSource,
  extensionForDownloadSource,
  findAudiusSource,
  findFmaSource,
  findJamendoSource,
  searchTitle,
  type LocalDownloadSource,
} from '../providers/download-source';
import { resolvePreviewUrl } from '../providers/preview';
import { forgetMatch, resolveDirect } from '../providers/ytmusic';
import { useProfileStore } from '../../features/profile/profileStore';
import { validateDownloadDuration } from './downloadValidation';
import { trackOf } from './libraryItems';
import { variantIdentityKey } from './trackVariant';
import {
  DownloadPermissionError,
  permissionAllowsDownload,
  permissionFromTrackMetadata,
  strongestPermission,
  type DownloadPermission,
  type DownloadPermissionState,
} from './downloadPermission';
import { coverForSystem } from '../../api/artwork';
export * from './downloadValidation';
import {
  backoffDelayMs,
  classifyDownloadFailure,
  downloadFailureMessage,
  DOWNLOAD_FAILURE_CATEGORIES,
  errorCode,
  httpStatusFromError,
  isAudioMismatchError,
  isRejectedSourceError,
  isCancelledDownloadError,
  isTransientDownloadError,
  isTransientHttpStatus,
  isUnreachableNetworkError,
  isVerificationInfraError,
  type DownloadFailureCategory,
} from './downloadErrors';
export * from './downloadErrors';

export type DownloadPhase =
  | 'queued'
  | 'source'
  | 'transfer'
  | 'processing'
  | 'tagging'
  | 'converting'
  | 'validating'
  | 'publishing'
  | 'completed'
  | 'failed';

/** User taps jump bulk imports; restart resumes queue behind both. */
export type DownloadPriority = 'user' | 'resume' | 'bulk';

/**
 * The user-visible request that created this job. This is distinct from queue
 * priority: a bulk request may be resumed at user priority, but it still must
 * never use the on-device engine. Persisted explicitly so retries and restarts
 * cannot turn a bulk import into an engine download (or vice versa).
 */
export type DownloadRequestType = 'individual' | 'bulk';

/**
 * Content verification outcome recorded on a completed download:
 * - verified: duration and content fingerprint both agree;
 * - partially_verified: one independent signal agreed, the other was unavailable;
 * - unverified: the file is readable but no identity signal could be applied;
 * - rejected: the audio was proven wrong and must not be kept.
 */
export type DownloadVerificationStatus =
  'verified' | 'partially_verified' | 'unverified' | 'rejected';

/** True while a record still owns a queue slot or a native transfer. */
export function isDownloadInProgress(phase: DownloadPhase): boolean {
  return (
    phase === 'queued' ||
    phase === 'source' ||
    phase === 'transfer' ||
    phase === 'processing' ||
    phase === 'tagging' ||
    phase === 'converting' ||
    phase === 'validating' ||
    phase === 'publishing'
  );
}

/** Monotonic native stages: late/duplicate events must not move backwards. */
const DOWNLOAD_STAGE_RANK: Record<NativeDownloadStage, number> = {
  processing: 2,
  tagging: 3,
  converting: 4,
  validating: 5,
  publishing: 6,
};

const IN_PROGRESS_RANK: Partial<Record<DownloadPhase, number>> = {
  transfer: 1,
  processing: 2,
  tagging: 3,
  converting: 4,
  validating: 5,
  publishing: 6,
};

function isNativeDownloadStage(value: unknown): value is NativeDownloadStage {
  return (
    value === 'processing' ||
    value === 'tagging' ||
    value === 'converting' ||
    value === 'validating' ||
    value === 'publishing'
  );
}

export interface DownloadRecord {
  jobId: string;
  track: CanonicalTrack;
  localUri?: string;
  sizeBytes?: number;
  provider?: string | null;
  phase: DownloadPhase;
  progress: number;
  error?: string;
  createdAt: number;
  completedAt?: number;
  /** Consecutive automatic transfer attempts, persisted across restarts. */
  attempts?: number;
  /** Epoch ms before which an automatic retry must not start. */
  retryAt?: number;
  /**
   * Paused by the app because the network policy forbade it, not by the user.
   * Persisted so the download still resumes by itself after a restart.
   */
  pausedForPolicy?: boolean;
  /** Times this job waited for a connection although the device was online. */
  networkWaits?: number;
  /** Whether this task may fall back to the on-device yt-dlp engine. */
  allowEngine?: boolean;
  /**
   * Original request policy. Missing on legacy rows; those are treated
   * conservatively as bulk unless their stored allowEngine explicitly says
   * otherwise.
   */
  requestType?: DownloadRequestType;
  /** Explicit content-verification state; absent means unverified. */
  verificationStatus?: DownloadVerificationStatus;
  /** Why verification was skipped (e.g. no usable catalog preview). */
  verificationReason?: string;
  /** Classified reason for the last failure; cleared on a new attempt. */
  failureCategory?: DownloadFailureCategory;
  /** Actual Music/Sinc display name; may differ from publicFileName (m4a/webm). */
  publishedName?: string;
  /** Actual MediaStore URI; preferred over name-based cleanup. */
  publishedUri?: string;
  /**
   * App-storage copy still to be deleted: the song already plays from the
   * identical public copy in `localUri` (see storedCopies.ts).
   */
  privateCopy?: string;
  /** The two copies are not interchangeable, so both are kept. */
  copiesDiffer?: boolean;
  /**
   * Monotonic attempt counter for this job. A report from a superseded
   * attempt is identifiable instead of being mistaken for the latest one.
   */
  attemptGeneration?: number;
  /** Rights state that authorized this download (never optimistically set). */
  permission?: DownloadPermission;
  /** Quality target captured when the download started. */
  audioQuality?: { tier: AudioQualityTier; targetKbps: number };
  /** Optional-asset policy captured at request time, not read live. */
  requestedAssets?: RequestedAssets;
  /** Offline lyrics state, independent from the audio phase. */
  lyricsAsset?: OptionalAssetInfo;
  /** Offline Canvas state, independent from the audio phase. */
  canvasAsset?: OptionalAssetInfo;
  /** Local Canvas file for this exact recording. */
  canvasUri?: string;
  canvasSizeBytes?: number;
}

/**
 * Resolves whether a record may use the engine. Explicit `allowEngine: false`
 * is always honored; otherwise both individual and bulk downloads may fall back
 * to the on-device engine when no direct source is available (still capped by
 * see downloadLimit).
 */
export function recordAllowsEngine(
  record: Pick<DownloadRecord, 'requestType' | 'allowEngine'>
): boolean {
  return record.allowEngine !== false;
}

export function recordRequestType(
  record: Pick<DownloadRecord, 'requestType' | 'allowEngine'>
): DownloadRequestType {
  if (record.requestType) return record.requestType;
  return record.allowEngine === true ? 'individual' : 'bulk';
}

interface DownloadsState {
  downloads: DownloadRecord[];
  downloadedIds: ReadonlySet<string>;
  pausedIds: ReadonlySet<string>;
  isDownloaded: (trackId: string) => boolean;
  getDownload: (trackId: string) => DownloadRecord | undefined;
  downloadTrack: (
    track: CanonicalTrack,
    opts?: {
      resumePart?: boolean;
      priority?: DownloadPriority;
      allowEngine?: boolean;
      requestType?: DownloadRequestType;
    }
  ) => Promise<void>;
  pauseDownload: (jobId: string) => Promise<void>;
  resumeDownload: (jobId: string) => Promise<void>;
  cancelDownload: (jobId: string) => Promise<void>;
  /** Re-runs a failed job (transient failures already auto-retry). */
  retryDownload: (
    jobId: string,
    opts?: { allowEngine?: boolean; requestType?: DownloadRequestType }
  ) => Promise<void>;
  setPhaseTransfer: (jobId: string) => void;
  removeDownload: (jobId: string) => Promise<void>;
  /** Retries only the lyrics asset of a completed download (no audio transfer). */
  retryLyricsAsset: (jobId: string) => Promise<void>;
  /** Retries only the Canvas asset of a completed download (no audio transfer). */
  retryCanvasAsset: (jobId: string) => Promise<void>;
  /** Removes offline lyrics without touching the downloaded audio. */
  removeLyricsAsset: (jobId: string) => Promise<void>;
  /** Removes the local Canvas without touching audio or lyrics. */
  removeCanvasAsset: (jobId: string) => Promise<void>;
  /** Queues an arbitrary http(s) URL (audio file or supported page) as a track. */
  importFromUrl: (url: string, title?: string) => Promise<void>;
  resumeInFlight: () => Promise<void>;
  /** Re-runs jobs parked by connection loss; called on reconnect. */
  resumeWaiting: () => Promise<void>;
}

const PROGRESS_THROTTLE_MS = 250;

/** Automatic transfer retries: three waits before the job is marked failed. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000] as const;
/** YouTube refuses a song for about a minute; asking sooner is pointless. */
const REFUSED_DELAYS_MS = [40_000, 90_000, 180_000] as const;

/**
 * One short retry for a preview/decode failure. The downloaded file is kept,
 * so this re-verifies the same bytes instead of transferring them again; a
 * second failure is reported (as unverified/failed) instead of looping.
 */
const VERIFICATION_RETRY_DELAY_MS = 3_000;

/**
 * How many other uploads to try after a finished one was refused. Each try is a
 * full transfer, so this stays small.
 */
const MAX_SOURCE_SWITCHES = 2;

/**
 * Waits (about a minute each) granted to a job whose lookups cannot reach the
 * network while the device says it is online. After that it fails honestly.
 */
const MAX_NETWORK_WAITS = 5;

/** After a refusal YouTube gets fewer requests for a while, not more. */
const CALM_MS = 3 * 60 * 1000;
const CALM_LIMIT = 2;
let calmUntil = 0;

/** How many songs download at once right now. */
export function downloadLimit(): number {
  const { atOnce } = useDownloadPreferences.getState();
  const wanted = atOnce === 'auto' ? automaticAtOnce(getDevicePerformance()) : atOnce;
  return Date.now() < calmUntil ? Math.min(wanted, CALM_LIMIT) : wanted;
}

const PRIORITY_RANK: Record<DownloadPriority, number> = {
  user: 0,
  resume: 1,
  bulk: 2,
};

interface QueuedDownload {
  jobId: string;
  priority: DownloadPriority;
  order: number;
  run: () => Promise<void>;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  cancelled: boolean;
}

const downloadQueue: QueuedDownload[] = [];
const queuedDownloads = new Map<string, QueuedDownload>();
const runningDownloads = new Map<string, Promise<void>>();
let runningDownloadCount = 0;
/** Songs whose wait is over; they go before the ones that have not started. */
let returningCount = 0;
let queueOrder = 0;

function hasScheduledDownload(jobId: string): boolean {
  return queuedDownloads.has(jobId) || runningDownloads.has(jobId);
}

function hasRunningDownload(jobId: string): boolean {
  return runningDownloads.has(jobId);
}

function pumpDownloadQueue(): void {
  while (runningDownloadCount + returningCount < downloadLimit() && downloadQueue.length > 0) {
    const entry = downloadQueue.shift();
    if (!entry) return;
    queuedDownloads.delete(entry.jobId);
    if (entry.cancelled) {
      entry.resolve();
      continue;
    }
    runningDownloadCount += 1;
    const running = (async () => {
      try {
        await entry.run();
        entry.resolve();
      } catch (error) {
        entry.reject(error);
      } finally {
        runningDownloadCount = Math.max(0, runningDownloadCount - 1);
        runningDownloads.delete(entry.jobId);
        pumpDownloadQueue();
      }
    })();
    runningDownloads.set(entry.jobId, running);
  }
}

/** A song that waits before its next try leaves its place to another one. */
async function waitOutsideQueue(ms: number, stopped: () => boolean): Promise<void> {
  runningDownloadCount -= 1;
  pumpDownloadQueue();
  await sleepUnlessStopped(ms, stopped);
  returningCount += 1;
  while (runningDownloadCount >= downloadLimit() && !stopped()) await sleep(250);
  returningCount -= 1;
  runningDownloadCount += 1;
}

/**
 * Enqueues one job and resolves only when its run settles. A duplicate call
 * returns the existing queued/running promise instead of starting a second
 * native transfer or resetting the row.
 */
function scheduleDownload(
  jobId: string,
  priority: DownloadPriority,
  run: () => Promise<void>
): Promise<void> {
  const queued = queuedDownloads.get(jobId);
  if (queued) return queued.promise;
  const running = runningDownloads.get(jobId);
  if (running) return running;

  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const entry: QueuedDownload = {
    jobId,
    priority,
    order: queueOrder,
    run,
    promise,
    resolve,
    reject,
    cancelled: false,
  };
  queueOrder += 1;
  queuedDownloads.set(jobId, entry);
  downloadQueue.push(entry);
  // Stable priority order: a later user tap starts before an earlier bulk item.
  downloadQueue.sort(
    (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.order - b.order
  );
  pumpDownloadQueue();
  return promise;
}

/** Drops a not-yet-started job; active jobs are stopped through the native bridge. */
function cancelQueuedDownload(jobId: string): boolean {
  const entry = queuedDownloads.get(jobId);
  if (!entry) return false;
  entry.cancelled = true;
  queuedDownloads.delete(jobId);
  entry.resolve();
  pumpDownloadQueue();
  return true;
}

/** Session tokens so a killed run's rejection can't clobber a newer launch. */
const launchToken = new Map<string, number>();

/** Jobs started in the current JS process (so retryDownload only resumes same-session partials). */
const sessionAttemptedJobs = new Set<string>();

/** Test isolation: callers must have settled real runs before resetting. */
export function resetDownloadQueueForTests(): void {
  for (const entry of [...queuedDownloads.values()]) {
    entry.cancelled = true;
    entry.resolve();
  }
  downloadQueue.length = 0;
  queuedDownloads.clear();
  runningDownloads.clear();
  runningDownloadCount = 0;
  returningCount = 0;
  calmUntil = 0;
  launchToken.clear();
  sessionAttemptedJobs.clear();
  for (const timer of retryTimers.values()) clearTimeout(timer);
  retryTimers.clear();
  pendingCleanup.clear();
}

/** Finds the persisted record for a native event by jobId, if any. */
function recordByJobId(jobId: string): DownloadRecord | undefined {
  return useDownloadsStore.getState().downloads.find((d) => d.jobId === jobId);
}

/** Timers for persisted backoff windows; re-armable after a process restart. */
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearRetryTimer(jobId: string): void {
  const timer = retryTimers.get(jobId);
  if (!timer) return;
  clearTimeout(timer);
  retryTimers.delete(jobId);
}

/**
 * Waits out a persisted retry window. A restart before `retryAt` re-arms the
 * same wait instead of hammering the host or skipping the backoff.
 */
function scheduleRetryResume(record: DownloadRecord): void {
  const delayMs = Math.max(0, (record.retryAt ?? 0) - Date.now());
  clearRetryTimer(record.jobId);
  const timer = setTimeout(() => {
    retryTimers.delete(record.jobId);
    const current = recordByJobId(record.jobId);
    if (!current || !isDownloadInProgress(current.phase)) return;
    if (useDownloadsStore.getState().pausedIds.has(record.jobId)) return;
    // A new process cannot prove which source produced the old partial.
    void useDownloadsStore.getState().downloadTrack(current.track, {
      resumePart: false,
      priority: 'resume',
      allowEngine: recordAllowsEngine(current),
      requestType: recordRequestType(current),
    });
  }, delayMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  retryTimers.set(record.jobId, timer);
}

/**
 * Removes a job's private artifacts even when the transfer never completed and
 * therefore has no `localUri`. Cancelling only the native process left `.part`
 * files (and, for the engine, eventually a tagged file) on disk forever.
 */
/** Clears the native recovery journal once JS owns the final state. */
function ackNativeJob(jobId: string): void {
  void nativeBridge.downloader.ack?.(jobId)?.catch(() => undefined);
}

async function removeNativeArtifacts(record: DownloadRecord): Promise<void> {
  // Once a song only exists as its public copy, the URI holds no file name.
  // The app-storage name is derived from the track, as when it was downloaded.
  const publicOnly = record.localUri?.startsWith('content://') ?? false;
  const privateUri = record.privateCopy ?? (publicOnly ? undefined : record.localUri);
  const fileName = privateUri?.split('/').pop() ?? safeFileName(record.track);
  // Never invent a public name: a cancelled job that never published would
  // otherwise delete an unrelated song that happens to share the title.
  const published = record.publishedName;
  const engineSource =
    privateUri?.includes('/sinc_yt/') ||
    record.provider === 'youtube' ||
    record.provider === 'soundcloud';
  try {
    if (engineSource) {
      await nativeBridge.yt.remove?.(fileName, published, record.publishedUri);
    } else if (privateUri) {
      await nativeBridge.downloader.remove(record.jobId, fileName, published, record.publishedUri);
    } else {
      // The job was cancelled before it recorded a provider. Try both
      // module-owned directories; each cleanup is confined to its own dir.
      await nativeBridge.yt.remove?.(fileName, published, record.publishedUri);
      await nativeBridge.downloader.remove(record.jobId, fileName, published, record.publishedUri);
    }
  } catch {
    // Local cleanup is best-effort; the store record is what matters.
  }
  ackNativeJob(record.jobId);
}

/**
 * Native cleanup is keyed by the track-derived job id. If the user cancels
 * and immediately re-downloads, the old cleanup must finish before the new
 * transfer starts — otherwise it can discard the new job's partial/output.
 */
const pendingCleanup = new Map<string, Promise<void>>();

export function queueCleanupTask(jobId: string, task: () => Promise<void>): Promise<void> {
  const previous = pendingCleanup.get(jobId) ?? Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(task)
    .catch(() => undefined);
  pendingCleanup.set(jobId, current);
  void current.finally(() => {
    if (pendingCleanup.get(jobId) === current) pendingCleanup.delete(jobId);
  });
  return current;
}

function queueNativeCleanup(record: DownloadRecord): Promise<void> {
  return queueCleanupTask(record.jobId, () => removeNativeArtifacts(record));
}

function shortHash(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36).padStart(6, '0').slice(-6);
}

/** True for a finished file in one of the app's own download folders. */
export function isPrivateDownloadUri(uri: string): boolean {
  return uri.startsWith('file://') && /\/(sinc_downloads|sinc_yt)\/[^/]+$/.test(uri);
}

/** A name with the real extension; a content:// URI does not carry one. */
export function downloadFileName(
  record: Pick<DownloadRecord, 'localUri' | 'publishedName'>
): string | undefined {
  return record.localUri?.startsWith('content://')
    ? record.publishedName
    : record.localUri?.split('?')[0];
}

export function mimeForLocalUri(uri: string): string {
  const lower = uri.toLowerCase().split('?')[0];
  if (lower.endsWith('.ogg') || lower.endsWith('.oga') || lower.endsWith('.opus'))
    return 'audio/ogg';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4') || lower.endsWith('.m4b'))
    return 'audio/mp4';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.wav')) return 'audio/wav';
  return 'audio/mpeg';
}

export function safeFileName(track: CanonicalTrack, extension = 'mp3'): string {
  const raw = `${track.artists[0]?.name ?? 'unknown'}-${track.title}`
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const ext = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
  return `${raw || 'track'}-${shortHash(track.id)}.${ext}`;
}

/** Display name for the published copy in Music/Sinc: just the song title. */
export function publicFileName(track: CanonicalTrack, extension = 'mp3'): string {
  const raw = track.title
    .replace(/[/\\:*?"<>|]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 100);
  const ext = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
  return `${raw || 'song'}.${ext}`;
}

function idsOf(items: Array<{ id?: string; track?: { id: string } }>): Set<string> {
  return new Set(items.map((i) => i.track?.id ?? i.id).filter((id): id is string => Boolean(id)));
}

export function deriveDownloadedIds(downloads: DownloadRecord[]): Set<string> {
  // A completed row with no file is not a usable download. It must remain
  // visible as needing repair instead of being hidden behind the "downloaded"
  // shortcut in every collection screen. A rejected verification is never a
  // usable download either, even if a stale row says completed.
  return idsOf(
    downloads.filter(
      (d) => d.phase === 'completed' && Boolean(d.localUri) && d.verificationStatus !== 'rejected'
    )
  );
}

const DOWNLOAD_PHASES = new Set<DownloadPhase>([
  'queued',
  'source',
  'transfer',
  'processing',
  'tagging',
  'converting',
  'validating',
  'publishing',
  'completed',
  'failed',
]);

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const ASSET_STATES: ReadonlySet<string> = new Set([
  'off',
  'waiting',
  'downloading',
  'verifying',
  'downloaded',
  'unavailable',
  'failed',
  'disabled',
]);

/** Persisted optional-asset state is upgrade-boundary data: validate it. */
function normalizeAssetInfo(value: unknown): OptionalAssetInfo | undefined {
  if (!isRecordObject(value)) return undefined;
  const state = value.state;
  if (typeof state !== 'string' || !ASSET_STATES.has(state)) return undefined;
  return normalizeInterruptedAsset({
    state: state as OptionalAssetInfo['state'],
    reason: typeof value.reason === 'string' ? value.reason : undefined,
    provider: typeof value.provider === 'string' ? value.provider : undefined,
    synced: value.synced === true ? true : undefined,
    uri: typeof value.uri === 'string' ? value.uri : undefined,
    sizeBytes:
      typeof value.sizeBytes === 'number' && Number.isFinite(value.sizeBytes)
        ? value.sizeBytes
        : undefined,
    updatedAt:
      typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)
        ? value.updatedAt
        : undefined,
  });
}

function normalizeRequestedAssets(value: unknown): RequestedAssets | undefined {
  if (!isRecordObject(value)) return undefined;
  if (typeof value.lyrics !== 'boolean' || typeof value.canvas !== 'boolean') return undefined;
  return { lyrics: value.lyrics, canvas: value.canvas };
}

function normalizeAudioQuality(
  value: unknown
): { tier: AudioQualityTier; targetKbps: number } | undefined {
  if (!isRecordObject(value) || !isAudioQualityTier(value.tier)) return undefined;
  return { tier: value.tier, targetKbps: targetKbpsFor(value.tier) };
}

/**
 * Persisted state is user data crossing an app upgrade boundary. Validate it
 * before handing it to the scheduler: one malformed row used to be able to
 * crash hydration or revive an impossible phase.
 */
function normalizeDownloadRecord(value: unknown): DownloadRecord | null {
  if (!isRecordObject(value)) return null;
  const jobId = value.jobId;
  const track = isRecordObject(value.track) ? trackOf(value.track) : null;
  const phase = value.phase;
  if (typeof jobId !== 'string' || !jobId) return null;
  if (typeof phase !== 'string' || !DOWNLOAD_PHASES.has(phase as DownloadPhase)) return null;
  if (!track) return null;
  if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)) return null;

  const legacyAllowEngine = value.allowEngine === true;
  const rawRequestType = value.requestType;
  const requestType: DownloadRequestType =
    rawRequestType === 'individual' || rawRequestType === 'bulk'
      ? rawRequestType
      : legacyAllowEngine
        ? 'individual'
        : 'bulk';
  const allowEngine = value.allowEngine !== false;
  const verificationStatus =
    value.verificationStatus === 'verified' ||
    value.verificationStatus === 'partially_verified' ||
    value.verificationStatus === 'unverified' ||
    value.verificationStatus === 'rejected'
      ? value.verificationStatus
      : undefined;
  const verificationReason =
    typeof value.verificationReason === 'string' ? value.verificationReason : undefined;
  const failureCategory =
    typeof value.failureCategory === 'string' &&
    DOWNLOAD_FAILURE_CATEGORIES.has(value.failureCategory)
      ? (value.failureCategory as DownloadFailureCategory)
      : undefined;
  const permission = normalizePermission(value.permission);
  const audioQuality = normalizeAudioQuality(value.audioQuality);
  const requestedAssets = normalizeRequestedAssets(value.requestedAssets);
  const lyricsAsset = normalizeAssetInfo(value.lyricsAsset);
  const canvasAsset = normalizeAssetInfo(value.canvasAsset);
  const canvasUri =
    typeof value.canvasUri === 'string' && value.canvasUri ? value.canvasUri : undefined;
  const canvasSizeBytes =
    typeof value.canvasSizeBytes === 'number' && Number.isFinite(value.canvasSizeBytes)
      ? value.canvasSizeBytes
      : undefined;

  return {
    ...(value as unknown as DownloadRecord),
    jobId,
    track,
    phase: phase as DownloadPhase,
    requestType,
    allowEngine,
    verificationStatus,
    verificationReason,
    failureCategory,
    permission,
    audioQuality,
    requestedAssets,
    lyricsAsset,
    canvasAsset,
    canvasUri,
    canvasSizeBytes,
  };
}

const PERMISSION_STATES: ReadonlySet<string> = new Set([
  'verified_permitted',
  'verified_restricted',
  'unknown',
  'not_permitted',
]);

/** Persisted permission is validated like any other upgrade-boundary data. */
function normalizePermission(value: unknown): DownloadPermission | undefined {
  if (!isRecordObject(value)) return undefined;
  const state = value.state;
  if (typeof state !== 'string' || !PERMISSION_STATES.has(state)) return undefined;
  return {
    state: state as DownloadPermissionState,
    reason: typeof value.reason === 'string' ? value.reason : undefined,
    license: typeof value.license === 'string' ? value.license : undefined,
    attribution: typeof value.attribution === 'string' ? value.attribution : undefined,
  };
}

/** Exported for upgrade/migration tests; the persist middleware uses it too. */
export function normalizePersistedDownloads(value: unknown): DownloadRecord[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .map(normalizeDownloadRecord)
    .filter((record): record is DownloadRecord => record != null);

  // Keep one row per track. Prefer a completed row with a real file (terminal
  // user data), otherwise the newest attempt.
  const byTrack = new Map<string, DownloadRecord>();
  for (const record of normalized) {
    const existing = byTrack.get(record.track.id);
    if (!existing) {
      byTrack.set(record.track.id, record);
      continue;
    }
    const existingUsable = existing.phase === 'completed' && Boolean(existing.localUri);
    const candidateUsable = record.phase === 'completed' && Boolean(record.localUri);
    if (candidateUsable && !existingUsable) {
      byTrack.set(record.track.id, record);
    } else if (!existingUsable && record.createdAt > existing.createdAt) {
      byTrack.set(record.track.id, record);
    }
  }
  return [...byTrack.values()];
}

export function jobIdForTrack(track: CanonicalTrack): string {
  // Canonical id only: an artist rename/re-tag must not fork a second job (and
  // a second published file) for the same song.
  return `dl-${shortHash(track.id)}`;
}

/** Builds a synthetic library track for an arbitrary import URL. */
export function trackForImportedUrl(url: string, title?: string): CanonicalTrack {
  const decode = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const raw =
    title?.trim() || decode(url.split('/').pop()?.split('?')[0] ?? '').trim() || 'Imported audio';
  const display = raw.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || 'Imported audio';
  return {
    id: `url:${shortHash(url)}`,
    title: display,
    artists: [{ id: 'imported', name: 'Imported', providerIds: {}, genres: [] }],
    durationMs: 0,
    providerIds: { url },
    explicit: false,
  };
}

/** Tries direct keyless/keyed sources in order (Archive -> Jamendo -> FMA). */
async function findDirectSourceUncached(
  track: CanonicalTrack,
  excludeUrls: ReadonlySet<string> = new Set(),
  tier: AudioQualityTier = useDownloadPreferences.getState().audioQuality
): Promise<LocalDownloadSource | null> {
  const failures: unknown[] = [];
  const permissions: DownloadPermission[] = [];
  const attempt = async (
    lookup: () => Promise<LocalDownloadSource | null>
  ): Promise<LocalDownloadSource | null> => {
    try {
      const source = await lookup();
      if (!source) return null;
      if (permissionAllowsDownload(source.permission)) return source;
      // A recording exists but its rights are not established. Keep probing
      // the next provider instead of accepting it.
      permissions.push(source.permission);
      return null;
    } catch (err) {
      if (err instanceof DownloadPermissionError) {
        permissions.push(err.permission);
        return null;
      }
      failures.push(err);
      return null;
    }
  };

  const archive = await attempt(() =>
    findArchiveSource(track, sourceQualityFor(tier), excludeUrls)
  );
  if (archive) return archive;
  const jamendo = await attempt(() =>
    findJamendoSource(track, config.jamendoClientId, excludeUrls)
  );
  if (jamendo) return jamendo;
  const fma = await attempt(() => findFmaSource(track, config.fmaApiKey, excludeUrls));
  if (fma) return fma;
  // Free, artist-uploaded catalog; only probed when the track came from there.
  const audiusSource = await attempt(() => findAudiusSource(track, excludeUrls));
  if (audiusSource) return audiusSource;

  // Rights are a permanent answer: retrying the same recording cannot change
  // the license. Report it before any provider-outage error.
  if (permissions.length > 0) {
    throw new DownloadPermissionError(strongestPermission(permissions));
  }
  // A provider outage is not a proven miss. Throwing keeps the 20-minute miss
  // cache clean and lets the outer retry loop try again instead of claiming
  // there is no licensed source.
  if (failures.length > 0) {
    const detail = failures
      .map((err) => (err instanceof Error ? err.message : String(err ?? '')))
      .filter(Boolean)
      .join('; ');
    const error = new Error(
      detail ? `Provider lookup failed: ${detail}` : 'Provider lookup failed'
    );
    Object.assign(error, { code: 'PROVIDER_UNAVAILABLE', cause: failures[failures.length - 1] });
    throw error;
  }
  return null;
}

// Misses of the direct tier are slow to discover (three provider probes with
// per-hop timeouts over a weak link) and every retry attempt would re-pay
// that latency before the engine tier even begins. Cache the verdict.
const DIRECT_MISS_TTL_MS = 20 * 60 * 1000;
/** trackId → when the direct-tier probes last came up empty. */
const directMissAt = new Map<string, number>();

/**
 * jobId → the direct source chosen for the current attempt and when it was
 * verified. A paused/retried direct transfer must resume the SAME URL:
 * re-running the provider search can return a different file, and appending
 * its bytes to the old `.part` would produce a corrupt/mixed song. Entries
 * expire so a long-idle job revalidates permission instead of trusting an
 * indefinitely cached rights answer.
 */
const DIRECT_SOURCE_TTL_MS = 15 * 60 * 1000;
const directJobSources = new Map<string, { source: LocalDownloadSource; at: number }>();

/**
 * jobId → direct URLs that already failed identity/availability checks in this
 * process. The next attempt must not re-request them; it falls through to the
 * next eligible candidate instead of replaying the same rejected file.
 */
const rejectedDirectUrls = new Map<string, Set<string>>();

/** Cache-aware miss wrapper: a track with no direct source must not re-probe
 * for 20 minutes — retries and re-taps go straight to the yt-dlp engine. */
const QUICK_LOOKUP_TIMEOUT_MS = 15_000;
const SOUND_OF_TIER: Record<string, 'best' | 'small' | undefined> = {
  '128': 'small',
  '320': 'best',
  lossless: 'best',
};

/**
 * The song on YouTube Music, found in about a second. Null means "ask the
 * tool": the lookup only answers when it is certain of the recording.
 */
async function findQuickSource(
  track: CanonicalTrack,
  sound?: 'best' | 'small'
): Promise<{ address: string } | null> {
  // An Audius song has its own file.
  if (track.providerIds.audiusPublicId) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), QUICK_LOOKUP_TIMEOUT_MS);
  try {
    const source = await resolveDirect(track, controller.signal, { videos: true, sound });
    // Native reads the upload after the mark, to avoid it if it proves wrong.
    return { address: source.videoId ? `${source.uri}#source=${source.videoId}` : source.uri };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** How long the free archives may hold up a song that the tool can find. */
const DIRECT_PATIENCE_MS = 2_500;

export async function findDirectSource(
  track: CanonicalTrack,
  excludeUrls?: ReadonlySet<string>,
  tier: AudioQualityTier = useDownloadPreferences.getState().audioQuality
): Promise<LocalDownloadSource | null> {
  // Artist, quality and variant are part of the key: a miss for one artist,
  // quality tier or version must not hide a different one's better source.
  const missKey = `${track.id}:${track.artists[0]?.name ?? ''}:${tier}:${variantIdentityKey(track.title)}`;
  const missAt = directMissAt.get(missKey);
  if (missAt && Date.now() - missAt < DIRECT_MISS_TTL_MS) return null;
  const source = await findDirectSourceUncached(track, excludeUrls, tier);
  if (source) directMissAt.delete(missKey);
  else directMissAt.set(missKey, Date.now());
  return source;
}

/** Clears the direct-tier caches (test isolation; module state by design). */
export function resetDirectSourceMissCache(): void {
  directMissAt.clear();
  directJobSources.clear();
  rejectedDirectUrls.clear();
}

/** Human-readable transfer rate: "512 B/s", "214 KiB/s", "3.2 MiB/s". */
export function formatSpeed(bytesPerSec: number | null | undefined): string | null {
  if (bytesPerSec == null || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return null;
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  const kib = bytesPerSec / 1024;
  if (kib < 1024) return `${kib >= 100 ? Math.round(kib) : kib.toFixed(1)} KiB/s`;
  const mib = kib / 1024;
  return `${mib >= 100 ? Math.round(mib) : mib.toFixed(1)} MiB/s`;
}

/** Normalizes a raw yt-dlp rate token ("214.55KiB/s") to "214.6 KiB/s" style. */
export function formatYtSpeed(token: string | null | undefined): string | null {
  if (!token) return null;
  const match = token.replace(/\s+/g, '').match(/^([0-9.]+)([KMGT]?i?B\/s)$/i);
  if (!match) return token;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return token;
  const upper = match[2].toUpperCase();
  const unit =
    upper === 'B/S'
      ? 'B/s'
      : upper === 'KIB/S' || upper === 'KB/S'
        ? 'KiB/s'
        : upper === 'MIB/S' || upper === 'MB/S'
          ? 'MiB/s'
          : upper === 'GIB/S' || upper === 'GB/S'
            ? 'GiB/s'
            : match[2];
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

// ---- connectivity-aware auto-resume --------------------------------------
// NetInfo is required lazily (same pattern as the MMKV storage fallback) so
// unit tests running in Node — where react-native can't load — treat the
// device as online instead of crashing on import.

interface NetInfoStateLike {
  isConnected: boolean | null;
  type?: string | null;
}

interface NetInfoLike {
  fetch(): Promise<NetInfoStateLike>;
  addEventListener(listener: (state: NetInfoStateLike) => void): () => void;
}

function loadNetInfo(): NetInfoLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('@react-native-community/netinfo') as {
      default?: NetInfoLike;
    } & NetInfoLike;
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

/** Jobs parked while the connection is down or violates the Wi-Fi policy. */
const waitingForConnection = new Set<string>();
let netListenerInstalled = false;
let deviceOnline = true;
let deviceOnWifi = true;

const WIFI_CONNECTION_TYPES = new Set(['wifi', 'ethernet', 'unknown']);

function applyConnectionState(state: NetInfoStateLike): void {
  deviceOnline = state.isConnected ?? true;
  // Unknown transport is treated as unmetered: only a known cellular/metered
  // type may block a Wi-Fi-only download.
  deviceOnWifi = !state.type || WIFI_CONNECTION_TYPES.has(state.type);
}

function wifiOnlyRequested(): boolean {
  return useProfileStore.getState().downloadOnWifiOnly;
}

/** Why a download may not start right now, or null when it may. */
function connectionParkReason(): string | null {
  if (!deviceOnline) return 'Waiting for connection…';
  if (!deviceOnWifi && wifiOnlyRequested()) return 'Waiting for Wi-Fi…';
  return null;
}

/** True while the job waits for internet or Wi-Fi and goes on by itself. */
export function waitsForConnection(record: DownloadRecord): boolean {
  return waitingForConnection.has(record.jobId) || record.pausedForPolicy === true;
}

/** What such a job waits for. */
export function awaitedConnection(): 'offline' | 'wifi' {
  return deviceOnline && !deviceOnWifi && wifiOnlyRequested() ? 'wifi' : 'offline';
}

/**
 * The album other players show. Android throws all songs without one into a
 * single album with a single cover, so a song without one is its own.
 */
export const albumNameOf = (track: CanonicalTrack): string => track.album?.title || track.title;

/** Null when a transfer may start now, otherwise why it has to wait. */
export async function refreshConnection(): Promise<string | null> {
  const netInfo = loadNetInfo();
  if (netInfo) {
    try {
      applyConnectionState(await netInfo.fetch());
    } catch {
      // Keep the last known state.
    }
  }
  return connectionParkReason();
}

/** Current connectivity; true whenever it cannot be determined. */
export async function isDeviceOnline(): Promise<boolean> {
  await refreshConnection();
  return deviceOnline;
}

/** Reacts to a network change; exported so the policy can be tested. */
export async function handleConnectionChange(state: NetInfoStateLike): Promise<void> {
  const wasReady = connectionParkReason() === null;
  applyConnectionState(state);
  const ready = connectionParkReason() === null;
  if (ready && !wasReady) {
    await Promise.allSettled([
      resumePausedForPolicy(),
      useDownloadsStore.getState().resumeWaiting(),
    ]);
  } else if (!ready && wasReady) {
    await pauseActiveForPolicy();
  }
}

function ensureNetListener(): void {
  if (netListenerInstalled) return;
  netListenerInstalled = true;
  const netInfo = loadNetInfo();
  if (!netInfo) return;
  try {
    void netInfo
      .fetch()
      .then(applyConnectionState)
      .catch(() => undefined);
    netInfo.addEventListener((state) => void handleConnectionChange(state));
  } catch {
    // Connectivity monitoring is best-effort; downloads still work.
  }
}

/** Rows paused only because the network policy changed; auto-resumed later. */
function policyPausedRecords(): DownloadRecord[] {
  const { downloads, pausedIds } = useDownloadsStore.getState();
  return downloads.filter(
    (record) =>
      record.pausedForPolicy === true &&
      pausedIds.has(record.jobId) &&
      isDownloadInProgress(record.phase)
  );
}

function markPausedForPolicy(jobId: string, value: boolean): void {
  useDownloadsStore.setState((state) => ({
    downloads: state.downloads.map((record) =>
      record.jobId === jobId ? { ...record, pausedForPolicy: value || undefined } : record
    ),
  }));
}

/** Stops running transfers when Wi-Fi-only is active and Wi-Fi went away. */
async function pauseActiveForPolicy(): Promise<void> {
  if (connectionParkReason() === null) return;
  const store = useDownloadsStore.getState();
  const targets = store.downloads.filter(
    (record) =>
      record.phase !== 'queued' &&
      isDownloadInProgress(record.phase) &&
      !store.pausedIds.has(record.jobId) &&
      !waitingForConnection.has(record.jobId)
  );
  for (const record of targets) {
    try {
      const pausing = store.pauseDownload(record.jobId);
      // pauseDownload records the pause synchronously. Mark it right away: the
      // process may die before the native side confirms.
      markPausedForPolicy(record.jobId, true);
      await pausing;
    } catch {
      markPausedForPolicy(record.jobId, false);
    }
  }
  if (policyPausedRecords().length > 0) ensureParkPoller();
}

/** Resumes only the transfers that this policy paused. */
async function resumePausedForPolicy(): Promise<void> {
  if (connectionParkReason() !== null) return;
  // resumeDownload settles when the transfer does, so waiting for each one
  // would hold back all the others. The queue already caps how many run.
  await Promise.allSettled(
    policyPausedRecords().map((record) => useDownloadsStore.getState().resumeDownload(record.jobId))
  );
}

/** Preflight free-space guard. Storage stats are best-effort: when the native
 *  probe is unavailable the transfer proceeds and ENOSPC is classified later. */
const MIN_FREE_SPACE_BYTES = 150 * 1024 * 1024;

async function ensureFreeSpace(): Promise<void> {
  const backup = nativeBridge.backup;
  if (!backup?.available()) return;
  try {
    const stats = await backup.getStorageStats();
    if (!stats || stats.freeBytes <= 0) return;
    if (stats.freeBytes >= MIN_FREE_SPACE_BYTES) return;
    const error = new Error(
      `Not enough free storage (${Math.round(stats.freeBytes / (1024 * 1024))} MB left). Free up space and retry.`
    ) as Error & { code?: string };
    error.code = 'STORAGE_FULL';
    throw error;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'STORAGE_FULL') throw error;
    // Stats are an optimisation, never a reason to block a download.
  }
}

function sleep(ms: number): Promise<void> {
  // Otherwise a retry would wait until someone opens the app again.
  const onPhone = nativeBridge.downloads.sleep?.(ms);
  if (onPhone) return onPhone;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wakes promptly when a pause/cancel invalidates the retry wait. */
async function sleepUnlessStopped(ms: number, stopped: () => boolean): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (stopped()) return;
    await sleep(Math.min(250, deadline - Date.now()));
  }
}

// App-foreground resume: a reconnect *event* can be missed when NetInfo was
// already offline at listener setup, so parked jobs also re-check whenever
// the app becomes active and on a slow timer while any job is parked.
// Everything here is lazily required so Node unit tests (no react-native)
// keep this module importable — same pattern as the NetInfo loader above.

let appStateInstalled = false;

interface AppStateLike {
  addEventListener(type: string, listener: (state: string) => void): { remove(): void };
}

function loadAppState(): AppStateLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native') as {
      AppState?: AppStateLike;
    };
    return mod.AppState ?? null;
  } catch {
    return null;
  }
}

function ensureAppStateResume(): void {
  if (appStateInstalled) return;
  appStateInstalled = true;
  const appState = loadAppState();
  if (!appState) return;
  try {
    appState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (waitingForConnection.size > 0) void useDownloadsStore.getState().resumeWaiting();
      if (policyPausedRecords().length > 0) {
        void refreshConnection().then(() => resumePausedForPolicy());
      }
    });
  } catch {
    // App-state monitoring is best-effort.
  }
}

let parkPoller: ReturnType<typeof setInterval> | null = null;

function ensureParkPoller(): void {
  if (parkPoller != null) return;
  const timer = setInterval(() => {
    // The poller outlives the parked set; disband when everything resumed.
    if (waitingForConnection.size === 0 && policyPausedRecords().length === 0) {
      const current = parkPoller;
      parkPoller = null;
      if (current != null) clearInterval(current);
      return;
    }
    void refreshConnection().then((reason) => {
      if (reason !== null) return;
      void useDownloadsStore.getState().resumeWaiting();
      void resumePausedForPolicy();
    });
  }, 60_000) as unknown as { unref?: () => void };
  // Vitest/Node timers keep the process alive; never let the poller block a test run.
  timer.unref?.();
  parkPoller = timer as unknown as ReturnType<typeof setInterval>;
}

ensureNetListener();
ensureAppStateResume();

// Lifting the Wi-Fi-only policy releases parked and policy-paused jobs
// immediately instead of waiting for the 60s poller.
useProfileStore.subscribe((state, previous) => {
  if (previous.downloadOnWifiOnly === state.downloadOnWifiOnly) return;
  if (state.downloadOnWifiOnly) {
    void pauseActiveForPolicy();
  } else {
    void resumePausedForPolicy();
    void useDownloadsStore.getState().resumeWaiting();
  }
});

useDownloadPreferences.subscribe((state, previous) => {
  if (previous.atOnce !== state.atOnce) pumpDownloadQueue();
});

export const useDownloadsStore = create<DownloadsState>()(
  persist(
    (set, get) => {
      const upsert = (jobId: string, patch: Partial<DownloadRecord>) => {
        const downloads = get().downloads.map((d) => (d.jobId === jobId ? { ...d, ...patch } : d));
        set({ downloads, downloadedIds: deriveDownloadedIds(downloads) });
      };

      /**
       * Idempotent completion: a row that is already completed with a real
       * file is never reopened or counted twice. Native recovery and the
       * normal success path both funnel through here.
       */
      const completeRecord = (jobId: string, patch: Partial<DownloadRecord>): void => {
        const current = get().downloads.find((d) => d.jobId === jobId);
        if (current?.phase === 'completed' && current.localUri) return;
        upsert(jobId, {
          phase: 'completed',
          progress: 100,
          completedAt: current?.completedAt ?? Date.now(),
          attempts: 0,
          retryAt: undefined,
          error: undefined,
          failureCategory: undefined,
          // A new file: nothing recorded about earlier copies applies to it.
          privateCopy: undefined,
          copiesDiffer: undefined,
          ...patch,
        });
        useDownloadProgressStore.getState().clearProgress(jobId);
        rejectedDirectUrls.delete(jobId);
        ackNativeJob(jobId);
        // Every way of finishing passes here, including recovery after a crash,
        // so lyrics and Canvas can no longer stay "waiting". They never hold the
        // audio queue slot: a slow lookup must not delay the next song.
        const finished = get().downloads.find((d) => d.jobId === jobId);
        if (finished?.localUri) {
          void processOptionalAssets(jobId, finished.track).catch(() => undefined);
        }
      };

      /** Parks a job when the connection or Wi-Fi policy forbids starting it. */
      const parkForConnection = async (jobId: string): Promise<boolean> => {
        const reason = await refreshConnection();
        if (!reason) return false;
        waitingForConnection.add(jobId);
        upsert(jobId, { phase: 'source', error: reason, retryAt: undefined });
        useDownloadProgressStore.getState().setSpeed(jobId, null);
        ensureParkPoller();
        return true;
      };

      /**
       * A finished publication may exist even though this attempt reported a
       * verification/metadata failure. The native recovery journal is the
       * authority on that: reconcile instead of downloading the same song
       * again. Returns true when the row was completed from the journal.
       */
      const reconcileNativeCompletion = async (
        jobId: string,
        track: CanonicalTrack
      ): Promise<boolean> => {
        const recovered = await (
          nativeBridge.downloader.recover?.(jobId) ?? Promise.resolve(null)
        ).catch(() => null);
        if (!recovered?.localUri) return false;
        completeRecord(jobId, {
          track,
          localUri: recovered.localUri,
          sizeBytes: recovered.sizeBytes,
          verificationStatus: recovered.verificationStatus ?? 'unverified',
          verificationReason: recovered.verificationReason,
          publishedName: recovered.publishedName,
          publishedUri: recovered.publishedUri,
        });
        return true;
      };

      // ---- optional offline assets -------------------------------------
      // Every transition is recorded on the same download row. None of these
      // helpers may change `phase`: a completed audio record stays completed
      // when lyrics or Canvas fail.

      const patchAsset = (
        jobId: string,
        field: 'lyricsAsset' | 'canvasAsset',
        info: OptionalAssetInfo
      ): void => {
        upsert(jobId, { [field]: { ...info, updatedAt: Date.now() } });
      };

      const runLyricsAsset = async (
        jobId: string,
        track: CanonicalTrack,
        forceRefresh = false
      ): Promise<void> => {
        patchAsset(jobId, 'lyricsAsset', { state: 'downloading' });
        const result = await ensureLyricsOffline(track, { forceRefresh });
        patchAsset(jobId, 'lyricsAsset', {
          state: result.state,
          reason: result.reason,
          provider: result.provider,
          synced: result.synced,
        });
      };

      const runCanvasAsset = async (jobId: string, track: CanonicalTrack): Promise<void> => {
        patchAsset(jobId, 'canvasAsset', { state: 'downloading' });
        const onlineEnabled = useLyricsPreferences.getState().onlineCanvas;
        const result = await ensureCanvasOffline(track, {
          onlineEnabled,
          musicVideo: keepMusicVideoClip,
        });
        patchAsset(jobId, 'canvasAsset', {
          state: result.state,
          reason: result.reason,
          provider: result.provider,
          uri: result.uri,
          sizeBytes: result.sizeBytes,
        });
        if (result.uri) {
          // A freshly saved Canvas must appear immediately, not after the
          // failure memo expires.
          forgetCanvasFailure(canvasStorageKey(track));
          upsert(jobId, { canvasUri: result.uri, canvasSizeBytes: result.sizeBytes });
        }
      };

      /**
       * Runs the optional assets requested when this download was created.
       * Failures are recorded per asset and swallowed: audio is already saved.
       */
      const processOptionalAssets = async (jobId: string, track: CanonicalTrack): Promise<void> => {
        const record = get().downloads.find((entry) => entry.jobId === jobId);
        if (!record) return;
        const requested =
          record.requestedAssets ?? requestedAssetsFor(useDownloadPreferences.getState());
        if (requested.lyrics) {
          await runLyricsAsset(jobId, track).catch(() => undefined);
        } else {
          patchAsset(jobId, 'lyricsAsset', { state: 'disabled', reason: 'Download lyrics is off' });
        }
        if (requested.canvas) {
          await runCanvasAsset(jobId, track).catch(() => undefined);
        } else {
          patchAsset(jobId, 'canvasAsset', { state: 'disabled', reason: 'Download Canvas is off' });
        }
      };

      // Per-job throttle: with 2+ concurrent transfers a single timestamp
      // made every event within 250 ms of *any other* job's update drop,
      // which looked like frozen progress bars on all but one download.
      const lastProgressAt = new Map<string, number>();
      if (nativeBridge.downloader.available()) {
        nativeBridge.downloader.addProgressListener((e) => {
          const now = Date.now();
          if (now - (lastProgressAt.get(e.jobId) ?? 0) < PROGRESS_THROTTLE_MS) return;
          lastProgressAt.set(e.jobId, now);
          const record = get().downloads.find((d) => d.jobId === e.jobId);
          if (record && record.phase === 'transfer') {
            const progressStore = useDownloadProgressStore.getState();
            if (e.bytesTotal > 0) {
              progressStore.setProgress(
                e.jobId,
                Math.min(99, Math.round((e.bytesDownloaded / e.bytesTotal) * 100))
              );
            } else {
              // Unknown length is not 99% complete. Keep the row indeterminate
              // and only show the measured transfer rate.
              progressStore.setIndeterminate(e.jobId, true);
            }
            progressStore.setSpeed(e.jobId, formatSpeed(e.speedBytesPerSec));
          }
        });
      }

      // Native emits these only after the transfer is complete. They are
      // monotonic: a duplicate, late, or malformed event cannot move a row
      // backwards (or revive a completed/failed row).
      if (nativeBridge.downloads.available()) {
        nativeBridge.downloads.addStageListener((event) => {
          if (!event || typeof event.jobId !== 'string' || !isNativeDownloadStage(event.stage)) {
            return;
          }
          const record = recordByJobId(event.jobId);
          if (!record || !isDownloadInProgress(record.phase)) return;
          const currentRank = IN_PROGRESS_RANK[record.phase];
          const nextRank = DOWNLOAD_STAGE_RANK[event.stage];
          if (currentRank == null || nextRank <= currentRank) return;
          // Reaching the first post-transfer stage proves the transfer
          // attempt succeeded, so a later restart gets a fresh retry budget.
          const patch: Partial<DownloadRecord> = { phase: event.stage, error: undefined };
          if (event.stage === 'processing') {
            patch.attempts = 0;
            patch.retryAt = undefined;
          }
          upsert(event.jobId, patch);
          // A stale byte rate from the transfer must not sit next to
          // "Processing audio…" / "Verifying audio…".
          useDownloadProgressStore.getState().setSpeed(event.jobId, null);
        });
      }

      return {
        downloads: [],
        downloadedIds: new Set<string>(),
        pausedIds: new Set<string>(),

        isDownloaded: (trackId) => get().downloadedIds.has(trackId),

        getDownload: (trackId) => get().downloads.find((d) => d.track.id === trackId),

        downloadTrack: async (track, opts) => {
          const existing = get().getDownload(track.id);
          // Reuse the persisted id for rows created before the id scheme was
          // simplified, so an upgrade never forks a duplicate job.
          const jobId = existing?.jobId ?? jobIdForTrack(track);
          // An explicit tap/resume replaces the persisted backoff timer.
          clearRetryTimer(jobId);
          // A completed row is terminal only while its file still exists. A
          // completed row with no localUri is a repair case, not a reason to
          // tell the user the song is already downloaded.
          if (existing?.phase === 'completed' && existing.localUri) return;
          // A failed row may still have a valid published artifact (e.g. the
          // verification step failed after publication). Reconcile before
          // starting another transfer.
          if (existing?.phase === 'failed' && (await reconcileNativeCompletion(jobId, track))) {
            return;
          }
          if (hasScheduledDownload(jobId)) return;
          // Retries and resumes continue from any surviving `.part` rather
          // than trashing bytes the first attempt already transferred.
          let resumeNext = Boolean(opts?.resumePart);
          // After content verification rejects the audio, do not retry the
          // same direct source on the next attempt; go straight to the engine,
          // which re-searches with a fresh candidate.
          let skipDirectAfterFingerprint = false;
          let directSourceRejected = false;
          let quickSourceRejected = false;

          // Keep the automatic-retry budget across a pause/restart, but a
          // manual retry of a hard-failed row starts a fresh budget. A
          // process death mid-transfer must not hand the job unlimited
          // retries just because the backoff deadline was already cleared.
          const carriedAttempts =
            existing && existing.phase !== 'failed' ? (existing.attempts ?? 0) : 0;

          // Bulk requests may fall back to the engine when nothing licensed
          // exists, but an explicit allowEngine:false is persisted and honored
          // by retries as well (Retry All passes the stored policy).
          const priority = opts?.priority ?? 'user';
          const requestType: DownloadRequestType =
            opts?.requestType ?? (priority === 'bulk' ? 'bulk' : 'individual');
          const allowEngine = opts?.allowEngine ?? true;
          // Settings are snapshotted per job: toggling lyric/Canvas saving (or
          // quality) while this download runs must not change this record, and
          // only affects future downloads.
          const preferenceSnapshot = useDownloadPreferences.getState();
          const qualityTier = preferenceSnapshot.audioQuality;
          const requestedAssets = requestedAssetsFor(preferenceSnapshot);
          const initialLyricsAsset: OptionalAssetInfo = requestedAssets.lyrics
            ? { state: 'waiting', updatedAt: Date.now() }
            : { state: 'disabled', reason: 'Download lyrics is off', updatedAt: Date.now() };
          const initialCanvasAsset: OptionalAssetInfo = requestedAssets.canvas
            ? { state: 'waiting', updatedAt: Date.now() }
            : { state: 'disabled', reason: 'Download Canvas is off', updatedAt: Date.now() };

          const downloads = [
            {
              jobId,
              track,
              phase: 'queued' as DownloadPhase,
              progress: 0,
              createdAt: Date.now(),
              attempts: carriedAttempts,
              retryAt: undefined,
              // Only an automatic resume continues the count; a tap starts over.
              networkWaits: priority === 'resume' ? existing?.networkWaits : undefined,
              allowEngine,
              requestType,
              attemptGeneration: (existing?.attemptGeneration ?? 0) + 1,
              audioQuality: { tier: qualityTier, targetKbps: targetKbpsFor(qualityTier) },
              requestedAssets,
              lyricsAsset: initialLyricsAsset,
              canvasAsset: initialCanvasAsset,
            },
            ...get().downloads.filter((d) => d.jobId !== jobId),
          ];
          set({ downloads, downloadedIds: deriveDownloadedIds(downloads) });
          const pausedIds = new Set(get().pausedIds);
          pausedIds.delete(jobId);
          set({ pausedIds });
          const progressStore = useDownloadProgressStore.getState();
          progressStore.setProgress(jobId, 0);
          progressStore.setIndeterminate(jobId, false);
          progressStore.setSpeed(jobId, null);
          waitingForConnection.delete(jobId);
          const token = (launchToken.get(jobId) ?? 0) + 1;
          launchToken.set(jobId, token);
          sessionAttemptedJobs.add(jobId);
          const stopped = () => launchToken.get(jobId) !== token || get().pausedIds.has(jobId);

          // Resolved lazily inside the attempt loop so a provider outage can be
          // retried instead of silently becoming "no preview" (and therefore
          // an unverified completed file). Catalogue rows already carry one;
          // legacy rows use provider ids or strict text search. A definitive
          // "no preview exists" is still non-fatal, but it is recorded as
          // unverified rather than claimed as verified.
          let previewUrl: string | null = null;
          let previewResolved = false;
          let forcePreviewRefresh = false;
          let previewLookupFailed = false;

          const ensurePreview = async (): Promise<void> => {
            if (previewResolved) return;
            // The preview only verifies the finished file. When its provider is
            // down the song is still downloaded and labelled as not verified;
            // a second lookup covers a single dropped request.
            for (let lookup = 0; lookup < 2; lookup += 1) {
              try {
                previewUrl = await resolvePreviewUrl(track, { force: forcePreviewRefresh });
                previewResolved = true;
                forcePreviewRefresh = false;
                previewLookupFailed = false;
                return;
              } catch {
                previewUrl = null;
                previewLookupFailed = true;
              }
            }
          };

          /** Says why a file was not verified when the preview was unreachable. */
          const verificationReasonOf = (
            status: DownloadVerificationStatus | undefined,
            reason: string | undefined
          ): string | undefined =>
            previewLookupFailed && status !== 'verified'
              ? 'The preview used to check this song could not be reached'
              : reason;

          /** Runs one full attempt: direct tier first, then yt-dlp. */
          const attempt = async (): Promise<void> => {
            // A pause/cancel during a slow provider search must not start a
            // fresh native transfer afterwards.
            if (stopped()) throw new Error('Download stopped');
            await ensureFreeSpace();
            // Arbitrary URL imports carry the link on the synthetic track. The
            // native engine decides whether it is a direct audio file or a
            // supported page, and still runs tagging/validation/publication.
            const urlImport = track.providerIds.url;
            if (urlImport) {
              // A user-supplied link is not proof of download rights. The
              // same explicit permission gate applies to imports.
              const importPermission = permissionFromTrackMetadata(track);
              if (!permissionAllowsDownload(importPermission)) {
                throw new DownloadPermissionError(importPermission);
              }
              if (!nativeBridge.yt.available()) {
                throw new Error('The on-device media engine is not linked (yt-dlp).');
              }
              upsert(jobId, {
                phase: 'source',
                progress: 10,
                provider: 'url',
                error: undefined,
              });
              const result = await nativeBridge.yt.download(
                jobId,
                urlImport,
                safeFileName(track),
                null,
                urlImport,
                track.title,
                resumeNext,
                'Imported',
                null,
                null,
                publicFileName(track),
                null,
                nativeQualityFor(qualityTier),
                useProfileStore.getState().downloadFolder,
                importPermission.state,
                importPermission.license ?? null
              );
              if (launchToken.get(jobId) !== token) return;
              if (!result) throw new Error('No downloadable media was found at that link');
              waitingForConnection.delete(jobId);
              completeRecord(jobId, {
                localUri: result.localUri,
                sizeBytes: result.sizeBytes ?? 0,
                provider: 'url',
                verificationStatus: result.verificationStatus ?? 'unverified',
                verificationReason: result.verificationReason,
                publishedName: result.publishedName ?? publicFileName(track),
                publishedUri: result.publishedUri,
                permission: importPermission,
              });
              return;
            }
            const cachedEntry = resumeNext ? directJobSources.get(jobId) : undefined;
            const cachedDirect =
              cachedEntry && Date.now() - cachedEntry.at < DIRECT_SOURCE_TTL_MS
                ? cachedEntry.source
                : undefined;
            if (cachedEntry && !cachedDirect) directJobSources.delete(jobId);
            // A direct source may exist but lack download rights. That must not
            // abort a track whose own license permits the engine; keep the
            // specific reason for the final error instead.
            const directPermissionRef: { error?: DownloadPermissionError } = {};
            // The on-device engine is not a license, but an unknown (undeclared)
            // permission must not block an individual download, only an explicit
            // denial (all rights reserved / license-restricted) of this track.
            const enginePermission = permissionFromTrackMetadata(track);
            const engineDenied =
              enginePermission.state === 'not_permitted' ||
              enginePermission.state === 'verified_restricted';
            const engineAllowed = allowEngine && !engineDenied && nativeBridge.yt.available();

            const runEngine = async (address: string | null): Promise<void> => {
              const query = `${track.artists[0]?.name ?? 'unknown'} - ${searchTitle(track.title)}`;
              const result = await nativeBridge.yt.download(
                jobId,
                query,
                safeFileName(track),
                track.durationMs > 0 ? track.durationMs : null,
                address,
                track.title,
                resumeNext,
                track.artists[0]?.name ?? null,
                albumNameOf(track),
                coverForSystem(track.artworkUrl, 1000) ?? null,
                publicFileName(track),
                previewUrl,
                nativeQualityFor(qualityTier),
                useProfileStore.getState().downloadFolder,
                enginePermission.state,
                enginePermission.license ?? null
              );
              if (launchToken.get(jobId) !== token) return;
              if (!result) {
                throw new Error('No downloadable source was found for this track');
              }
              waitingForConnection.delete(jobId);
              completeRecord(jobId, {
                localUri: result.localUri,
                sizeBytes: result.sizeBytes ?? 0,
                provider: result.provider ?? recordByJobId(jobId)?.provider ?? 'youtube',
                verificationStatus: result.verificationStatus ?? 'unverified',
                verificationReason: verificationReasonOf(
                  result.verificationStatus,
                  result.verificationReason
                ),
                publishedName: result.publishedName ?? publicFileName(track),
                publishedUri: result.publishedUri,
                permission: enginePermission,
              });
            };

            // Most songs are found and fetched within seconds this way.
            const [, quick] = await Promise.all([
              ensurePreview(),
              engineAllowed && !quickSourceRejected && !cachedDirect
                ? findQuickSource(track, SOUND_OF_TIER[nativeQualityFor(qualityTier)])
                : null,
            ]);
            if (stopped()) throw new Error('Download stopped');
            if (quick) {
              upsert(jobId, {
                phase: 'source',
                progress: 10,
                provider: 'youtube',
                error: undefined,
              });
              try {
                await runEngine(quick.address);
              } catch (err) {
                if (isRejectedSourceError(err)) {
                  quickSourceRejected = true;
                  forgetMatch(track.id);
                }
                throw err;
              }
              return;
            }

            const lookup: Promise<LocalDownloadSource | null> =
              skipDirectAfterFingerprint || directSourceRejected
                ? Promise.resolve(null)
                : cachedDirect
                  ? Promise.resolve(cachedDirect)
                  : findDirectSource(track, rejectedDirectUrls.get(jobId), qualityTier).catch(
                      (err) => {
                        if (err instanceof DownloadPermissionError) {
                          directPermissionRef.error = err;
                          return null;
                        }
                        // The tool does not need the archives.
                        if (engineAllowed) return null;
                        throw err;
                      }
                    );
            const inTime = engineAllowed
              ? await Promise.race([
                  lookup.then((source) => ({ source })),
                  sleep(DIRECT_PATIENCE_MS).then(() => null),
                ])
              : { source: await lookup };
            const direct = inTime?.source ?? null;
            if (stopped()) throw new Error('Download stopped');
            if (direct && !cachedDirect) {
              directJobSources.set(jobId, { source: direct, at: Date.now() });
            }
            if (direct) {
              const resumeDirect = Boolean(cachedDirect && cachedDirect.url === direct.url);
              const extension = extensionForDownloadSource(direct);
              const privateName = safeFileName(track, extension);
              const publicName = publicFileName(track, extension);
              upsert(jobId, {
                phase: 'transfer',
                progress: 5,
                provider: direct.provider,
                error: undefined,
              });
              useDownloadProgressStore.getState().setIndeterminate(jobId, true);
              let result: Awaited<ReturnType<typeof nativeBridge.downloader.download>> | null =
                null;
              try {
                result = await nativeBridge.downloader.download(
                  jobId,
                  direct.url,
                  undefined,
                  privateName,
                  {
                    title: track.title,
                    artist: track.artists[0]?.name ?? 'Unknown Artist',
                    album: albumNameOf(track),
                    artworkUrl: coverForSystem(track.artworkUrl, 1000),
                    publicFileName: publicName,
                    expectedDurationMs: direct.expectedDurationMs,
                    previewUrl: previewUrl ?? undefined,
                    downloadFolder: useProfileStore.getState().downloadFolder,
                    downloadPermission: direct.permission.state,
                    downloadLicense: direct.permission.license,
                  },
                  resumeDirect
                );
              } catch (directErr) {
                if (launchToken.get(jobId) !== token) return;
                if (get().pausedIds.has(jobId)) return;
                // The RN bridge rejects with the status in `code` and an EMPTY
                // message, so the message alone is not enough to classify.
                const code = errorCode(directErr);
                const message = (
                  directErr instanceof Error ? directErr.message : String(directErr ?? '')
                ).trim();
                const status = httpStatusFromError(directErr);
                // A 5xx/429 is a temporary host failure. Keep the chosen
                // source and let the outer retry loop resume it. Treating it
                // as a rejected source is how one CDN hiccup became a false
                // bulk failure.
                if (status != null && isTransientHttpStatus(status)) throw directErr;
                // Preview/decode infrastructure failures are not evidence
                // that this URL contains the wrong song. Retry distinctly
                // instead of silently switching tiers or claiming mismatch.
                if (isVerificationInfraError(directErr)) throw directErr;

                const audioMismatch = isAudioMismatchError(directErr);
                const unverified =
                  code === 'DOWNLOAD_UNVERIFIED' || /^DOWNLOAD_UNVERIFIED/.test(message);
                const metadataUnavailable =
                  classifyDownloadFailure(directErr) === 'METADATA_UNAVAILABLE';
                const definitiveHttp =
                  status != null && !isTransientHttpStatus(status) && status >= 400;
                // Missing duration metadata is not evidence that this URL is
                // the wrong file: falling through to the engine would
                // download the song a second time for no reason.
                const rejectedSource =
                  !metadataUnavailable && (definitiveHttp || unverified || audioMismatch);
                if (!rejectedSource) throw directErr; // network errors: retry/park loop keeps the resume
                // A definitive `HTTP_<code>` means the file host rejected THIS
                // url (401/403 auth, 404 taken-down, etc.). `DOWNLOAD_UNVERIFIED`
                // means native probed the finished file and its length did not
                // match. `AUDIO_MISMATCH` means the bytes were a different
                // recording. In these cases another licensed candidate or the
                // engine tier may still succeed.
                directSourceRejected = true;
                if (audioMismatch) skipDirectAfterFingerprint = true;
                directJobSources.delete(jobId);
                const rejected = rejectedDirectUrls.get(jobId) ?? new Set<string>();
                rejected.add(direct.url);
                rejectedDirectUrls.set(jobId, rejected);
                console.warn('Sinc direct source rejected, falling back:', jobId, code || message);
              }
              if (result) {
                if (launchToken.get(jobId) !== token) return;
                // The direct tier cannot pre-validate what the provider serves,
                // so the probed length is the acceptance gate: a preview or
                // compilation segment must fall through to the yt-dlp path
                // instead of being saved as the song.
                const durationValidation = validateDownloadDuration(
                  result.durationMs ?? 0,
                  direct.expectedDurationMs
                );
                if (durationValidation.status === 'validation_failed') {
                  console.warn(
                    'Sinc direct source duration validation failed:',
                    jobId,
                    JSON.stringify(durationValidation)
                  );
                  await nativeBridge.downloader.remove(
                    jobId,
                    privateName,
                    result.publishedName ?? publicName,
                    result.publishedUri
                  );
                  // This publication was explicitly rejected by the JS
                  // backstop; it must not be recovered as a completion later.
                  ackNativeJob(jobId);
                  directSourceRejected = true;
                  directJobSources.delete(jobId);
                  const rejected = rejectedDirectUrls.get(jobId) ?? new Set<string>();
                  rejected.add(direct.url);
                  rejectedDirectUrls.set(jobId, rejected);
                  // fall through to the yt-dlp tier below
                } else {
                  directJobSources.delete(jobId);
                  waitingForConnection.delete(jobId);
                  useDownloadProgressStore.getState().clearProgress(jobId);
                  completeRecord(jobId, {
                    localUri: result.localUri,
                    sizeBytes: result.sizeBytes,
                    provider: direct.provider,
                    verificationStatus: result.verificationStatus ?? 'unverified',
                    verificationReason: verificationReasonOf(
                      result.verificationStatus,
                      result.verificationReason ??
                        (durationValidation.status === 'validation_unverified'
                          ? durationValidation.message
                          : undefined)
                    ),
                    publishedName: result.publishedName ?? publicName,
                    publishedUri: result.publishedUri,
                    permission: direct.permission,
                  });
                  return;
                }
              }
            }
            // yt-dlp path: always resolve through the strict artist+title
            // search. Provider IDs are not trusted as download sources: a
            // catalog id can point at a cover, a re-upload or a stale video,
            // and the native URL path cannot compare it to the chosen track.
            // Searching lets the engine apply the title/artist/duration gates.
            if (stopped()) throw new Error('Download stopped');
            if (!allowEngine) {
              throw new Error(
                directSourceRejected
                  ? 'Licensed sources were found, but none produced a valid copy. Bulk downloads do not use the on-device engine; open this song to download it individually.'
                  : 'No authorized direct source is available. Bulk downloads do not use the on-device engine; open this song to download it individually.'
              );
            }
            // A denied copy elsewhere says nothing about the engine's; only the
            // track's own license does.
            if (engineDenied) {
              throw directPermissionRef.error ?? new DownloadPermissionError(enginePermission);
            }
            if (!nativeBridge.yt.available()) {
              throw new Error('The on-device media engine is not linked (yt-dlp).');
            }
            // Explicit disclosure for the individual fallback. The row shows
            // this until the native transfer-reported stage replaces it. The
            // provider is rewritten too: any earlier direct probe failed, so
            // the completed row must not claim the audio came from that source.
            upsert(jobId, {
              phase: 'source',
              progress: 10,
              provider: 'youtube',
              error:
                'No licensed source found — using the on-device engine for this individual download…',
            });
            try {
              await runEngine(null);
            } catch (err) {
              // The archives had not answered in time; now they are the last hope.
              const late =
                inTime || isTransientDownloadError(err) || isRejectedSourceError(err)
                  ? null
                  : await lookup.catch(() => null);
              if (!late || stopped()) throw err;
              directJobSources.set(jobId, { source: late, at: Date.now() });
              resumeNext = true;
              await attempt();
            }
          };

          const run = async (): Promise<void> => {
            // The scheduler may start this run after other queued jobs.
            // Cancellation/pause can also win the race while it waits.
            const cleanup = pendingCleanup.get(jobId);
            if (cleanup) await cleanup;
            if (stopped()) return;
            if (await parkForConnection(jobId)) return;
            upsert(jobId, { phase: 'source', progress: 0, error: undefined });
            let sourceSwitches = 0;
            for (let attemptIndex = carriedAttempts; ; attemptIndex += 1) {
              try {
                await attempt();
                trackAnalytics('download:complete', track.id, {
                  provider: get().getDownload(track.id)?.provider ?? 'unknown',
                });
                return;
              } catch (err) {
                // A pause/cancel kills the engine process; the newer launch
                // owns this job now, so the stale rejection must not mark it
                // failed (or burn retries on it).
                if (launchToken.get(jobId) !== token) return;
                if (get().pausedIds.has(jobId)) return;
                // A native notification pause/cancel can reject before its
                // action event reaches this store. Leave the row resumable
                // instead of surfacing a user-initiated stop as a failure.
                if (isCancelledDownloadError(err)) return;
                // The attempt failed, but publication may already have
                // succeeded (process death between journal write and JS
                // persistence, or a post-publication verification error).
                // Reuse that artifact instead of downloading the song again.
                if (await reconcileNativeCompletion(jobId, track)) return;
                const failureCategory = classifyDownloadFailure(err);
                // A publication failure often leaves a valid file behind: try
                // the native republish once before declaring the job failed.
                if (failureCategory === 'PUBLICATION_FAILED') {
                  const republished = await (
                    nativeBridge.downloader.republish?.(jobId) ?? Promise.resolve(null)
                  ).catch(() => null);
                  if (republished?.localUri) {
                    completeRecord(jobId, {
                      track,
                      localUri: republished.localUri,
                      sizeBytes: republished.sizeBytes,
                      verificationStatus: republished.verificationStatus ?? 'unverified',
                      verificationReason: republished.verificationReason,
                      publishedName: republished.publishedName,
                      publishedUri: republished.publishedUri,
                    });
                    return;
                  }
                }
                // The source downloaded successfully but its bytes are not
                // the selected recording. The direct tier already fell through
                // to the engine, which remembers refused uploads and moves on
                // to its next match. Preview/decode failures take the retry
                // path below instead: they say nothing about whether this
                // recording is the right one.
                if (sourceSwitches < MAX_SOURCE_SWITCHES && isRejectedSourceError(err)) {
                  sourceSwitches += 1;
                  // Another upload is not a failed transfer: keep that budget.
                  attemptIndex -= 1;
                  skipDirectAfterFingerprint = true;
                  directSourceRejected = true;
                  resumeNext = false;
                  upsert(jobId, {
                    phase: 'source',
                    error: 'Trying a different source…',
                    retryAt: undefined,
                  });
                  continue;
                }
                // A broken preview/decode is retryable infrastructure, not a
                // content mismatch. Do not mark the song as wrong or silently
                // accept it as verified. Refresh a stale/invalid preview URL
                // before the next attempt.
                if (isVerificationInfraError(err)) {
                  const code = errorCode(err);
                  if (
                    code === 'PREVIEW_FETCH_FAILED' ||
                    code === 'PREVIEW_DECODE_FAILED' ||
                    code === 'DOWNLOAD_FINGERPRINT_UNAVAILABLE'
                  ) {
                    previewResolved = false;
                    forcePreviewRefresh = true;
                    previewUrl = null;
                  }
                }
                // Verification infrastructure gets ONE bounded retry. It is
                // not a reason to redownload the song repeatedly: the file is
                // already on disk and the retry reuses it.
                if (attemptIndex < 1 && failureCategory === 'VERIFICATION_FAILED') {
                  const delayMs = VERIFICATION_RETRY_DELAY_MS;
                  const nextAttempt = attemptIndex + 1;
                  upsert(jobId, {
                    phase: 'source',
                    error: 'Could not verify the audio; retrying…',
                    attempts: nextAttempt,
                    retryAt: Date.now() + delayMs,
                    failureCategory: undefined,
                  });
                  await waitOutsideQueue(delayMs, stopped);
                  if (launchToken.get(jobId) !== token) return;
                  if (get().pausedIds.has(jobId)) return;
                  upsert(jobId, { retryAt: undefined });
                  resumeNext = true;
                  continue;
                }
                // Connection loss or a degraded link is not a failure: park
                // the job in `source` so it never shows "failed" and
                // auto-resumes when the link is back (reconnect event, the
                // park poller, next launch via resumeInFlight).
                const parkReason = await refreshConnection();
                const unreachable = isUnreachableNetworkError(err);
                const networkWaits = recordByJobId(jobId)?.networkWaits ?? 0;
                // Really offline: wait as long as it takes. Online but the
                // lookup cannot get through: only a few times, or one song
                // would search again every minute forever.
                if (parkReason || (unreachable && networkWaits < MAX_NETWORK_WAITS)) {
                  waitingForConnection.add(jobId);
                  upsert(jobId, {
                    phase: 'source',
                    error: parkReason ?? 'Waiting for connection…',
                    retryAt: undefined,
                    networkWaits: parkReason ? undefined : networkWaits + 1,
                  });
                  useDownloadProgressStore.getState().setSpeed(jobId, null);
                  ensureParkPoller();
                  return;
                }
                // Transient transfer errors get automatic retries with
                // backoff; each retry resumes from the surviving `.part`.
                // The attempt count and retry deadline are persisted, so a
                // process death during the wait does not reset or skip it.
                if (
                  !unreachable &&
                  attemptIndex < RETRY_DELAYS_MS.length &&
                  (failureCategory === 'DOWNLOAD_FAILED' ||
                    failureCategory === 'NETWORK_INTERRUPTED' ||
                    failureCategory === 'SOURCE_REFUSED' ||
                    failureCategory === 'HTTP_RATE_LIMITED') &&
                  isTransientDownloadError(err)
                ) {
                  const refused = failureCategory === 'SOURCE_REFUSED';
                  const delays = refused ? REFUSED_DELAYS_MS : RETRY_DELAYS_MS;
                  const delayMs = backoffDelayMs(attemptIndex, delays, err);
                  const nextAttempt = attemptIndex + 1;
                  upsert(jobId, {
                    phase: 'source',
                    error: refused
                      ? `YouTube is busy. Trying again in ${Math.round(delayMs / 1000)}s…`
                      : `Retrying in ${Math.round(delayMs / 1000)}s…`,
                    attempts: nextAttempt,
                    retryAt: Date.now() + delayMs,
                    failureCategory: undefined,
                  });
                  // The last automatic retry starts clean: the surviving
                  // partial may belong to a dead source/URL.
                  const freshSource = refused || attemptIndex === RETRY_DELAYS_MS.length - 1;
                  if (freshSource) directJobSources.delete(jobId);
                  if (refused) calmUntil = Date.now() + CALM_MS;
                  await waitOutsideQueue(delayMs, stopped);
                  if (launchToken.get(jobId) !== token) return;
                  if (get().pausedIds.has(jobId)) return;
                  upsert(jobId, { retryAt: undefined });
                  resumeNext = !freshSource;
                  continue;
                }
                waitingForConnection.delete(jobId);
                directJobSources.delete(jobId);
                rejectedDirectUrls.delete(jobId);
                useDownloadProgressStore.getState().clearProgress(jobId);
                const message = downloadFailureMessage(err, failureCategory);
                upsert(jobId, {
                  phase: 'failed',
                  progress: 0,
                  error: message,
                  attempts: 0,
                  retryAt: undefined,
                  failureCategory,
                });
                trackAnalytics('download:failed', track.id, {
                  provider: get().getDownload(track.id)?.provider ?? 'unknown',
                  error: message.slice(0, 120),
                });
                console.warn('Sinc download failed', jobId, err);
                return;
              }
            }
          };
          return scheduleDownload(jobId, opts?.priority ?? 'user', run);
        },

        pauseDownload: async (jobId) => {
          const record = recordByJobId(jobId);
          if (!record) return;
          if (record.phase === 'completed' || record.phase === 'failed') return;
          // Parked jobs ("Waiting for connection…") have NO active worker;
          // queued jobs have not started either. Both must still be pausable,
          // and the queue entry must be dropped so the scheduler cannot start
          // them behind the user's back.
          const wasPaused = get().pausedIds.has(jobId);
          const wasQueued = cancelQueuedDownload(jobId);
          clearRetryTimer(jobId);
          launchToken.set(jobId, (launchToken.get(jobId) ?? 0) + 1);
          waitingForConnection.delete(jobId);
          if (!wasPaused) {
            const pausedIds = new Set(get().pausedIds);
            pausedIds.add(jobId);
            set({ pausedIds });
            if (record.pausedForPolicy) upsert(jobId, { pausedForPolicy: undefined });
          }
          if (wasQueued) return;
          try {
            await nativeBridge.downloads.pause(jobId);
          } catch {
            // Native job already gone; the paused record is what matters.
          }
        },

        resumeDownload: async (jobId) => {
          const record = recordByJobId(jobId);
          if (!record) return;
          if (!get().pausedIds.has(jobId)) return;
          if (record.phase === 'completed' || record.phase === 'failed') return;
          const pausedIds = new Set(get().pausedIds);
          pausedIds.delete(jobId);
          set({ pausedIds });
          launchToken.set(jobId, (launchToken.get(jobId) ?? 0) + 1);
          // A native pause rejects asynchronously. Let the old run release
          // its scheduler slot before queuing the resume, otherwise the same
          // job id would be treated as a duplicate and never restart.
          const interrupted = runningDownloads.get(jobId);
          if (interrupted) await interrupted;
          if (get().pausedIds.has(jobId)) return;
          await get().downloadTrack(record.track, {
            // After a restart the source of the partial file is unknown, and
            // continuing it from another upload would mix two recordings.
            resumePart: sessionAttemptedJobs.has(jobId),
            priority: 'resume',
            allowEngine: recordAllowsEngine(record),
            requestType: recordRequestType(record),
          });
        },

        cancelDownload: async (jobId) => {
          const record = recordByJobId(jobId);
          const wasQueued = cancelQueuedDownload(jobId);
          const wasRunning = hasRunningDownload(jobId) || waitingForConnection.has(jobId);
          clearRetryTimer(jobId);
          directJobSources.delete(jobId);
          rejectedDirectUrls.delete(jobId);
          launchToken.set(jobId, (launchToken.get(jobId) ?? 0) + 1);
          const pausedIds = new Set(get().pausedIds);
          pausedIds.delete(jobId);
          // Cancel means gone: drop the row instead of leaving a red
          // "failed" residue for a user-initiated action.
          const downloads = get().downloads.filter((d) => d.jobId !== jobId);
          set({ downloads, downloadedIds: deriveDownloadedIds(downloads), pausedIds });
          waitingForConnection.delete(jobId);
          useDownloadProgressStore.getState().clearProgress(jobId);
          // Register the cleanup before awaiting the native cancel. A quick
          // re-download then waits for this chain instead of racing it.
          const cleanup = queueCleanupTask(jobId, async () => {
            if (!wasQueued && wasRunning) {
              try {
                await nativeBridge.downloads.cancel(jobId);
              } catch {
                // Native already gone; state is what matters here.
              }
            }
            if (record) await removeNativeArtifacts(record);
          });
          await cleanup;
        },

        retryDownload: async (jobId, opts) => {
          const record = recordByJobId(jobId);
          if (!record) return;
          if (record.phase !== 'failed') return;
          // A publication failure kept its audio: retry the MediaStore copy
          // instead of transferring the song again.
          if (record.failureCategory === 'PUBLICATION_FAILED') {
            const recovered = await (
              nativeBridge.downloader.republish?.(jobId) ?? Promise.resolve(null)
            ).catch(() => null);
            if (recovered?.localUri) {
              completeRecord(jobId, {
                track: record.track,
                localUri: recovered.localUri,
                sizeBytes: recovered.sizeBytes,
                verificationStatus: recovered.verificationStatus ?? 'unverified',
                verificationReason: recovered.verificationReason,
                publishedName: recovered.publishedName,
                publishedUri: recovered.publishedUri,
              });
              return;
            }
          }
          // Transient errors already auto-retry; this is the manual path for
          // definitive failures (extraction blocked, no validated source…).
          // A single-row Retry is an explicit individual action, so it may use
          // the engine fallback. Retry All passes the stored policy instead so
          // a bulk import cannot mass-trigger the engine.
          // Preserve the original request policy by default. A caller that
          // genuinely wants to convert a failed bulk row into an individual
          // download must explicitly pass requestType:'individual' and
          // allowEngine:true.
          const requestType = opts?.requestType ?? recordRequestType(record);
          await get().downloadTrack(record.track, {
            resumePart: sessionAttemptedJobs.has(record.jobId),
            priority: 'user',
            allowEngine: opts?.allowEngine ?? recordAllowsEngine(record),
            requestType,
          });
        },

        retryLyricsAsset: async (jobId) => {
          const record = recordByJobId(jobId);
          if (!record || record.phase !== 'completed') return;
          await runLyricsAsset(jobId, record.track, true).catch(() => undefined);
        },

        retryCanvasAsset: async (jobId) => {
          const record = recordByJobId(jobId);
          if (!record || record.phase !== 'completed') return;
          await runCanvasAsset(jobId, record.track).catch(() => undefined);
        },

        removeLyricsAsset: async (jobId) => {
          const record = recordByJobId(jobId);
          if (!record) return;
          const cached = useLyricsStore.getState().getCached?.(record.track.id) ?? null;
          unpinLyrics(record.track.id);
          // A user-imported lyrics document belongs to the user and is kept.
          // Provider lyrics are removed from the shared cache so "remove
          // lyrics" really frees the offline copy.
          if (cached && cached.provider !== 'imported') {
            useLyricsStore.getState().clearLyrics(record.track.id);
          }
          patchAsset(jobId, 'lyricsAsset', {
            state: 'off',
            reason:
              cached?.provider === 'imported'
                ? 'Removed from offline package (imported lyrics kept)'
                : 'Removed from this device',
          });
        },

        removeCanvasAsset: async (jobId) => {
          const record = recordByJobId(jobId);
          if (!record) return;
          await deleteLocalCanvas(record.track).catch(() => undefined);
          upsert(jobId, {
            canvasAsset: {
              state: 'off',
              reason: 'Removed from this device',
              updatedAt: Date.now(),
            },
            canvasUri: undefined,
            canvasSizeBytes: undefined,
          });
        },

        setPhaseTransfer: (jobId) => {
          const record = recordByJobId(jobId);
          // The engine can re-resolve a stale stream and start a second
          // transfer for the same job after a processing/tagging/validating
          // stage. That transfer action is authoritative and must reset the
          // stages instead of leaving the row stuck on "Writing tags…".
          if (
            !record ||
            (record.phase !== 'source' &&
              record.phase !== 'processing' &&
              record.phase !== 'tagging' &&
              record.phase !== 'validating')
          ) {
            return;
          }
          upsert(jobId, {
            phase: 'transfer',
            provider: record.provider ?? 'youtube',
            error: undefined,
          });
          // No progress sample yet: show "Downloading…" rather than a stale
          // 0%/source percentage until the first measured byte arrives.
          useDownloadProgressStore.getState().setIndeterminate(jobId, true);
        },

        importFromUrl: async (url, title) => {
          const trimmed = url.trim();
          if (!/^https?:\/\//i.test(trimmed)) {
            throw new Error('Enter a valid http(s) link');
          }
          await get().downloadTrack(trackForImportedUrl(trimmed, title), {
            priority: 'user',
            allowEngine: true,
            requestType: 'individual',
          });
        },

        resumeInFlight: async () => {
          const inFlight = get()
            .downloads.filter((d) => isDownloadInProgress(d.phase))
            .sort((a, b) => b.createdAt - a.createdAt);
          // A new process has no in-memory source/target map. Appending new
          // source bytes to a partial from the previous process can silently
          // corrupt the file, so restart with a fresh transfer. Same-session
          // pause/retry still resumes the original `.part`.
          const pendingResumes: Array<Promise<void>> = [];
          for (const record of inFlight) {
            if (get().pausedIds.has(record.jobId)) continue;
            if (record.retryAt && record.retryAt > Date.now()) {
              // A restart during backoff must not skip the wait.
              scheduleRetryResume(record);
              continue;
            }
            // Native may have finished publishing just before the process
            // died, leaving JS with an in-flight row. Reconcile that artifact
            // first: restarting would download and publish a duplicate.
            const recovered = await (
              nativeBridge.downloader.recover?.(record.jobId) ?? Promise.resolve(null)
            ).catch(() => null);
            if (recovered?.localUri) {
              completeRecord(record.jobId, {
                track: record.track,
                localUri: recovered.localUri,
                sizeBytes: recovered.sizeBytes,
                verificationStatus: recovered.verificationStatus ?? 'unverified',
                verificationReason: recovered.verificationReason,
                publishedName: recovered.publishedName ?? record.publishedName,
                publishedUri: recovered.publishedUri ?? record.publishedUri,
              });
              continue;
            }
            pendingResumes.push(
              get().downloadTrack(record.track, {
                resumePart: false,
                priority: 'resume',
                allowEngine: recordAllowsEngine(record),
                requestType: recordRequestType(record),
              })
            );
          }
          // Downloads the app paused for lack of Wi-Fi before the restart. This
          // also runs while the store itself is still being created, so let that
          // finish before reading it from outside.
          await Promise.resolve();
          if (policyPausedRecords().length > 0) {
            ensureParkPoller();
            if ((await refreshConnection()) === null) pendingResumes.push(resumePausedForPolicy());
          }
          await Promise.allSettled(pendingResumes);
        },

        resumeWaiting: async () => {
          if (waitingForConnection.size === 0) return;
          // Parked jobs stay parked while offline or on a disallowed network.
          if ((await refreshConnection()) !== null) return;
          const ids = [...waitingForConnection];
          waitingForConnection.clear();
          const records: DownloadRecord[] = [];
          for (const jobId of ids) {
            const record = recordByJobId(jobId);
            if (!record) continue;
            if (record.phase === 'completed' || get().pausedIds.has(jobId)) continue;
            records.push(record);
          }
          records.sort((a, b) => b.createdAt - a.createdAt);
          const pendingResumes: Array<Promise<void>> = [];
          for (const record of records) {
            if (record.retryAt && record.retryAt > Date.now()) {
              scheduleRetryResume(record);
              continue;
            }
            pendingResumes.push(
              get().downloadTrack(record.track, {
                resumePart: true,
                priority: 'resume',
                allowEngine: recordAllowsEngine(record),
                requestType: recordRequestType(record),
              })
            );
          }
          await Promise.allSettled(pendingResumes);
        },

        removeDownload: async (jobId) => {
          const record = get().downloads.find((d) => d.jobId === jobId);
          if (!record) return;
          clearRetryTimer(jobId);
          directJobSources.delete(jobId);
          rejectedDirectUrls.delete(jobId);
          // The offline package owns these assets; removing the package must
          // not leave a pinned lyrics entry or a Canvas file behind. Assets of
          // a cancelled/failed audio job were never saved, so they are left
          // alone.
          if (record.lyricsAsset?.state === 'downloaded') {
            const cached = useLyricsStore.getState().getCached?.(record.track.id) ?? null;
            unpinLyrics(record.track.id);
            if (cached && cached.provider !== 'imported') {
              useLyricsStore.getState().clearLyrics?.(record.track.id);
            }
          }
          if (record.canvasUri || record.canvasAsset?.state === 'downloaded') {
            await deleteLocalCanvas(record.track).catch(() => undefined);
          }
          // Stop any in-flight transfer or park loop FIRST. The old code only
          // cleaned up completed files — an in-flight job kept transferring,
          // and on finish published the "deleted" song into Music/Sinc. After
          // a token bump any running worker's checkpoints become stale and it
          // exits without upserting a finished record for the removed row.
          const wasQueued = cancelQueuedDownload(jobId);
          const wasInFlight =
            !wasQueued && (hasRunningDownload(jobId) || waitingForConnection.has(jobId));
          launchToken.set(jobId, (launchToken.get(jobId) ?? 0) + 1);
          waitingForConnection.delete(jobId);
          if (wasInFlight) {
            try {
              await nativeBridge.downloads.cancel(jobId);
            } catch {
              // Native job already gone; state is what matters here.
            }
          }
          // yt-dlp downloads live in the yt module's `sinc_yt` dir, which the
          // generic downloader module never touches — route cleanup to the
          // module that owns the file (feature-detected for old builds).
          await queueNativeCleanup(record);
          const downloads = get().downloads.filter((d) => d.jobId !== jobId);
          set({ downloads, downloadedIds: deriveDownloadedIds(downloads) });
          useDownloadProgressStore.getState().clearProgress(jobId);
        },
      };
    },
    {
      name: STORAGE_KEYS.DOWNLOADS,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      version: 2,
      partialize: (state) => ({
        downloads: state.downloads,
        // Persisted: a manual pause must survive an app restart — otherwise
        // resumeInFlight() restarted jobs the user explicitly paused.
        pausedIds: Array.from(state.pausedIds),
      }),
      // Sets don't survive JSON persistence; rebuild from the array. Every
      // persisted row is validated and migrated before it can affect the
      // queue. Legacy rows with no request type are treated as bulk unless
      // allowEngine was explicitly true.
      merge: (persisted, current) => {
        const saved = persisted as Partial<{ downloads: unknown; pausedIds: unknown }>;
        const downloads = normalizePersistedDownloads(saved?.downloads);
        const activeIds = new Set(downloads.map((record) => record.jobId));
        const paused = Array.isArray(saved?.pausedIds)
          ? saved.pausedIds.filter(
              (id): id is string => typeof id === 'string' && activeIds.has(id)
            )
          : [];
        return {
          ...current,
          downloads,
          downloadedIds: deriveDownloadedIds(downloads),
          pausedIds: new Set(paused),
        };
      },
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.downloadedIds = deriveDownloadedIds(state.downloads);
          void state.resumeInFlight();
        }
      },
    }
  )
);

// ---- Native download event wiring -----------------------------------
// Foreground-notification buttons and yt-dlp progress lines arrive here and
// update the persisted records.
if (nativeBridge.downloads.available()) {
  nativeBridge.downloads.addActionListener(({ jobId, action }) => {
    const store = useDownloadsStore.getState();
    if (action === 'cancelled') {
      const record = recordByJobId(jobId);
      if (record && isDownloadInProgress(record.phase)) {
        void store.cancelDownload(jobId);
      }
    } else if (action === 'paused') {
      void store.pauseDownload(jobId);
    } else if (action === 'resume') {
      void store.resumeDownload(jobId);
    } else if (action === 'transfer') {
      // Native just spawned the engine download: flip the row out of the
      // "resolving source" state immediately (the first % line can lag
      // behind whole seconds of buffered yt-dlp output on slow links).
      const record = recordByJobId(jobId);
      if (
        record &&
        (record.phase === 'source' ||
          record.phase === 'processing' ||
          record.phase === 'tagging' ||
          record.phase === 'validating')
      ) {
        store.setPhaseTransfer(jobId);
      }
    }
  });

  nativeBridge.downloads.addYtProgressListener((event) => {
    const { jobId, percent, speed } = event;
    const store = useDownloadsStore.getState();
    const record = recordByJobId(jobId);
    if (!record || (record.phase !== 'source' && record.phase !== 'transfer')) return;
    const known = percent != null && Number.isFinite(percent) && !event.indeterminate;
    if (__DEV__) {
      console.log(
        `Sinc yt progress ${jobId} ${known && percent != null ? `${Math.round(percent)}%` : 'unknown'} ${speed ?? ''}`
      );
    }
    if (record.phase === 'source') store.setPhaseTransfer(jobId);
    const progressStore = useDownloadProgressStore.getState();
    if (known && percent != null) {
      progressStore.setProgress(jobId, Math.min(99, percent));
    } else {
      progressStore.setIndeterminate(jobId, true);
    }
    progressStore.setSpeed(jobId, formatYtSpeed(speed));
  });
}
