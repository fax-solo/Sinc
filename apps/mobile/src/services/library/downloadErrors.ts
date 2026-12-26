/**
 * Download failure classification and user-facing messages.
 *
 * Extracted from downloadsStore so the same native/bridge error shapes are
 * understood in one place and can be tested without the store.
 */

/**
 * Why a download attempt ended. Persisted so a restart (or the retry button)
 * can tell a transient transfer failure from a file/metadata problem instead
 * of blindly downloading the same song again.
 */
export type DownloadFailureCategory =
  | 'DOWNLOAD_FAILED'
  | 'FILE_MISSING'
  | 'FILE_EMPTY'
  | 'FILE_UNREADABLE'
  | 'NO_AUDIO_STREAM'
  | 'METADATA_UNAVAILABLE'
  | 'DURATION_MISMATCH'
  | 'PUBLICATION_FAILED'
  | 'VERIFICATION_FAILED'
  | 'STORAGE_FULL'
  | 'DOWNLOAD_PERMISSION_UNKNOWN'
  | 'DOWNLOAD_NOT_PERMITTED'
  | 'WRONG_ARTIST'
  | 'WRONG_VARIANT'
  | 'AMBIGUOUS_VARIANT'
  | 'RECORDING_IDENTITY_UNVERIFIED'
  | 'SOURCE_UNAVAILABLE'
  | 'SOURCE_REFUSED'
  | 'NETWORK_INTERRUPTED'
  | 'HTTP_RATE_LIMITED'
  | 'INVALID_AUDIO_CONTAINER'
  | 'UNSUPPORTED_AUDIO_CODEC'
  | 'AUDIO_CONVERSION_FAILED'
  | 'AUDIO_TRUNCATED'
  | 'AUDIO_VERIFICATION_FAILED';

export const DOWNLOAD_FAILURE_CATEGORIES: ReadonlySet<string> = new Set([
  'DOWNLOAD_FAILED',
  'FILE_MISSING',
  'FILE_EMPTY',
  'FILE_UNREADABLE',
  'NO_AUDIO_STREAM',
  'METADATA_UNAVAILABLE',
  'DURATION_MISMATCH',
  'PUBLICATION_FAILED',
  'VERIFICATION_FAILED',
  'STORAGE_FULL',
  'DOWNLOAD_PERMISSION_UNKNOWN',
  'DOWNLOAD_NOT_PERMITTED',
  'WRONG_ARTIST',
  'WRONG_VARIANT',
  'AMBIGUOUS_VARIANT',
  'RECORDING_IDENTITY_UNVERIFIED',
  'SOURCE_UNAVAILABLE',
  'SOURCE_REFUSED',
  'NETWORK_INTERRUPTED',
  'HTTP_RATE_LIMITED',
  'INVALID_AUDIO_CONTAINER',
  'UNSUPPORTED_AUDIO_CODEC',
  'AUDIO_CONVERSION_FAILED',
  'AUDIO_TRUNCATED',
  'AUDIO_VERIFICATION_FAILED',
]);

/**
 * "Fails to download" triage: transient errors are retried automatically;
 * definitive ones (HTTP 4xx, validation failures) are surfaced immediately.
 * The native layer throws `HTTP_<code>` for bad statuses and bare
 * IOException/socket text for connection problems; the yt-dlp path throws
 * "yt-dlp timed out" or the last stderr line.
 */
export function isUnreachableNetworkError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return /network unreachable|no address associated|name resolution|handshake operation|software caused connection abort|unreachable during the source lookup/i.test(
    raw
  );
}

/** The bridge carries structured failures in `code`, often with an empty message. */
export function errorCode(err: unknown): string {
  return ((err as { code?: string } | null)?.code ?? '').trim();
}

/** Extracts an HTTP status from either the native code or a legacy message. */
export function httpStatusFromError(err: unknown): number | null {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const candidates = [errorCode(err), message.trim()];
  for (const candidate of candidates) {
    const match = /^HTTP_(\d{3})$/i.exec(candidate);
    if (match) return Number(match[1]);
    const embedded = /\bHTTP(?:[_ ]| Error )(\d{3})\b/i.exec(candidate);
    if (embedded) return Number(embedded[1]);
  }
  return null;
}

