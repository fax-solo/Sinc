/**
 * Decides where a song streams from. The fast lookup goes first; the bundled
 * tool takes over when it has no certain match, fails, or is slow to answer.
 */
import type { CanonicalTrack } from '@sinc/shared';
import type { PlaybackSource } from '../../api/music';
import { nativeBridge } from '../native';
import { resolveByQuery } from './yt';
import { NoDirectMatchError, resolveDirect } from './ytmusic';

/** How long the fast lookup gets before the tool starts alongside it. */
const BACKUP_DELAY_MS = 3_500;
const MISS_TTL_MS = 10 * 60 * 1000;
const MAX_MISSES = 200;

/** Songs the fast lookup could not serve recently, by the time it was found. */
const misses = new Map<string, number>();

/** Sends this song to the tool for a while, e.g. after its address failed. */
export function markDirectFailed(trackId: string): void {
  misses.delete(trackId);
  misses.set(trackId, Date.now());
  const oldest = misses.keys().next().value;
  if (misses.size > MAX_MISSES && oldest !== undefined) misses.delete(oldest);
}

export function clearDirectMisses(): void {
  misses.clear();
}

function missedRecently(trackId: string): boolean {
  const at = misses.get(trackId);
  return at !== undefined && Date.now() - at < MISS_TTL_MS;
}

async function direct(track: CanonicalTrack, signal?: AbortSignal): Promise<PlaybackSource> {
  if (missedRecently(track.id)) throw new NoDirectMatchError();
  try {
    return await resolveDirect(track, signal);
  } catch (error) {
    if (error instanceof NoDirectMatchError) markDirectFailed(track.id);
    throw error;
  }
}

async function withTool(track: CanonicalTrack, signal: AbortSignal): Promise<PlaybackSource> {
  const source = await resolveByQuery(
    track.artists[0]?.name ?? '',
    track.title,
    track.durationMs > 0 ? track.durationMs : null,
    signal
  );
  // A short preview must not be remembered in place of the full song.
  return nativeBridge.yt.previewOnly ? { ...source, preview: true } : source;
}

function abortError(): Error {
  const error = new Error('Playback source resolution was superseded');
  error.name = 'AbortError';
  return error;
}

/** Fast lookup only: cheap enough for songs that may never be played. */
export function resolveSpeculatively(
  track: CanonicalTrack,
  signal?: AbortSignal
): Promise<PlaybackSource> {
  return direct(track, signal);
}

/** The first of the two routes to deliver wins; the other one is cancelled. */
export function resolvePlaybackSource(
  track: CanonicalTrack,
  signal?: AbortSignal
): Promise<PlaybackSource> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise<PlaybackSource>((resolve, reject) => {
    const fast = new AbortController();
    const tool = new AbortController();
    let settled = false;
    let fastFailed = false;
    let toolStarted = false;
    let toolError: unknown = null;

    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      finish();
      fast.abort();
      tool.abort();
    };
    const onAbort = (): void => settle(() => reject(abortError()));
    const failWhenBothDid = (): void => {
      if (fastFailed && toolError) settle(() => reject(toolError));
    };
    const startTool = (): void => {
      if (settled || toolStarted) return;
      toolStarted = true;
      withTool(track, tool.signal).then(
        (source) => settle(() => resolve(source)),
        (error: unknown) => {
          toolError = error ?? new Error('No playable source found');
          failWhenBothDid();
        }
      );
    };

    // A preview is quick to find and would always beat a slow full song.
    const timer = nativeBridge.yt.previewOnly ? undefined : setTimeout(startTool, BACKUP_DELAY_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    direct(track, fast.signal).then(
      (source) => settle(() => resolve(source)),
      () => {
        fastFailed = true;
        startTool();
        failWhenBothDid();
      }
    );
  });
}
