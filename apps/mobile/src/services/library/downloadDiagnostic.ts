/**
 * Sanitized, copyable download failure reports.
 *
 * A user reporting "this song won't download" is only actionable with the
 * pipeline stage, provider, HTTP status, validation numbers and whether the
 * file was published. The report deliberately excludes credentials, signed
 * URLs, local paths and MediaStore URIs: those are either useless for triage or
 * private. Pure functions so the sanitizer is testable without a device.
 */
import {
  classifyDownloadFailure,
  downloadFailureMessage,
  errorCode,
  httpStatusFromError,
  isRetryableFailureCategory,
  isTransientDownloadError,
  parseDownloadDiagnostic,
  type DownloadFailureCategory,
} from './downloadErrors';

/** The persisted fields a report needs; structural so no store import cycle. */
export interface DownloadDiagnosticRecord {
  jobId: string;
  track?: {
    title?: string;
    artists?: Array<{ name?: string }>;
  };
  phase?: string;
  provider?: string | null;
  error?: string;
  failureCategory?: string;
  attempts?: number;
  retryAt?: number;
  sizeBytes?: number;
  verificationStatus?: string;
  verificationReason?: string;
  publishedName?: string;
  publishedUri?: string;
  /** Rights state that authorized the download, when recorded. */
  permission?: { state?: string; reason?: string; license?: string; attribution?: string };
  attemptGeneration?: number;
  createdAt?: number;
}

export interface DownloadDiagnosticInput {
  record: DownloadDiagnosticRecord;
  /** The rejection that ended the attempt, when still available. */
  error?: unknown;
  /** Injected for deterministic tests; defaults to now. */
  nowMs?: number;
  schemaVersion?: number;
}

const MAX_MESSAGE_LENGTH = 600;

/**
 * Removes anything that must not leave the device in a bug report: full URLs
 * (signed provider links), authorization material, opaque tokens and absolute
 * filesystem paths. The category and HTTP status carry the useful signal.
 */
