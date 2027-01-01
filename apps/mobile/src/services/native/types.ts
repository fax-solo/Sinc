/**
 * Type contracts for the native (Kotlin) bridge modules that the Android
 * app must implement. These mirror the TurboModule-style surface of
 * `NativeModules.SincPlayer` and `NativeModules.SincDownloader`.
 */

export interface NativeProgressEvent {
  trackId: string;
  positionMs: number;
  durationMs: number;
  isPlaying: boolean;
}

/** Metadata attached to the native MediaItem so the notification shows the track. */
export interface NativeTrackMetadata {
  title?: string;
  artist?: string;
  albumTitle?: string;
  artworkUrl?: string;
  durationMs?: number;
  favorite?: boolean;
  /** Follows the current song on the same album. */
  continuesAlbum?: boolean;
}

/** How one song leads into the next. */
export interface NativeCrossfade {
  enabled: boolean;
  durationMs: number;
  style: 'smooth' | 'soft' | 'mix';
  /** No fade between songs marked `continuesAlbum`. */
  keepAlbums: boolean;
}

/** Commands issued by the lock-screen / notification media controls. */
export type NativePlayerCommand = 'next' | 'previous' | 'favorite';

export interface NativePlayerCommandEvent {
  command: NativePlayerCommand;
  trackId?: string;
}

/** Transport snapshot emitted by the service after native-side changes. */
export interface NativePlaybackState {
  trackId?: string | null;
  isPlaying: boolean;
  playbackState: 'idle' | 'buffering' | 'ready' | 'ended' | 'unknown';
  positionMs: number;
  durationMs: number;
  bufferedPositionMs?: number;
  favorite?: boolean;
  shuffle?: boolean;
  repeat?: 'off' | 'one' | 'all';
}

/**
 * Time-to-first-audible-audio instrumentation for one load.
 * `audibleMs` is measured from the load request to the moment audio samples
 * actually reach the output (Media3 audio position advancing), not when the
 * player merely flips `isPlaying`.
 */
export interface NativePlaybackMetrics {
  trackId: string;
  /** True when the track was already prepared in the native playlist. */
  preloaded: boolean;
  /** Time until the source was ready to play. */
  prepareMs?: number;
  /** Time until the player first reported playing. */
  playMs?: number;
  /** Time until audio output actually started advancing. */
  audibleMs?: number;
  /** How long the native preload had been running before this load. */
  preloadLeadMs?: number;
  rebufferCount: number;
  rebufferMs: number;
}

export interface NativePlayerModule {
  /** True when the native module is linked and usable. */
  available(): boolean;
  load(
    trackId: string,
    uri: string,
    mimeType?: string,
    headers?: Record<string, string>,
    metadata?: NativeTrackMetadata
  ): Promise<void>;
  /**
   * Queues the next track after the current one so Media3 can prepare and
   * pre-buffer its audio (shared cache, same player). Optional on older builds.
   */
  prepareNext?(
    trackId: string,
    uri: string,
    mimeType?: string,
    metadata?: NativeTrackMetadata
  ): Promise<boolean>;
  /** Drops the prepared next item after a queue change. */
  clearNext?(): Promise<void>;
  /** Kept until it is called again. Optional on older builds. */
  setCrossfade?(settings: NativeCrossfade): Promise<void>;
  /** Warms the first bytes of a remote stream into the shared disk cache. */
  preloadStream?(uri: string, mimeType?: string, maxBytes?: number): Promise<boolean>;
  /** Cancels one background byte warm (its track left the upcoming window). */
  cancelPreload?(uri: string): Promise<void>;
  /** Cancels every background byte warm (stop / queue cleared / released). */
  cancelPreloads?(): Promise<void>;
  /** Latest latency/rebuffer snapshot; survives a JS reload. */
  getMetrics?(): Promise<NativePlaybackMetrics | null>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(positionMs: number): Promise<void>;
  stop(): Promise<void>;
  /** Requests POST_NOTIFICATIONS at runtime (Android 13+); no-op elsewhere. */
  requestNotificationPermission(): Promise<void>;
  /** Current service-side transport snapshot for startup reconciliation. */
  getState(): Promise<NativePlaybackState>;
  /** JS library store is authoritative; native mirrors it for notification UI. */
  setFavorite(favorite: boolean): Promise<void>;
  /** Shows the current lyric line on the playback notification; null clears it. */
  setLyricLine?(line: string | null): Promise<void>;
  addProgressListener(listener: (event: NativeProgressEvent) => void): () => void;
  addCompletionListener(listener: (trackId: string) => void): () => void;
  /** `trackId` names the item that failed, when the native side knows it. */
  addErrorListener(listener: (message: string, trackId?: string) => void): () => void;
  addStateListener(listener: (event: NativePlaybackState) => void): () => void;
  addCommandListener(listener: (event: NativePlayerCommandEvent) => void): () => void;
  /** Latency/rebuffer metrics; optional on older builds. */
  addMetricsListener?(listener: (event: NativePlaybackMetrics) => void): () => void;
}

