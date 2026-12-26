import { describe, expect, it } from 'vitest';
import {
  backoffDelayMs,
  classifyDownloadFailure,
  downloadFailureMessage,
  errorCode,
  httpStatusFromError,
  isCancelledDownloadError,
  isTransientDownloadError,
  isTransientHttpStatus,
  retryAfterMsFromError,
} from './downloadErrors';

function httpError(status: number, message = ''): Error & { code: string } {
  return Object.assign(new Error(message), { code: `HTTP_${status}` });
}

describe('transient failure classification', () => {
  it('retries 408, 425, 429 and 5xx but not definitive 4xx', () => {
    expect(isTransientHttpStatus(429)).toBe(true);
    expect(isTransientHttpStatus(500)).toBe(true);
    expect(isTransientHttpStatus(503)).toBe(true);
    expect(isTransientHttpStatus(404)).toBe(false);
    expect(isTransientHttpStatus(403)).toBe(false);
    expect(httpStatusFromError(new Error('yt-dlp exit 1: HTTP Error 503: Busy'))).toBe(503);
  });

  it('reads the status from the bridge code even with an empty message', () => {
    expect(httpStatusFromError(httpError(429))).toBe(429);
    expect(isTransientDownloadError(httpError(429))).toBe(true);
    expect(isTransientDownloadError(httpError(404))).toBe(false);
  });

  it('treats socket/timeout text as transient and 404 as terminal', () => {
    expect(isTransientDownloadError(new Error('Software caused connection abort'))).toBe(true);
    expect(isTransientDownloadError(new Error('timeout'))).toBe(true);
    expect(isTransientDownloadError(httpError(404, 'Not Found'))).toBe(false);
  });

  it('recognizes cancellation distinctly', () => {
    expect(
      isCancelledDownloadError(Object.assign(new Error(''), { code: 'DOWNLOAD_CANCELLED' }))
    ).toBe(true);
    expect(isCancelledDownloadError(new Error('DOWNLOAD_CANCELLED'))).toBe(true);
    expect(isCancelledDownloadError(new Error('timeout'))).toBe(false);
  });

  it('classifies HTTP failures and disk exhaustion', () => {
    expect(classifyDownloadFailure(httpError(500))).toBe('DOWNLOAD_FAILED');
    expect(classifyDownloadFailure(httpError(404))).toBe('SOURCE_UNAVAILABLE');
    expect(classifyDownloadFailure(httpError(429))).toBe('HTTP_RATE_LIMITED');
    expect(classifyDownloadFailure(new Error('No space left on device'))).toBe('STORAGE_FULL');
    expect(classifyDownloadFailure(new Error('Downloaded file contains no audio stream'))).toBe(
      'NO_AUDIO_STREAM'
    );
  });
});

describe('retry backoff', () => {
  it('honors Retry-After from the native transfer', () => {
    expect(retryAfterMsFromError(new Error('Too Many Requests retry-after=30'))).toBe(30_000);
    expect(backoffDelayMs(0, [2_000, 5_000, 15_000], httpError(429, 'retry-after=30'))).toBe(
      30_000
    );
  });

  it('caps a hostile Retry-After instead of parking the job forever', () => {
    expect(backoffDelayMs(0, [2_000], httpError(429, 'retry-after=86400'))).toBe(5 * 60_000);
  });

  it('applies jitter so parallel jobs do not retry in lockstep', () => {
    const low = backoffDelayMs(1, [2_000, 5_000, 15_000], undefined, () => 0);
    const high = backoffDelayMs(1, [2_000, 5_000, 15_000], undefined, () => 1);
    expect(low).toBe(2_500);
    expect(high).toBe(5_000);
    expect(backoffDelayMs(2, [2_000, 5_000, 15_000], undefined, () => 0.5)).toBe(11_250);
  });
});

describe('failure messages', () => {
  it('explains a strict variant miss without raw exceptions', () => {
    const message = downloadFailureMessage(
      new Error('No downloadable source was found for this track'),
      classifyDownloadFailure(new Error('No downloadable source was found for this track'))
    );
    expect(message).toBe('No matching version was available from the download sources.');
  });

  it('keeps the code-only bridge rejection useful', () => {
    const err = Object.assign(new Error(''), { code: 'HTTP_404' });
    expect(errorCode(err)).toBe('HTTP_404');
    expect(httpStatusFromError(err)).toBe(404);
    expect(downloadFailureMessage(err, classifyDownloadFailure(err))).toBe(
      'The source is no longer available.'
    );
  });
});