/** 408/425/429/5xx are transport hiccups, not a bad file or a dead source. */
export function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * The server's own wait hint (Retry-After, propagated by the native layer as
 * `retry-after=<seconds>`), when present.
 */
export function retryAfterMsFromError(err: unknown): number | null {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const match = /retry[- ]after[=:\s]+(\d+)/i.exec(message);
  if (!match) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

/**
 * Exponential backoff with full jitter. `Retry-After` wins over the schedule
 * (capped so a broken server cannot park a job for a day), and jitter keeps
 * several queued downloads from retrying in lockstep.
 */
export function backoffDelayMs(
  attemptIndex: number,
  baseDelays: readonly number[],
  err?: unknown,
  random: () => number = Math.random
): number {
  const retryAfter = retryAfterMsFromError(err);
  if (retryAfter != null) return Math.min(Math.max(retryAfter, 1_000), 5 * 60_000);
  const base =
    baseDelays[Math.min(Math.max(0, attemptIndex), baseDelays.length - 1)] ??
    baseDelays[0] ??
    2_000;
  const jittered = base * (0.5 + random() * 0.5);
  return Math.max(250, Math.round(jittered));
}

export function isTransientDownloadError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const message = raw.trim();
  const code = errorCode(err);
  // Rights and identity are permanent answers: never retried as a network blip.
  const permanentCodes = new Set([
    'DOWNLOAD_PERMISSION_UNKNOWN',
    'DOWNLOAD_NOT_PERMITTED',
    'WRONG_ARTIST',
    'WRONG_VARIANT',
    'AMBIGUOUS_VARIANT',
    'RECORDING_IDENTITY_UNVERIFIED',
    'SOURCE_UNAVAILABLE',
    'UNSUPPORTED_AUDIO_CODEC',
    'INVALID_AUDIO_CONTAINER',
  ]);
  if (permanentCodes.has(code)) return false;
  if (code === 'PROVIDER_UNAVAILABLE' || code === 'SOURCE_REFUSED') return true;
  const status = httpStatusFromError(err);
  if (status != null) return isTransientHttpStatus(status);
  const providerStatus = (err as { status?: unknown } | null)?.status;
  if (typeof providerStatus === 'number' && providerStatus > 0) {
    return isTransientHttpStatus(providerStatus);
  }
  return /timed out|timeout|temporary|temporarily|network|connection|connect\b|socket|econn|eai_again|reset by peer|unexpected end|connection closed|broken pipe|provider request failed|provider unavailable/i.test(
    message
  );
}

const AUDIO_MISMATCH_CODES = new Set(['AUDIO_MISMATCH', 'DOWNLOAD_FINGERPRINT_MISMATCH']);

const VERIFICATION_INFRA_CODES = new Set([
  'PREVIEW_FETCH_FAILED',
  'PREVIEW_DECODE_FAILED',
  'DOWNLOAD_AUDIO_DECODE_FAILED',
  // Older native builds used one code for all preview-layer failures.
  'DOWNLOAD_FINGERPRINT_UNAVAILABLE',
]);

function errorMatches(err: unknown, codes: ReadonlySet<string>): boolean {
  const code = errorCode(err);
  if (codes.has(code)) return true;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return [...codes].some((candidate) => message.includes(candidate));
}

/** The audio itself is the wrong recording (as opposed to a decoder failure). */
export function isAudioMismatchError(err: unknown): boolean {
  return errorMatches(err, AUDIO_MISMATCH_CODES);
}