export interface NativeDownloadProgress {
  jobId: string;
  bytesDownloaded: number;
  /** 0 when the server did not send a length. */
  bytesTotal: number;
  /** True when the total size is unknown and no percentage is meaningful. */
  indeterminate?: boolean;
  /** Instantaneous transfer rate; 0/absent on the first sample. */
  speedBytesPerSec?: number | null;
}

export interface NativeDownloadResult {
  localUri: string;
  sizeBytes: number;
  /**
   * Real duration of the finished file (ms), probed natively via ffmpeg; 0
   * when the probe could not read it. JS validates this against the expected
   * track length before accepting a direct-source download.
   */
  durationMs?: number;
  /** Actual container MIME after native sniffing/tagging. */
  mimeType?: string;
  /** Actual published name after native container-extension correction. */
  publishedName?: string;
  /** Actual MediaStore URI after publication; used for exact cleanup. */
  publishedUri?: string;
  /** Explicit final verification state (never optimistic). */
  verificationStatus?: 'verified' | 'partially_verified' | 'unverified' | 'rejected';
  /** Human-readable reason when verification was skipped (e.g. no preview). */
  verificationReason?: string;
}

/** Track metadata written into the published Music/Sinc MediaStore entry. */
export interface NativeDownloadMetadata {
  title?: string;
  artist?: string;
  album?: string;
  /** Cover URL embedded by the native tagger (lossless remux). */
  artworkUrl?: string;
  /** Clean display name (song title only) for the published copy. */
  publicFileName?: string;
  /** Expected track duration (ms) so the probe result can be validated. */
  expectedDurationMs?: number;
  /** Trusted catalog preview used for content-level fingerprint verification. */
  previewUrl?: string;
  /** Public folder for the published copy: Music/Sinc, Downloads/Sinc or Documents/Sinc. */
  downloadFolder?: string;
  /**
   * Explicit rights state resolved by the provider layer. Native refuses the
   * transfer unless it is exactly `verified_permitted`.
   */
  downloadPermission?: string;
  /** Declared license URL, re-evaluated natively when present. */
  downloadLicense?: string;
}