export function sanitizeDownloadText(input: string, maxLength = MAX_MESSAGE_LENGTH): string {
  let text = String(input ?? '');
  // Signed URLs are the biggest leak: strip the whole URL, not just its query.
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, '<link>');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>');
  text = text.replace(
    /\b(authorization|auth|token|access_token|signature|sig|api[_-]?key|key|expires|password)\b\s*[:=]\s*[^\s,;"'&]+/gi,
    '$1=<redacted>'
  );
  // Absolute Windows/POSIX paths may contain the device user name.
  text = text.replace(/[A-Za-z]:\\[^\s"'<>]+/g, '<path>');
  text = text.replace(/(^|[\s"'(])\/(?:[^\s"'<>/]+\/)+[^\s"'<>]*/g, '$1<path>');
  // Long opaque identifiers (hashes, base64 blobs) are not human diagnostics.
  text = text.replace(/\b[A-Za-z0-9_-]{40,}\b/g, '<token>');
  text = text
    .replace(/[\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 1)}…`;
  return text;
}

/** Short user-facing label; the detailed message stays in the row. */
export function downloadFailureLabel(category: DownloadFailureCategory): string {
  switch (category) {
    case 'METADATA_UNAVAILABLE':
      return 'Duration metadata unavailable';
    case 'DURATION_MISMATCH':
      return 'Wrong or truncated audio';
    case 'FILE_UNREADABLE':
      return 'Unreadable audio file';
    case 'NO_AUDIO_STREAM':
      return 'No audio stream';
    case 'FILE_EMPTY':
      return 'Empty file';
    case 'FILE_MISSING':
      return 'File missing';
    case 'PUBLICATION_FAILED':
      return 'Could not save to Music';
    case 'VERIFICATION_FAILED':
      return 'Audio verification failed';
    case 'STORAGE_FULL':
      return 'Not enough storage';
    case 'DOWNLOAD_PERMISSION_UNKNOWN':
      return 'Download permission unknown';
    case 'DOWNLOAD_NOT_PERMITTED':
      return 'Download not permitted';
    case 'WRONG_ARTIST':
      return 'Wrong artist';
    case 'WRONG_VARIANT':
      return 'Wrong version';
    case 'AMBIGUOUS_VARIANT':
      return 'Ambiguous version';
    case 'RECORDING_IDENTITY_UNVERIFIED':
      return 'Recording not verified';
    case 'SOURCE_UNAVAILABLE':
      return 'Source unavailable';
    case 'SOURCE_REFUSED':
      return 'Refused by YouTube';
    case 'NETWORK_INTERRUPTED':
      return 'Connection interrupted';
    case 'HTTP_RATE_LIMITED':
      return 'Rate limited';
    case 'INVALID_AUDIO_CONTAINER':
      return 'Invalid audio container';
    case 'UNSUPPORTED_AUDIO_CODEC':
      return 'Unsupported codec';
    case 'AUDIO_CONVERSION_FAILED':
      return 'Audio conversion failed';
    case 'AUDIO_TRUNCATED':
      return 'Incomplete audio';
    case 'AUDIO_VERIFICATION_FAILED':
      return 'Audio verification failed';
    default:
      return 'Download failed';
  }
}

function seconds(value: number | undefined): string | null {
  return value == null || !Number.isFinite(value) ? null : `${value.toFixed(1)}s`;
}

/**
 * Builds the multi-line report shown by the Share sheet. Every line is stable
 * (`key: value`) so users can paste it into an issue without editing.
 */
export function buildDownloadFailureReport(input: DownloadDiagnosticInput): string {
  const { record, error } = input;
  const category =
    (record.failureCategory as DownloadFailureCategory | undefined) ??
    classifyDownloadFailure(error ?? record.error);
  const diagnostic = parseDownloadDiagnostic(error ?? record.error);
  const httpStatus = httpStatusFromError(error ?? record.error) ?? undefined;
  const retryable = isRetryableFailureCategory(category) || isTransientDownloadError(error);
  const track = record.track;
  const title = sanitizeDownloadText(track?.title ?? 'unknown', 120);
  const artist = sanitizeDownloadText(
    track?.artists
      ?.map((entry) => entry.name ?? '')
      .filter(Boolean)
      .join(', ') || 'unknown',
    120
  );
  const code = errorCode(error) || errorCode(record.error) || undefined;
  const message = sanitizeDownloadText(
    diagnostic.message ??
      (error instanceof Error ? error.message : String(error ?? record.error ?? ''))
  );

  const lines: string[] = [
    `Sinc download report (schema ${input.schemaVersion ?? 1})`,
    `job: ${record.jobId}`,
    ...(record.attemptGeneration != null ? [`attempt: ${record.attemptGeneration}`] : []),
    `track: ${title} - ${artist}`,
    `stage: ${record.phase ?? 'unknown'}`,
    `provider: ${record.provider ?? 'unknown'}`,
    `category: ${category} (${downloadFailureLabel(category)})`,
    `retryable: ${retryable ? 'yes' : 'no'}`,
    ...(httpStatus != null ? [`http: ${httpStatus}`] : []),
    ...(diagnostic.reason ? [`reason: ${diagnostic.reason}`] : []),
    ...(record.verificationStatus
      ? [
          `verification: ${record.verificationStatus}${
            record.verificationReason ? ` (${record.verificationReason})` : ''
          }`,
        ]
      : []),
    ...(record.permission?.state
      ? [
          `permission: ${record.permission.state}${
            record.permission.reason
              ? ` (${sanitizeDownloadText(record.permission.reason, 160)})`
              : ''
          }`,
        ]
      : []),
    ...(record.permission?.license
      ? [`license: ${sanitizeDownloadText(record.permission.license, 160)}`]
      : []),
    ...(record.permission?.attribution
      ? [`attribution: ${sanitizeDownloadText(record.permission.attribution, 200)}`]
      : []),
    ...(seconds(diagnostic.sourceDurationSec) || seconds(diagnostic.downloadedDurationSec)
      ? [
          `duration: expected ${seconds(diagnostic.sourceDurationSec) ?? 'unknown'} actual ${
            seconds(diagnostic.downloadedDurationSec) ?? 'unknown'
          }${
            diagnostic.differencePercentage != null
              ? ` (difference ${diagnostic.differencePercentage.toFixed(1)}%)`
              : ''
          }`,
        ]
      : []),
    `bytes: ${record.sizeBytes != null && record.sizeBytes >= 0 ? record.sizeBytes : 'unknown'}`,
    `attempts: ${record.attempts ?? 0}`,
    `published: ${record.publishedUri || record.publishedName ? 'yes' : 'no'}`,
    ...(code ? [`error code: ${sanitizeDownloadText(code, 80)}`] : []),
    `message: ${message || '(none)'}`,
    `user message: ${sanitizeDownloadText(downloadFailureMessage(error ?? record.error, category))}`,
    `generated: ${new Date(input.nowMs ?? Date.now()).toISOString()}`,
  ];
  return lines.join('\n');
}
