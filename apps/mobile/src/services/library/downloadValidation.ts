/**
 * Post-transfer duration/quality validation for downloads.
 *
 * Extracted from downloadsStore: these guards are pure, shared by both
 * transfer paths and by the native backstop, and are tested independently.
 */

/** Post-transfer length guards shared by both transfer paths. */
export const MIN_FULL_TRACK_MS = 45_000;
export const MAX_UNKNOWN_TRACK_MS = 20 * 60 * 1000;
export const MIN_DURATION_TOLERANCE_MS = 8_000;
export const MAX_DURATION_TOLERANCE_MS = 15_000;
export const DURATION_TOLERANCE_RATIO = 0.04;
export const TRUNCATED_DURATION_RATIO = 0.5;

export interface ValidationDiagnostic {
  /**
   * `validation_unverified` means the file is readable audio but a metadata
   * signal (usually duration) could not be read. It is NOT a failed file and
   * must not trigger a redownload; it is published with an honest
   * "unverified" status instead.
   */
  status: 'validation_passed' | 'validation_unverified' | 'validation_failed';
  reason?:
    | 'duration_mismatch'
    | 'truncated_file'
    | 'incorrect_version'
    | 'invalid_audio'
    | 'missing_metadata'
    | 'metadata_unavailable'
    | 'ffprobe_failure'
    | 'post_processing_failure';
  sourceDuration?: number;
  downloadedDuration?: number;
  difference?: number;
  differencePercentage?: number;
  validationPolicy: string;
  fileReadable: boolean;
  hasAudioStream?: boolean;
  message?: string;
}

export function durationToleranceMs(expectedMs: number): number {
  const calculated = Math.round(expectedMs * DURATION_TOLERANCE_RATIO);
  return Math.min(MAX_DURATION_TOLERANCE_MS, Math.max(MIN_DURATION_TOLERANCE_MS, calculated));
}

/**
 * Validates a downloaded file's duration against the source/catalog metadata.
 * Produces structured diagnostic information to distinguish between acceptable
 * intro/outro discrepancies, truncated downloads, incorrect versions, unreadable
 * audio, or missing metadata.
 */