export interface ParsedDownloadDiagnostic {
  status?: string;
  reason?: string;
  fileReadable?: boolean;
  hasAudioStream?: boolean;
  metadataAvailable?: boolean;
  /** Catalog duration in seconds, when the native validator knew it. */
  sourceDurationSec?: number;
  /** Duration the native probe actually read from the downloaded file. */
  downloadedDurationSec?: number;
  differenceSec?: number;
  differencePercentage?: number;
  validationPolicy?: string;
  message?: string;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Native rejects `DOWNLOAD_UNVERIFIED` with the validation diagnostic JSON as
 * the message. Parse it tolerantly: an app-upgrade boundary means the bridge
 * may hand us a truncated or older shape, and the user-facing category must
 * still be right.
 */
export function parseDownloadDiagnostic(err: unknown): ParsedDownloadDiagnostic {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const start = message.indexOf('{');
  if (start >= 0) {
    try {
      const parsed = JSON.parse(message.slice(start)) as Record<string, unknown>;
      return {
        status: typeof parsed.status === 'string' ? parsed.status : undefined,
        reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
        fileReadable: typeof parsed.fileReadable === 'boolean' ? parsed.fileReadable : undefined,
        hasAudioStream:
          typeof parsed.hasAudioStream === 'boolean' ? parsed.hasAudioStream : undefined,
        metadataAvailable:
          typeof parsed.metadataAvailable === 'boolean' ? parsed.metadataAvailable : undefined,
        sourceDurationSec: finiteNumber(parsed.sourceDuration),
        downloadedDurationSec: finiteNumber(parsed.downloadedDuration),
        differenceSec: finiteNumber(parsed.difference),
        differencePercentage: finiteNumber(parsed.differencePercentage),
        validationPolicy:
          typeof parsed.validationPolicy === 'string' ? parsed.validationPolicy : undefined,
        message: typeof parsed.message === 'string' ? parsed.message : undefined,
      };
    } catch {
      // Fall through to the tolerant field scan below.
    }
  }
  const numberField = (name: string): number | undefined => {
    const match = new RegExp(`"${name}"\\s*:\\s*(-?[0-9.]+)`).exec(message);
    const value = match ? Number(match[1]) : Number.NaN;
    return Number.isFinite(value) ? value : undefined;
  };
  const reason = /"reason"\s*:\s*"([^"]+)"/.exec(message)?.[1];
  const fileReadable = /"fileReadable"\s*:\s*(true|false)/.exec(message)?.[1];
  const hasAudioStream = /"hasAudioStream"\s*:\s*(true|false)/.exec(message)?.[1];
  return {
    reason,
    fileReadable: fileReadable === undefined ? undefined : fileReadable === 'true',
    hasAudioStream: hasAudioStream === undefined ? undefined : hasAudioStream === 'true',
    sourceDurationSec: numberField('sourceDuration'),
    downloadedDurationSec: numberField('downloadedDuration'),
    differenceSec: numberField('difference'),
    differencePercentage: numberField('differencePercentage'),
  };
}

/**
 * Turns a native/bridge rejection into a stable category. The same physical
 * failure can arrive as a code, a message, or a diagnostic JSON blob, so all
 * three shapes are understood here rather than at every call site.
 */