export interface NativeDownloaderModule {
  /** True when the native module is linked and usable. */
  available(): boolean;
  download(
    jobId: string,
    url: string,
    headers?: Record<string, string>,
    destinationFileName?: string,
    metadata?: NativeDownloadMetadata,
    /** Continue from an existing `.part` via an HTTP Range request. */
    resumePart?: boolean
  ): Promise<NativeDownloadResult>;
  remove(
    jobId: string,
    fileName?: string,
    publicFileName?: string,
    publishedUri?: string
  ): Promise<void>;
  /**
   * Reconciles a native publication whose completion never reached JS.
   * Optional for older native builds.
   */
  recover?(jobId: string): Promise<NativeDownloadResult | null>;
  /** Clears the recovery journal after the completed row is persisted. */
  ack?(jobId: string): Promise<void>;
  /**
   * Retries publication of an already downloaded/prepared file (no transfer).
   * Resolves null when there is nothing recoverable.
   */
  republish?(jobId: string): Promise<NativeDownloadResult | null>;
  /**
   * Compares a song's app copy with its public copy byte by byte. The returned
   * uri is the public copy that was compared. Changes nothing.
   */
  comparePublicCopy?(
    localUri: string,
    publishedUri?: string,
    publishedName?: string
  ): Promise<{
    status: 'identical' | 'different' | 'missing' | 'unavailable';
    uri?: string | null;
  }>;
  /** Deletes the app copy, only while the public copy is still identical. */
  releasePrivateCopy?(
    privateUri: string,
    publicUri: string
  ): Promise<'removed' | 'different' | 'missing' | 'unavailable'>;
  /** False only when the public file is certainly gone; null when unknown. */
  publicCopyExists?(publicUri: string): Promise<boolean | null>;
  /**
   * Writes the names and the cover into a saved song that lacks them. All
   * `uris` hold the same file. `denied` when another install saved it.
   */
  repairTags?(
    uris: string[],
    song: { title: string; artist: string; album: string; artworkUrl?: string }
  ): Promise<{
    status: 'ok' | 'fixed' | 'failed' | 'denied' | 'missing';
    sizeBytes: number;
  }>;
  addProgressListener(listener: (event: NativeDownloadProgress) => void): () => void;
}

/** A freshly resolved stream URL from the yt-dlp module. */
export interface NativeYtStream {
  uri: string;
  ext: string;
  durationMs: number;
}

/** Result of a native yt-dlp download to app storage. */
export interface NativeYtDownload {
  localUri: string;
  /** Where the song came from, when that was not YouTube. */
  provider?: 'soundcloud';
  sizeBytes?: number;
  durationMs: number;
  mimeType: string;
  /** Actual Music/Sinc display name (container-correct extension). Old builds omit it. */
  publishedName?: string;
  /** Actual MediaStore URI after publication; used for exact cleanup. */
  publishedUri?: string;
  /** Explicit final verification state (never optimistic). */
  verificationStatus?: 'verified' | 'partially_verified' | 'unverified' | 'rejected';
  /** Human-readable reason when verification was skipped (e.g. no preview). */
  verificationReason?: string;
}

/**
 * Contract for the on-device yt-dlp module (`NativeModules.SincYt`). Bundles a
 * static yt-dlp binary + ffmpeg and drives them with `--print`/download
 * invocations. Patterned on the server's `ytdlp.ts` so search/stream/download
 * logic stays identical between local and server builds.
 */
export interface NativeYtModule {
  /** True when the native module is linked and usable. */
  available(): boolean;
  /** Resolves the best direct stream url for a concrete webpage/media url. */
  resolveStream(url: string): Promise<NativeYtStream>;
  /** Finds the best match url for "artist - title" via site search. */
  resolveByQuery(artist: string, title: string, durationMs: number | null): Promise<string | null>;
  /** Stops a resolveByQuery that is still running; its promise rejects or resolves null. */
  cancelResolve?(artist: string, title: string, durationMs: number | null): Promise<void>;
  /** True in the browser build, where only short catalog previews are available. */
  previewOnly?: boolean;
  /** Gets the tool ready ahead of the first lookup; cheap when already done. */
  warmEngine?(): Promise<boolean>;
  /** Warms the resolve caches for an upcoming track; true when it is cached now. */
  prefetch(artist: string, title: string, durationMs: number | null): Promise<boolean>;
  /** Drops a dead/revoked stream url from the native resolve caches (stale retry). */
  evictStream?(url: string): Promise<boolean>;
  /** Downloads the best match to app storage and returns the local file. */
  download(
    jobId: string,
    query: string,
    destinationFileName: string,
    expectedDurationMs: number | null,
    mediaUrl?: string | null,
    title?: string | null,
    resumePart?: boolean,
    artist?: string | null,
    album?: string | null,
    artworkUrl?: string | null,
    publicFileName?: string | null,
    /** Trusted catalog preview used for content-level fingerprint verification. */
    previewUrl?: string | null,
    /**
     * Quality target: legacy 'standard' | 'high' | 'lossless', or a numeric
     * kbps cap ('128' | '192' | '256' | '320'). A target, never a promise:
     * the engine prefers the best stream at or below it and never upscales.
     */
    quality?: string | null,
    /** Public folder for the published copy. */
    downloadFolder?: string | null,
    /**
     * Explicit rights state resolved before the transfer. Native refuses
     * anything other than `verified_permitted`.
     */
    downloadPermission?: string | null,
    /** Declared license URL, re-evaluated natively when present. */
    downloadLicense?: string | null
  ): Promise<NativeYtDownload | null>;
  /** Deletes a finished download from the yt output dir; optional on old builds. */
  remove?(fileName: string, publicFileName?: string, publishedUri?: string): Promise<void>;
}

