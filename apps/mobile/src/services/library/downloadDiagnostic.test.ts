import { describe, expect, it } from 'vitest';
import {
  buildDownloadFailureReport,
  downloadFailureLabel,
  sanitizeDownloadText,
} from './downloadDiagnostic';

function httpError(status: number, message = ''): Error & { code: string } {
  return Object.assign(new Error(message), { code: `HTTP_${status}` });
}

function validationError(details: Record<string, unknown>): Error & { code: string } {
  return Object.assign(new Error(JSON.stringify(details)), { code: 'DOWNLOAD_UNVERIFIED' });
}

describe('sanitizeDownloadText', () => {
  it('removes signed URLs, credentials and opaque tokens', () => {
    const raw =
      'GET https://cdn.example.com/a.mp3?token=secret&expires=123 failed Authorization: Bearer abc.def.ghi ' +
      'api_key=super-secret signature=sig123';
    const clean = sanitizeDownloadText(raw);
    expect(clean).not.toContain('cdn.example.com');
    expect(clean).not.toContain('secret');
    expect(clean).not.toContain('abc.def.ghi');
    expect(clean).not.toContain('sig123');
    expect(clean).toContain('<link>');
  });

  it('removes absolute paths that may contain the device user name', () => {
    expect(sanitizeDownloadText('open C:\\Users\\Alice\\Music\\song.mp3 failed')).not.toContain(
      'Alice'
    );
    expect(sanitizeDownloadText('at /data/user/0/com.sinc.app/cache/x.part')).not.toContain(
      'com.sinc.app'
    );
  });

  it('keeps the useful message, collapses control characters and caps length', () => {
    expect(sanitizeDownloadText('HTTP 503\n\tservice   unavailable')).toBe(
      'HTTP 503 service unavailable'
    );
    expect(sanitizeDownloadText('word '.repeat(400))).toHaveLength(600);
  });
});

describe('downloadFailureLabel', () => {
  it('never collapses every failure into one generic label', () => {
    const labels = new Set(
      (
        [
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
        ] as const
      ).map(downloadFailureLabel)
    );
    expect(labels.size).toBe(10);
  });
});

describe('buildDownloadFailureReport', () => {
  it('includes every triage field without leaking the published URI', () => {
    const report = buildDownloadFailureReport({
      nowMs: Date.UTC(2026, 11, 22),
      record: {
        jobId: 'dl-abc123',
        attemptGeneration: 3,
        track: {
          title: 'بشوف شيء',
          artists: [{ name: 'Artist' }],
        },
        phase: 'failed',
        provider: 'archive',
        attempts: 2,
        sizeBytes: 123456,
        verificationStatus: 'unverified',
        verificationReason: 'truncated_file',
        publishedName: 'song.mp3',
        publishedUri: 'content://media/external/audio/media/42',
      },
      error: validationError({
        status: 'validation_failed',
        reason: 'truncated_file',
        sourceDuration: 180,
        downloadedDuration: 32,
        differencePercentage: 82.2,
        fileReadable: true,
        hasAudioStream: true,
      }),
    });
    expect(report).toContain('job: dl-abc123');
    expect(report).toContain('attempt: 3');
    expect(report).toContain('track: بشوف شيء - Artist');
    expect(report).toContain('stage: failed');
    expect(report).toContain('provider: archive');
    expect(report).toContain('category: DURATION_MISMATCH');
    expect(report).toContain('retryable: no');
    expect(report).toContain('reason: truncated_file');
    expect(report).toContain('duration: expected 180.0s actual 32.0s (difference 82.2%)');
    expect(report).toContain('bytes: 123456');
    expect(report).toContain('published: yes');
    expect(report).toContain('verification: unverified (truncated_file)');
    expect(report).not.toContain('content://');
  });

  it('marks transport failures as retryable and keeps the HTTP status', () => {
    const report = buildDownloadFailureReport({
      record: {
        jobId: 'dl-net',
        phase: 'transfer',
        provider: 'audius',
      },
      error: httpError(503),
    });
    expect(report).toContain('http: 503');
    expect(report).toContain('retryable: yes');
  });

  it('falls back to the persisted error when the rejection object is gone', () => {
    const report = buildDownloadFailureReport({
      record: {
        jobId: 'dl-pub',
        phase: 'failed',
        provider: 'youtube',
        error: 'Could not publish to Music/Sinc',
        failureCategory: 'PUBLICATION_FAILED',
        publishedName: 'song.m4a',
      },
    });
    expect(report).toContain('category: PUBLICATION_FAILED');
    expect(report).toContain('published: yes');
    expect(report).toContain('message: Could not publish to Music/Sinc');
  });

  it('is deterministic for a fixed clock', () => {
    const input = {
      nowMs: Date.UTC(2026, 0, 2, 3, 4, 5),
      record: { jobId: 'dl-x', phase: 'failed' as const },
      error: new Error('socket closed'),
    };
    expect(buildDownloadFailureReport(input)).toBe(buildDownloadFailureReport(input));
    expect(buildDownloadFailureReport(input)).toContain('generated: 2026-01-02T03:04:05.000Z');
  });
});