export function classifyDownloadFailure(err: unknown): DownloadFailureCategory {
  const code = errorCode(err).toUpperCase();
  const message = err instanceof Error ? err.message : String(err ?? '');
  const lower = message.toLowerCase();

  if (
    code === 'STORAGE_FULL' ||
    /no space left|enospc|insufficient storage|disk full|not enough (free )?storage/.test(lower)
  ) {
    return 'STORAGE_FULL';
  }
  if (code === 'DOWNLOAD_PERMISSION_UNKNOWN' || lower.includes('could not establish permission')) {
    return 'DOWNLOAD_PERMISSION_UNKNOWN';
  }
  if (code === 'DOWNLOAD_NOT_PERMITTED' || lower.includes('not permitted')) {
    return 'DOWNLOAD_NOT_PERMITTED';
  }
  if (code === 'SOURCE_REFUSED') return 'SOURCE_REFUSED';
  if (code === 'SOURCE_REJECTED') return 'DURATION_MISMATCH';
  if (code === 'WRONG_ARTIST') return 'WRONG_ARTIST';
  if (
    code === 'WRONG_VARIANT' ||
    code === 'NO_MATCHING_VARIANT' ||
    lower.includes('no matching version')
  ) {
    return 'WRONG_VARIANT';
  }
  if (code === 'AMBIGUOUS_VARIANT' || lower.includes('ambiguous version')) {
    return 'AMBIGUOUS_VARIANT';
  }
  if (code === 'RECORDING_IDENTITY_UNVERIFIED') return 'RECORDING_IDENTITY_UNVERIFIED';
  if (code === 'HTTP_429') return 'HTTP_RATE_LIMITED';
  if (code === 'HTTP_404' || code === 'HTTP_410') return 'SOURCE_UNAVAILABLE';
  if (
    code === 'INVALID_AUDIO_CONTAINER' ||
    lower.includes('unrecognized audio container') ||
    lower.includes('invalid audio container')
  ) {
    return 'INVALID_AUDIO_CONTAINER';
  }
  if (
    code === 'UNSUPPORTED_AUDIO_CODEC' ||
    (lower.includes('codec') && lower.includes('unsupported'))
  ) {
    return 'UNSUPPORTED_AUDIO_CODEC';
  }
  if (lower.includes('could not produce a format') || lower.includes('conversion failed')) {
    return 'AUDIO_CONVERSION_FAILED';
  }
  if (code === 'AUDIO_TRUNCATED' || lower.includes('truncated download')) {
    return 'AUDIO_TRUNCATED';
  }
  if (code === 'AUDIO_VERIFICATION_FAILED') return 'AUDIO_VERIFICATION_FAILED';
  if (code === 'PUBLISH_FAILED' || lower.includes('publish')) return 'PUBLICATION_FAILED';
  if (
    httpStatusFromError(err) == null &&
    /network|timed out|timeout|connection|connect\b|socket|reset by peer|unexpected end/i.test(
      lower
    )
  ) {
    return 'NETWORK_INTERRUPTED';
  }
  if (AUDIO_MISMATCH_CODES.has(code) || lower.includes('audio_mismatch')) {
    return 'VERIFICATION_FAILED';
  }
  if (
    VERIFICATION_INFRA_CODES.has(code) ||
    /preview_(fetch|decode)_failed|decode_failed/.test(lower)
  ) {
    return 'VERIFICATION_FAILED';
  }
  if (
    code === 'DOWNLOAD_UNVERIFIED' ||
    lower.includes('download_unverified') ||
    lower.startsWith('{')
  ) {
    const diagnostic = parseDownloadDiagnostic(err);
    switch (diagnostic.reason) {
      case 'ffprobe_failure':
      case 'missing_metadata':
      case 'metadata_unavailable':
        return 'METADATA_UNAVAILABLE';
      case 'invalid_audio':
        if (diagnostic.fileReadable === false) return 'FILE_UNREADABLE';
        if (diagnostic.hasAudioStream === false) return 'NO_AUDIO_STREAM';
        return 'VERIFICATION_FAILED';
      case 'truncated_file':
      case 'duration_mismatch':
      case 'incorrect_version':
        return 'DURATION_MISMATCH';
      default:
        return 'VERIFICATION_FAILED';
    }
  }
  if (/no audio stream/.test(lower)) return 'NO_AUDIO_STREAM';
  if (/empty file|zero bytes|file is empty/.test(lower)) return 'FILE_EMPTY';
  if (/no such file|file not found|missing file|enoent/.test(lower)) return 'FILE_MISSING';
  if (/not readable|unreadable|invalid audio/.test(lower)) return 'FILE_UNREADABLE';
  return 'DOWNLOAD_FAILED';
}

/**
 * Only these categories may re-run a transfer automatically. A metadata or
 * duration verdict describes the finished file; downloading the same song
 * again cannot fix it and used to create duplicate downloads.
 */
export function isRetryableFailureCategory(category: DownloadFailureCategory): boolean {
  return (
    category === 'DOWNLOAD_FAILED' ||
    category === 'VERIFICATION_FAILED' ||
    category === 'NETWORK_INTERRUPTED' ||
    category === 'SOURCE_REFUSED' ||
    category === 'HTTP_RATE_LIMITED'
  );
}

/** Preview fetch/decode or full-file decode failed; this is not a mismatch. */
/**
 * The finished audio was refused (wrong recording or wrong length), so a
 * different upload may still be right.
 */
export function isRejectedSourceError(err: unknown): boolean {
  return isAudioMismatchError(err) || errorCode(err) === 'SOURCE_REJECTED';
}

export function isVerificationInfraError(err: unknown): boolean {
  return errorMatches(err, VERIFICATION_INFRA_CODES);
}

/** Any content-verification failure, regardless of the sub-reason. */
export function isFingerprintError(err: unknown): boolean {
  return isAudioMismatchError(err) || isVerificationInfraError(err);
}