/** Live progress for an engine (yt-dlp) download. */
export interface NativeYtProgressEvent {
  jobId: string;
  /** Absent when the total size is unknown (indeterminate). */
  percent?: number | null;
  /** True when no percentage is meaningful (unknown total size). */
  indeterminate?: boolean;
  bytesDownloaded?: number;
  bytesTotal?: number;
  /** Raw yt-dlp rate token, e.g. "214.55KiB/s". Absent when unknown. */
  speed?: string | null;
}

/** A download action triggered from the notification (or native side). */
export interface NativeDownloadActionEvent {
  jobId: string;
  action: 'paused' | 'cancelled' | 'resume' | 'transfer';
}

/** Work that happens after the byte transfer but before completion. */
export type NativeDownloadStage =
  'processing' | 'tagging' | 'converting' | 'validating' | 'publishing';

export interface NativeDownloadStageEvent {
  jobId: string;
  stage: NativeDownloadStage;
}

/** Bridge to pause / cancel running downloads from JS. */
export interface NativeDownloadActionsModule {
  available(): boolean;
  pause(jobId: string): Promise<void>;
  cancel(jobId: string): Promise<void>;
  /** Waits on the phone's own clock: `setTimeout` stands still in the background. */
  sleep?(ms: number): Promise<void>;
  addActionListener(listener: (event: NativeDownloadActionEvent) => void): () => void;
  addYtProgressListener(listener: (event: NativeYtProgressEvent) => void): () => void;
  addStageListener(listener: (event: NativeDownloadStageEvent) => void): () => void;
}

/** Raw result of a provider GET performed by the native HTTP bridge. */
export interface NativeHttpResult {
  status: number;
  body: string;
  contentType?: string | null;
}

/**
 * Contract for `NativeModules.SincHttp`. React Native's Android networking
 * forces a `User-Agent: okhttp/4.x` that Cloudflare-fronted providers (LRCLIB)
 * reject with HTTP 520, so provider lookups go through this bridge instead.
 */
export interface NativeHttpModule {
  /** True when the native module is linked and usable. */
  available(): boolean;
  get(
    url: string,
    userAgent: string,
    accept?: string | null,
    timeoutMs?: number,
    /** Every other request header, e.g. Authorization or Accept-Language. */
    headers?: Record<string, string>
  ): Promise<NativeHttpResult>;
  /** JSON POST; missing on builds that predate it. */
  post?(
    url: string,
    userAgent: string,
    accept: string | null | undefined,
    timeoutMs: number,
    headers: Record<string, string> | undefined,
    body: string
  ): Promise<NativeHttpResult>;
}

export interface BackupSaveResult {
  success: boolean;
  path: string;
  timestamp: number;
  sizeBytes: number;
}

export interface BackupReadResult {
  exists: boolean;
  data?: string;
  path?: string;
  timestamp?: number;
  sizeBytes?: number;
}

export interface ScannedAudioFile {
  fileName: string;
  uri: string;
  sizeBytes: number;
  lastModified: number;
}

export interface StorageStatsResult {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  sincBytes: number;
  songCount: number;
  /** What "Clear temporary files" can free. */
  temporaryBytes: number;
}

export interface CacheClearResult {
  success: boolean;
  freedBytes: number;
}

export interface BackupStoragePermissionStatus {
  granted: boolean;
  /** `all-files` on Android 11+ (MANAGE_EXTERNAL_STORAGE), `legacy` below. */
  scope: 'all-files' | 'legacy';
  apiLevel: number;
}

