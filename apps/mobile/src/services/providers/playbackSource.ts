/**
 * Decides where a song streams from. The fast lookup goes first; the bundled
 * tool takes over when it has no certain match, fails, or is slow to answer.
 */
import type { CanonicalTrack } from '@sinc/shared';
import type { PlaybackSource } from '../../api/music';
import { nativeBridge } from '../native';
import { audius } from './audius';
import { resolvePreviewUrl } from './preview';
import { resolveByQuery, resolveStream } from './yt';
import { forgetMatch, NoDirectMatchError, resolveDirect } from './ytmusic';

/** How long the fast lookup gets before the tool starts alongside it. */
const BACKUP_DELAY_MS = 3_500;
const MISS_TTL_MS = 10 * 60 * 1000;
const MAX_MISSES = 200;

/** Songs the fast lookup could not serve recently, by the time it was found. */
const misses = new Map<string, number>();

/** Sends this song to the tool for a while, e.g. after its address failed. */
export function markDirectFailed(trackId: string): void {
  forgetMatch(trackId);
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

/** An Audius song is its own stream: there is nothing to look up. */
function audiusSource(track: CanonicalTrack): PlaybackSource | null {
  const id = track.providerIds.audiusPublicId;
  if (!id || track.providerMetadata?.audiusStreamable !== true) return null;
  return {
    uri: audius.streamUrl(id),
    mimeType: 'audio/mpeg',
    quality: 'high',
    provider: 'audius',
  };
}

async function direct(track: CanonicalTrack, signal?: AbortSignal): Promise<PlaybackSource> {
  if (missedRecently(track.id)) throw new NoDirectMatchError();
  const own = audiusSource(track);
  if (own) return own;
  try {
    return await resolveDirect(track, signal, { videos: nativeBridge.yt.previewOnly });
  } catch (error) {
    if (error instanceof NoDirectMatchError) markDirectFailed(track.id);
    throw error;
  }
}

async function withTool(track: CanonicalTrack, signal: AbortSignal): Promise<PlaybackSource> {
  if (nativeBridge.yt.previewOnly) {
    // The song itself knows its preview; searching by name often misses it.
    const preview = await resolvePreviewUrl(track);
    if (!preview) throw new Error('No playable source found');
    // A short preview must not be remembered in place of the full song.
    return { ...(await resolveStream(preview, signal)), preview: true };
  }
  const videoId = track.providerIds.ytmusic;
  if (videoId) {
    try {
      return await resolveStream(`https://music.youtube.com/watch?v=${videoId}`, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // The video is gone: look for the same song elsewhere.
    }
  }
  return resolveByQuery(
    track.artists[0]?.name ?? '',
    track.title,
    track.durationMs > 0 ? track.durationMs : null,
    signal
  );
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

/**
 * The first of the two routes to deliver wins; the other one is cancelled.
 * [underway] is a quick lookup that already had its head start: it is joined,
 * and the tool starts next to it at once.
 */
export function resolvePlaybackSource(
  track: CanonicalTrack,
  signal?: AbortSignal,
  underway?: Promise<PlaybackSource | null>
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
    const timer = nativeBridge.yt.previewOnly
      ? undefined
      : setTimeout(startTool, underway ? 0 : BACKUP_DELAY_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    const quick = underway
      ? underway.then((source) => source ?? direct(track, fast.signal))
      : direct(track, fast.signal);
    quick.then(
      (source) => settle(() => resolve(source)),
      () => {
        fastFailed = true;
        startTool();
        failWhenBothDid();
      }
    );
  });
}
