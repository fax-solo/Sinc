/**
 * JS-facing yt-dlp resolver. Talks to the native SincYt module (bundled yt-dlp
 * binary + static ffmpeg). Until the Kotlin side is linked, calls surface a
 * clear `YtUnavailableError` so downloads/streaming can degrade gracefully.
 * Mirrors the server's `ytdlp.ts` stream+search rules.
 */
import type { PlaybackSource } from '../../api/music';
import { nativeBridge } from '../native';

export const MIN_FULL_LENGTH_MS = 45_000;

export class YtUnavailableError extends Error {
  constructor() {
    super('The on-device yt-dlp module is not available');
    this.name = 'YtUnavailableError';
  }
}

function mimeForExt(ext: string): string {
  switch (ext) {
    case 'mp3':
      return 'audio/mpeg';
    case 'm4a':
    case 'mp4':
      return 'audio/mp4';
    case 'opus':
    case 'ogg':
      return 'audio/ogg';
    case 'webm':
      return 'audio/webm';
    default:
      return 'application/octet-stream';
  }
}

export function providerForUrl(url: string): string {
  return url.includes('soundcloud.com') ? 'soundcloud' : 'youtube';
}

function ensureYt() {
  if (!nativeBridge.yt.available()) throw new YtUnavailableError();
  return nativeBridge.yt;
}

function abortError(): Error {
  const error = new Error('Playback source resolution was superseded');
  error.name = 'AbortError';
  return error;
}

/**
 * Races a native resolve with the load's signal so skipping settles at once
 * and the player command chain is freed immediately.
 */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

/** Builds the query used for search-based resolution/downloads. */
export function searchQueryFor(artist: string, title: string): string {
  return `${artist} - ${title}`;
}

/** Resolves a concrete media/page url to a stable stream source. */
export async function resolveStream(url: string, signal?: AbortSignal): Promise<PlaybackSource> {
  const yt = ensureYt();
  const stream = await abortable(yt.resolveStream(url), signal);
  if (stream.durationMs > 0 && stream.durationMs < MIN_FULL_LENGTH_MS) {
    throw new Error('This source looks like a short preview; skipping');
  }
  return {
    uri: stream.uri,
    mimeType: mimeForExt(stream.ext),
    quality: 'high',
    provider: providerForUrl(url),
  };
}

/**
 * Finds the best stream for "artist - title", trying SoundCloud first then
 * YouTube, with a plain YouTube top result as the final fallback.
 */
export async function resolveByQuery(
  artist: string,
  title: string,
  durationMs: number | null,
  signal?: AbortSignal
): Promise<PlaybackSource> {
  const yt = ensureYt();
  if (signal?.aborted) throw abortError();
  // The tool is a whole process: a skipped song must not keep one busy.
  const stopLookup = (): void => {
    void yt.cancelResolve?.(artist, title, durationMs).catch(() => undefined);
  };
  signal?.addEventListener('abort', stopLookup, { once: true });
  let url: string | null;
  try {
    url = await abortable(yt.resolveByQuery(artist, title, durationMs), signal);
  } finally {
    signal?.removeEventListener('abort', stopLookup);
  }
  if (!url) throw new Error('No playable source found');
  const stream = await abortable(yt.resolveStream(url), signal);
  if (stream.durationMs > 0 && stream.durationMs < MIN_FULL_LENGTH_MS) {
    throw new Error('Only a short preview was found');
  }
  return {
    uri: stream.uri,
    mimeType: mimeForExt(stream.ext),
    quality: 'high',
    provider: providerForUrl(url),
  };
}