export interface BackupStoragePermissionResult {
  granted: boolean;
}

export interface BackupPickResult {
  selected: boolean;
  data?: string;
  path?: string;
  sizeBytes?: number;
}

export interface BackupSavePickerResult {
  success: boolean;
  cancelled?: boolean;
  path: string;
  timestamp: number;
  sizeBytes: number;
}

export interface NativeBackupModule {
  available(): boolean;
  /**
   * Replaces the main copy. The others follow with `everyCopy`, or once a day,
   * so they can stand in when a newer one is damaged. Rejects BACKUP_TOO_LARGE.
   */
  saveBackup(jsonString: string, everyCopy: boolean): Promise<BackupSaveResult>;
  /** The existing copies in order, newest first. A too large one has no data. */
  readBackup(copy: number): Promise<BackupReadResult>;
  scanDownloadedFiles(): Promise<ScannedAudioFile[]>;
  getStorageStats(): Promise<StorageStatsResult>;
  clearDownloadCache(): Promise<CacheClearResult>;
  pickImage?(): Promise<string | null>;
  /** A picture for a playlist, stored small in the app. Null when none was chosen. */
  pickPlaylistCover?(): Promise<string | null>;
  /** That picture as base64, or null when it is gone. */
  readPlaylistCover?(address: string): Promise<string | null>;
  /** Stores a picture from a backup and returns its address. */
  restorePlaylistCover?(base64: string): Promise<string | null>;
  /** Deletes all playlist pictures but these. */
  keepPlaylistCovers?(addresses: string[]): Promise<void>;
  /** Backup/restore storage access state (All files access on Android 11+). */
  getStoragePermissionStatus(): Promise<BackupStoragePermissionStatus>;
  /** Requests the platform storage permission; resolves with the final grant state. */
  requestStoragePermission(): Promise<BackupStoragePermissionResult>;
  /** SAF fallback: lets the user pick a backup JSON file when storage access is denied. */
  pickBackupFile(): Promise<BackupPickResult>;
  /** SAF fallback: saves the backup through Android's document picker. */
  saveBackupWithPicker(jsonString: string): Promise<BackupSavePickerResult>;
  /** The profile photo as a small JPEG, base64. Missing where photos are not stored. */
  readAvatarThumbnail?(maxSize: number): Promise<string | null>;
  /** Writes backed-up avatar bytes into app-private storage and returns its file URI. */
  restoreCustomAvatar(base64: string): Promise<string | null>;
}

export interface NativeUpdateProgressEvent {
  /** `waiting`: no connection right now, everything received so far is saved. */
  phase: 'downloading' | 'waiting' | 'verifying';
  bytesDownloaded: number;
  bytesTotal: number;
  /** 0..100, or -1 when Content-Length is unknown. */
  percent: number;
}

export interface NativeUpdateDownloadResult {
  success: boolean;
  path: string;
  sizeBytes: number;
  sha256: string;
  /** False when it finished in the background, where no installer can open. */
  onScreen: boolean;
}

/** What the phone already has of a release. */
export interface NativeSavedUpdate {
  state: 'none' | 'partial' | 'ready';
  bytes: number;
}

export interface NativeUpdateInstallResult {
  started: boolean;
  needsPermission: boolean;
}

export interface NativeUpdateModule {
  available(): boolean;
  getSavedDownload(expectedSha256: string, versionName: string): Promise<NativeSavedUpdate>;
  /**
   * Starts, continues or joins the download and verifies the SHA-256 before
   * resolving. It runs on natively when the app is left or closed.
   */
  downloadApk(
    url: string,
    expectedSha256: string,
    versionName: string
  ): Promise<NativeUpdateDownloadResult>;
  /** Opens Android's package installer for the verified APK. */
  installApk(): Promise<NativeUpdateInstallResult>;
  addProgressListener(listener: (event: NativeUpdateProgressEvent) => void): () => void;
}

/** One physical display mode: a resolution at a refresh rate. */
export interface NativeDisplayMode {
  id: number;
  width: number;
  height: number;
  refreshRate: number;
}