/** A code-only bridge rejection still needs a distinct, useful message. */
function verificationFailureMessage(err: unknown): string {
  const code = errorCode(err);
  if (code === 'DOWNLOAD_AUDIO_DECODE_FAILED') {
    return 'The downloaded audio could not be decoded on this device. No content match was claimed.';
  }
  if (code === 'PREVIEW_FETCH_FAILED' || code === 'DOWNLOAD_FINGERPRINT_UNAVAILABLE') {
    return 'Could not fetch the catalog preview needed to verify this download. Please retry.';
  }
  if (code === 'PREVIEW_DECODE_FAILED') {
    return 'The catalog preview could not be decoded. The downloaded file was not marked as a mismatch.';
  }
  if (code === 'PREVIEW_UNAVAILABLE') {
    return 'No usable catalog preview was available; this download is unverified.';
  }
  const message = err instanceof Error ? err.message.trim() : '';
  if (message) return message;
  return 'The downloaded audio did not match the selected song. Please try again.';
}

/** User-facing message for a classified failure (never raw diagnostic JSON). */
export function downloadFailureMessage(err: unknown, category: DownloadFailureCategory): string {
  switch (category) {
    case 'METADATA_UNAVAILABLE':
      return 'The audio downloaded, but its duration metadata could not be read. It will not be downloaded again automatically.';
    case 'DURATION_MISMATCH': {
      const diagnostic = parseDownloadDiagnostic(err);
      const detail = diagnostic.reason?.replace(/_/g, ' ');
      return detail
        ? `The downloaded audio length does not match this song (${detail}).`
        : 'The downloaded audio length does not match this song.';
    }
    case 'FILE_UNREADABLE':
      return 'The downloaded file is not readable audio.';
    case 'NO_AUDIO_STREAM':
      return 'The downloaded file contains no audio stream.';
    case 'FILE_EMPTY':
      return 'The downloaded file is empty.';
    case 'FILE_MISSING':
      return 'The downloaded file is missing.';
    case 'PUBLICATION_FAILED':
      return err instanceof Error && err.message
        ? err.message
        : 'Could not publish the download to Music/Sinc.';
    case 'VERIFICATION_FAILED':
      return verificationFailureMessage(err);
    case 'STORAGE_FULL':
      return 'Not enough free storage to finish this download. Free up space and retry.';
    case 'DOWNLOAD_PERMISSION_UNKNOWN':
      return err instanceof Error && err.message
        ? err.message
        : 'No download permission is known for this recording, so it was not downloaded.';
    case 'DOWNLOAD_NOT_PERMITTED':
      return err instanceof Error && err.message
        ? err.message
        : 'Downloading this recording is not permitted by its license.';
    case 'WRONG_ARTIST':
      return 'The available recording was by a different artist.';
    case 'WRONG_VARIANT':
      return 'No matching version was available (a different version of the song was found).';
    case 'AMBIGUOUS_VARIANT':
      return 'The available version could not be identified reliably, so it was not saved.';
    case 'RECORDING_IDENTITY_UNVERIFIED':
      return 'The download finished, but its recording identity could not be verified.';
    case 'SOURCE_UNAVAILABLE':
      return 'The source is no longer available.';
    case 'SOURCE_REFUSED':
      return 'YouTube is not handing out this song right now. Try again in a few minutes.';
    case 'NETWORK_INTERRUPTED':
      return 'The connection kept failing. Check your internet and retry.';
    case 'HTTP_RATE_LIMITED':
      return 'The server is limiting downloads right now. Retry in a few minutes.';
    case 'INVALID_AUDIO_CONTAINER':
      return 'The downloaded audio container is invalid.';
    case 'UNSUPPORTED_AUDIO_CODEC':
      return 'The downloaded audio codec is not supported on this device.';
    case 'AUDIO_CONVERSION_FAILED':
      return 'The audio could not be converted to a format this device can save.';
    case 'AUDIO_TRUNCATED':
      return 'The downloaded audio is incomplete.';
    case 'AUDIO_VERIFICATION_FAILED':
      return 'The downloaded audio did not match the selected recording.';
    default: {
      const message = err instanceof Error ? err.message.trim() : '';
      const lower = message.toLowerCase();
      if (lower.includes('no downloadable source')) {
        return 'No matching version was available from the download sources.';
      }
      if (lower.includes('network was unreachable')) {
        return 'The connection kept failing. Check your internet and retry.';
      }
      return message || 'Download failed';
    }
  }
}

/** A pause/cancel can beat the native action event to JS; never mark it failed. */
export function isCancelledDownloadError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? '';
  const message = err instanceof Error ? err.message : String(err ?? '');
  return code === 'DOWNLOAD_CANCELLED' || /DOWNLOAD_CANCELLED/.test(message);
}