export function validateDownloadDuration(
  durationMs: number,
  expectedDurationMs: number | null | undefined,
  opts?: { fileReadable?: boolean; hasAudioStream?: boolean }
): ValidationDiagnostic {
  const fileReadable = opts?.fileReadable ?? true;
  const hasAudioStream = opts?.hasAudioStream ?? true;
  const actualSec = durationMs > 0 ? Math.round((durationMs / 1000) * 100) / 100 : 0;
  const expectedSec =
    expectedDurationMs && expectedDurationMs > 0
      ? Math.round((expectedDurationMs / 1000) * 100) / 100
      : undefined;

  if (!fileReadable) {
    return {
      status: 'validation_failed',
      reason: 'invalid_audio',
      sourceDuration: expectedSec,
      downloadedDuration: actualSec || undefined,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: false,
      hasAudioStream: false,
      message: 'Downloaded file is not readable audio',
    };
  }

  if (!hasAudioStream) {
    return {
      status: 'validation_failed',
      reason: 'invalid_audio',
      sourceDuration: expectedSec,
      downloadedDuration: actualSec,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: true,
      hasAudioStream: false,
      message: 'Downloaded file contains no audio stream',
    };
  }

  if (!durationMs || durationMs <= 0) {
    // The file exists, is readable and has an audio stream; only the duration
    // metadata is missing. That is not evidence of a bad download and must
    // never delete the file or trigger another transfer. It is published as
    // unverified with an explicit reason.
    return {
      status: 'validation_unverified',
      reason: 'metadata_unavailable',
      sourceDuration: expectedSec,
      downloadedDuration: 0,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: true,
      hasAudioStream: true,
      message: 'Audio duration metadata is unavailable; the file is readable audio',
    };
  }

  // Evidence-based preview guard: a short file is only suspicious when we
  // have no reference or the requested track is itself full-length. A
  // legitimate 20/30/44-second track whose catalog duration agrees with the
  // file must not be rejected. With no expected duration there is no evidence
  // that a short file is complete, so keep the conservative floor. This is the
  // same rule the native layer enforces; do not let one implementation drift.
  if (
    durationMs < MIN_FULL_TRACK_MS &&
    (!expectedDurationMs || expectedDurationMs >= MIN_FULL_TRACK_MS)
  ) {
    const diff = expectedSec != null ? Math.max(0, expectedSec - actualSec) : undefined;
    const diffPct =
      expectedSec != null
        ? Math.max(0, ((expectedSec - actualSec) / expectedSec) * 100)
        : undefined;
    return {
      status: 'validation_failed',
      reason: 'truncated_file',
      sourceDuration: expectedSec,
      downloadedDuration: actualSec,
      difference: diff != null ? Math.round(diff * 100) / 100 : undefined,
      differencePercentage: diffPct != null ? Math.round(diffPct * 100) / 100 : undefined,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: true,
      hasAudioStream: true,
      message: `Audio file is shorter than minimum track length (${actualSec}s < 45s)`,
    };
  }

  if (!expectedDurationMs || expectedDurationMs <= 0) {
    if (durationMs > MAX_UNKNOWN_TRACK_MS) {
      return {
        status: 'validation_failed',
        reason: 'duration_mismatch',
        downloadedDuration: actualSec,
        validationPolicy: 'duration_tolerance_v2',
        fileReadable: true,
        hasAudioStream: true,
        message: `Audio exceeds maximum duration for unknown length (${actualSec}s > 1200s)`,
      };
    }
    return {
      status: 'validation_passed',
      downloadedDuration: actualSec,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: true,
      hasAudioStream: true,
    };
  }

  // Check severely truncated relative to expected (< 50%)
  if (durationMs < expectedDurationMs * TRUNCATED_DURATION_RATIO) {
    const diff = Math.abs(actualSec - expectedSec!);
    const diffPct = (diff / expectedSec!) * 100;
    return {
      status: 'validation_failed',
      reason: 'truncated_file',
      sourceDuration: expectedSec,
      downloadedDuration: actualSec,
      difference: Math.round(diff * 100) / 100,
      differencePercentage: Math.round(diffPct * 100) / 100,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: true,
      hasAudioStream: true,
      message: 'Downloaded audio is severely truncated (< 50% of expected duration)',
    };
  }

  const diffMs = Math.abs(durationMs - expectedDurationMs);
  const diffSec = Math.round((diffMs / 1000) * 100) / 100;
  const diffPct = Math.round((diffSec / expectedSec!) * 10000) / 100;
  const tolerance = durationToleranceMs(expectedDurationMs);

  if (diffMs > tolerance) {
    const reason = diffPct > 20 || diffSec > 30 ? 'incorrect_version' : 'duration_mismatch';
    return {
      status: 'validation_failed',
      reason,
      sourceDuration: expectedSec,
      downloadedDuration: actualSec,
      difference: diffSec,
      differencePercentage: diffPct,
      validationPolicy: 'duration_tolerance_v2',
      fileReadable: true,
      hasAudioStream: true,
      message: `Duration difference (${diffSec}s, ${diffPct}%) exceeds tolerance (${tolerance / 1000}s)`,
    };
  }

  return {
    status: 'validation_passed',
    sourceDuration: expectedSec,
    downloadedDuration: actualSec,
    difference: diffSec,
    differencePercentage: diffPct,
    validationPolicy: 'duration_tolerance_v2',
    fileReadable: true,
    hasAudioStream: true,
  };
}

/**
 * A finished direct-source file whose probed length is this far off the
 * expected track is a preview/compilation segment or the wrong song: reject.
 * Uses the configurable validateDownloadDuration policy.
 */
export function isBadDownloadDuration(
  durationMs: number,
  expectedDurationMs: number | null | undefined
): boolean {
  return validateDownloadDuration(durationMs, expectedDurationMs).status === 'validation_failed';
}