/** Snapshot of the display and the device's current resource constraints. */
export interface NativeDisplayInfo {
  currentModeId: number;
  /** Current refresh rate in Hz; 0 when the display could not be read. */
  refreshRate: number;
  modes: NativeDisplayMode[];
  /** Android battery saver is on: shed decorative work. */
  powerSaveMode: boolean;
  /** The OS classified this as a low-RAM device. */
  lowRamDevice: boolean;
  /** Memory of the phone, 0 when unknown. */
  totalMemoryMb: number;
  /** Top speed of its fastest core, 0 when unreadable. */
  maxCpuMhz: number;
  /**
   * PowerManager thermal status (0 none … 6 shutdown), 0 when unavailable.
   * 2+ means the device is throttling and Sinc must not pin a high mode.
   */
  thermalStatus: number;
}

export interface NativeDisplayModule {
  /** True when the native module is linked and usable. */
  available(): boolean;
  getInfo(): Promise<NativeDisplayInfo>;
  /**
   * Requests a display mode by id. Resolves false when the mode is unknown,
   * changes the resolution, or no activity is attached. A negative id
   * restores the system default.
   */
  setPreferredModeId(modeId: number): Promise<boolean>;
}

/** One locally stored Canvas video. */
export interface NativeCanvasAsset {
  key: string;
  /** file:// URI inside the app's private canvas directory. */
  localUri: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  durationMs?: number;
  mimeType?: string;
  /** False for a clip that may be cleared to make room; it is not saved. */
  kept?: boolean;
}

export interface NativeCanvasStorageStats {
  canvasBytes: number;
  count: number;
}

/**
 * Authorized Canvas storage (`NativeModules.SincCanvas`). Only media the JS
 * layer already resolved as authorized is ever passed to `cache`; the module
 * validates that the bytes are a decodable video before keeping them.
 */
export interface NativeCanvasModule {
  available(): boolean;
  cache(url: string, key: string): Promise<NativeCanvasAsset>;
  /** Cuts a short silent piece out of an online video, reading only that part. */
  clip(
    url: string,
    userAgent: string,
    key: string,
    startMs: number,
    durationMs: number
  ): Promise<NativeCanvasAsset>;
  /**
   * Browser only: the seconds from `startSeconds` on, held in memory and ready to
   * repeat. Null for a file that cannot be cut.
   */
  piece?(
    url: string,
    userAgent: string,
    startSeconds: number,
    seconds: number
  ): Promise<{ uri: string; sizeBytes: number } | null>;
  /** Drops the clips of recent songs; saved ones stay. Missing in older builds. */
  clearRecent?(): Promise<void>;
  /** Turns a clip into a saved Canvas; null when there is none. */
  keep(key: string): Promise<NativeCanvasAsset | null>;
  remove(key: string): Promise<void>;
  local(key: string): Promise<NativeCanvasAsset | null>;
  list(): Promise<NativeCanvasAsset[]>;
  stats(): Promise<NativeCanvasStorageStats>;
}

export interface NativeBridge {
  player: NativePlayerModule;
  downloader: NativeDownloaderModule;
  yt: NativeYtModule;
  downloads: NativeDownloadActionsModule;
  http: NativeHttpModule;
  audioOutput: NativeAudioOutputModule;
  backup: NativeBackupModule;
  update: NativeUpdateModule;
  display: NativeDisplayModule;
  canvas: NativeCanvasModule;
}

/** One physical output (speaker, headphones, Bluetooth…) visible to Android. */
export interface AudioOutputDevice {
  /** Stable while the device stays connected; pass back to setOutput. */
  id: number;
  name: string;
  productName?: string;
  isCurrent: boolean;
}

export interface NativeAudioOutputModule {
  /** True when the native module is linked and usable. */
  available(): boolean;
  /** Lists output routes; the active route is flagged. */
  getOutputs(): Promise<AudioOutputDevice[]>;
  /**
   * Routes playback to the given device id; a negative id restores the OS
   * default. Resolves false when there is no running playback session.
   */
  setOutput(deviceId: number): Promise<boolean>;
}
