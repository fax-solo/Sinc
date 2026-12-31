/**
 * The song's own music video as its Canvas: a short, silent piece from the
 * middle, unless the user picked a video or a moment. This is not an authorized
 * Canvas (see canvasSources.ts); it comes from YouTube, like the audio, and unasked
 * only from the official music video, or from Apple's catalog when YouTube has
 * none or does not answer. The moving cover
 * of the album is the other kind of Canvas; the settings say which goes first.
 * The phone cuts out the piece once and then plays the file.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { canvasLines, useDisplayPreferences } from '../../features/display/displayPreferences';
import { getDevicePerformance } from '../display/devicePerformance';
import { nativeBridge } from '../native';
import {
  findMusicClips,
  forgetPicture,
  pictureOf,
  PictureNotReadyError,
  type VideoPicture,
} from '../providers/ytmusic';
import { findMotionCover, isMotionCover, motionPicture } from './motionCover';
import { applePicture, findAppleVideo, isAppleVideo } from './appleVideo';
import { forgetAllCanvases, forgetCanvas, rememberCanvas } from './canvasMemory';
import { canvasChoiceOf, useCanvasChoices, type CanvasChoice } from './canvasChoices';
import { forgetCanvasFailure } from './canvasFailureCache';
import { canvasStorageKey } from './canvasIdentity';

/** Past the intro, usually around the first chorus. */
export const LOOP_FROM = 0.35;
/** Videos do appear later, so "there is none" is not forever. */
const NONE_TTL_MS = 2 * 24 * 60 * 60 * 1000;
/** Raise this when what was found before deserves another look. */
const SEARCH_RULES = 6;
const MAX_REMEMBERED = 500;
/** Videos of one search tried before moving on. */
const MAX_TRIED = 4;

export interface MusicVideoClip {
  uri: string;
  sizeBytes?: number;
}

const coverFirst = () => useDisplayPreferences.getState().canvasFirst === 'cover';
/** What was found with the cover first says nothing about the other order. */
const rulesNow = () => (coverFirst() ? -SEARCH_RULES : SEARCH_RULES);

/** The video is a YouTube id or the address of something from Apple. */
type Remembered = [trackId: string, videoId: string | null, at: number, rules?: number];

function remembered(): Remembered[] {
  const saved = storage.getObject<Remembered[]>(STORAGE_KEYS.YT_CLIPS);
  return Array.isArray(saved) ? saved : [];
}

function remember(trackId: string, videoId: string | null): void {
  const rest = remembered().filter(([id]) => id !== trackId);
  storage.setObject(
    STORAGE_KEYS.YT_CLIPS,
    [...rest, [trackId, videoId, Date.now(), rulesNow()]].slice(-MAX_REMEMBERED)
  );
}

const lines = () =>
  canvasLines(useDisplayPreferences.getState().canvasQuality, getDevicePerformance());

/** Lets a song without a video be looked up again right away. */
export function forgetNothingFound(trackId: string): void {
  storage.setObject(
    STORAGE_KEYS.YT_CLIPS,
    remembered().filter(([id, video]) => id !== trackId || video !== null)
  );
}

/** The video somebody picked. It gets the time it needs, whatever it shows. */
async function chosenPicture(chosen: string, signal?: AbortSignal): Promise<VideoPicture> {
  if (isMotionCover(chosen)) return motionPicture(chosen, lines());
  if (isAppleVideo(chosen)) return applePicture(chosen);
  const picture = await pictureOf(chosen, signal, { patience: 'long', lines: lines(), any: true });
  if (!picture) throw new VideoUnavailableError();
  return picture;
}

/**
 * The official video of the song or its moving cover, remembered for next time.
 * `anew` forgets what was found before.
 */
async function automaticPicture(track: CanonicalTrack, anew = false): Promise<VideoPicture | null> {
  const saved = remembered().find(([id]) => id === track.id);
  // Earlier versions took lyric videos for official ones; Apple has none of those.
  const stillRight = Boolean(saved?.[3] && saved[1] && isAppleVideo(saved[1])) && !coverFirst();
  const known = !anew && (saved?.[3] === rulesNow() || stillRight) ? saved : undefined;
  if (known && known[1] === null) {
    if (Date.now() - known[2] < NONE_TTL_MS) return null;
  } else if (known?.[1]) {
    if (isAppleVideo(known[1]) && !isMotionCover(known[1])) return applePicture(known[1]);
    const picture = await (
      isMotionCover(known[1])
        ? motionPicture(known[1], lines())
        : pictureOf(known[1], undefined, { patience: 'patient', lines: lines() })
    ).catch(() => null);
    if (picture) return picture;
  }
  const tried = new Set([known?.[1]]);
  /** The first video its server did not give out yet. */
  let notReady: string | null = null;
  const onYouTube = async () => {
    for (const videoId of (await findMusicClips(track)).slice(0, MAX_TRIED)) {
      if (tried.has(videoId)) continue;
      tried.add(videoId);
      try {
        const picture = await pictureOf(videoId, undefined, { lines: lines(), clipOf: track });
        if (picture) return { video: videoId, picture };
      } catch (error) {
        if (anew || !(error instanceof PictureNotReadyError)) throw error;
        notReady ??= videoId;
      }
    }
    return null;
  };
  const onApple = async () => {
    const url = await findAppleVideo(track);
    return url ? { video: url, picture: applePicture(url) } : null;
  };
  const onCover = async () => {
    const cover = await findMotionCover(track);
    return cover ? { video: cover, picture: await motionPicture(cover, lines()) } : null;
  };
  const onceReady = async () => {
    if (!notReady) return null;
    const picture = await pictureOf(notReady, undefined, {
      patience: 'patient',
      lines: lines(),
    });
    return picture ? { video: notReady, picture } : null;
  };
  let unanswered: unknown = null;
  for (const look of [
    ...(coverFirst() ? [onCover] : []),
    onYouTube,
    // Quicker than waiting for a video that is not ready.
    onApple,
    onceReady,
    ...(coverFirst() ? [] : [onCover]),
  ]) {
    try {
      const found = await look();
      if (!found) continue;
      remember(track.id, found.video);
      return found.picture;
    } catch (error) {
      // The Canvas there is may be the right one: only a real answer replaces it.
      if (anew && look === onYouTube) throw error;
      unanswered = error;
    }
  }
  // Only when everybody answered does "none" mean none.
  if (unanswered) throw unanswered;
  remember(track.id, null);
  return null;
}

/** An address that no longer plays has to be looked up again. */
async function forgetAddress(url: string): Promise<void> {
  const all = remembered();
  const kept = all.filter(([, video]) => video !== url);
  if (kept.length < all.length) storage.setObject(STORAGE_KEYS.YT_CLIPS, kept);
  await forgetPicture(url);
}

export function loopWindow(
  durationSeconds: number,
  loopSeconds: number,
  startSeconds = durationSeconds * LOOP_FROM
): { startMs: number; endMs: number } {
  const total = durationSeconds * 1000;
  const loopMs = loopSeconds * 1000;
  const startMs = Math.round(Math.max(0, Math.min(startSeconds * 1000, total - loopMs)));
  return { startMs, endMs: Math.round(Math.min(total, startMs + loopMs)) };
}

/** The browser keeps the piece in memory, or repeats a part of the online video. */
const streamed = new Map<string, MusicVideoClip>();
const inFlight = new Map<string, Promise<MusicVideoClip | null>>();

const MAX_PIECES = 30;

function release(key: string): void {
  const uri = streamed.get(key)?.uri;
  streamed.delete(key);
  if (uri?.startsWith('blob:')) URL.revokeObjectURL(uri.split('#')[0] ?? '');
}

function dropOldPieces(): void {
  const oldest = streamed.keys().next().value;
  if (streamed.size <= MAX_PIECES || oldest === undefined) return;
  release(oldest);
  forgetCanvas(oldest);
}

async function storedClip(key: string): Promise<MusicVideoClip | null> {
  const canvas = nativeBridge.canvas;
  const file = canvas.available() ? await canvas.local(key) : null;
  return file ? { uri: file.localUri, sizeBytes: file.sizeBytes } : null;
}

async function cutClip(
  picture: VideoPicture,
  key: string,
  startSeconds?: number
): Promise<MusicVideoClip> {
  const canvas = nativeBridge.canvas;
  const { startMs, endMs } = picture.whole
    ? { startMs: 0, endMs: Math.round(picture.durationSeconds * 1000) }
    : loopWindow(
        picture.durationSeconds,
        useDisplayPreferences.getState().canvasLength,
        startSeconds
      );
  if (canvas.available()) {
    const file = await canvas.clip(picture.url, picture.userAgent, key, startMs, endMs - startMs);
    return { uri: file.localUri, sizeBytes: file.sizeBytes };
  }
  const piece = await canvas
    .piece?.(picture.url, picture.userAgent, startMs / 1000, (endMs - startMs) / 1000)
    .catch(() => null);
  const part = picture.whole ? '' : `#t=${startMs / 1000},${endMs / 1000}`;
  const clip = piece ?? { uri: picture.url + part };
  release(key);
  streamed.set(key, clip);
  dropOldPieces();
  return clip;
}

async function makeClip(
  track: CanonicalTrack,
  key: string,
  choice: CanvasChoice | undefined,
  signal?: AbortSignal
): Promise<MusicVideoClip | null> {
  if (choice?.video === null) return null;
  const ready = await storedClip(key);
  if (ready) return ready;
  const chosen = choice?.video;
  const attempt = async () => {
    const picture = chosen ? await chosenPicture(chosen, signal) : await automaticPicture(track);
    if (!picture) return null;
    return cutClip(picture, key, choice?.start).catch(async (error: unknown) => {
      await forgetAddress(picture.url);
      throw new ClipFailedError(error);
    });
  };
  return attempt().catch((error: unknown) => {
    // Now and then an address dies early: a new one usually works.
    if (!chosen || !(error instanceof ClipFailedError) || signal?.aborted) throw error;
    return attempt();
  });
}

/**
 * Null when the song has no official video. Throws when nobody could tell
 * (offline, YouTube refused): worth another try later. Pages asking for the same
 * song at once share the work.
 */
export function musicVideoClip(track: CanonicalTrack): Promise<MusicVideoClip | null> {
  const key = canvasStorageKey(track);
  const done = streamed.get(key);
  if (done) return Promise.resolve(done);
  const running = inFlight.get(key);
  if (running) return running;
  const work = makeClip(track, key, canvasChoiceOf(track.id)).finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/** Already asked for, or found before: no reason to hold back. */
export function musicVideoUnderway(track: CanonicalTrack): boolean {
  const key = canvasStorageKey(track);
  return (
    Boolean(canvasChoiceOf(track.id)?.video) ||
    streamed.has(key) ||
    inFlight.has(key) ||
    remembered().some(([id, videoId]) => id === track.id && videoId !== null)
  );
}

/** YouTube does not play this video in other apps, or it is gone. */
export class VideoUnavailableError extends Error {}

/** The video was found, but its piece could not be cut out. */
class ClipFailedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'The clip failed');
  }
}

/** The video a song shows without a choice of the user, when it is known. */
export function automaticVideo(trackId: string): string | null {
  return remembered().find(([id]) => id === trackId)?.[1] ?? null;
}

type Picked = Pick<CanvasChoice, 'video' | 'title' | 'start' | 'seconds'> | null;

/** The latest change of each song that is still being made. */
const changing = new Map<string, AbortController>();

/** The choice with the framing of now, which may move while a clip is made. */
function choiceWith(trackId: string, picked: Picked): CanvasChoice | undefined {
  const { page, mini } = canvasChoiceOf(trackId) ?? {};
  const next = { ...(page ? { page } : {}), ...(mini ? { mini } : {}), ...picked };
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * Looks for the official video anew and replaces the clip if it is another one.
 * True when something changed.
 */
async function renewAutomatic(track: CanonicalTrack, signal?: AbortSignal): Promise<boolean> {
  const key = canvasStorageKey(track, undefined);
  const before = automaticVideo(track.id);
  const stored = await storedClip(key);
  const picture = await automaticPicture(track, true);
  if (signal?.aborted) return false;
  const same = before !== null && automaticVideo(track.id) === before;
  if (picture && same && (stored || streamed.has(key))) return false;
  if (!picture && !stored && !streamed.has(key)) return false;
  await nativeBridge.canvas?.remove?.(key).catch(() => undefined);
  release(key);
  forgetCanvas(key);
  if (!picture) return true;
  const clip = await cutClip(picture, key);
  // The file has the name of the one before; pages have to see that it is new.
  const uri = clip.uri.startsWith('file:') ? `${clip.uri}#${Date.now()}` : clip.uri;
  rememberCanvas(key, { uri, provider: 'music video' });
  forgetCanvasFailure(key);
  return true;
}

/** Songs looked at since the app started. */
const lookedAt = new Set<string>();

/**
 * A clip from before the rules got stricter may be a lyric video. Checked once,
 * when the song plays. True when the song has another Canvas now.
 */
export async function renewOldPick(track: CanonicalTrack): Promise<boolean> {
  const saved = remembered().find(([id]) => id === track.id);
  if (!saved?.[1] || isAppleVideo(saved[1])) return false;
  if (Math.abs(saved[3] ?? 0) >= SEARCH_RULES || canvasChoiceOf(track.id)?.video !== undefined) {
    return false;
  }
  if (lookedAt.has(track.id) || changing.has(track.id)) return false;
  lookedAt.add(track.id);
  return renewAutomatic(track).catch(() => {
    lookedAt.delete(track.id);
    return false;
  });
}

/**
 * Switches a song to another video, another moment of it, or (null) back to
 * automatic. The old Canvas stays on until the new clip is there, and for good
 * when it cannot be made. False when something else was picked in the meantime.
 */
export async function chooseCanvas(track: CanonicalTrack, picked: Picked): Promise<boolean> {
  changing.get(track.id)?.abort();
  const control = new AbortController();
  changing.set(track.id, control);
  const { signal } = control;
  const oldKey = canvasStorageKey(track);
  const next = choiceWith(track.id, picked);
  const key = canvasStorageKey(track, next);
  try {
    if (!picked && canvasChoiceOf(track.id)?.video === undefined) {
      await renewAutomatic(track, signal);
      return !signal.aborted;
    }
    if (picked?.video !== null) {
      const clip = await makeClip(track, key, next, signal);
      if (signal.aborted) return false;
      if (clip) {
        rememberCanvas(key, { uri: clip.uri, provider: 'music video' });
        forgetCanvasFailure(key);
      }
    }
  } catch (error) {
    if (signal.aborted) return false;
    throw error;
  } finally {
    if (changing.get(track.id) === control) changing.delete(track.id);
  }
  useCanvasChoices.getState().set(track.id, choiceWith(track.id, picked) ?? null);
  if (key === oldKey) return true;
  release(oldKey);
  forgetCanvas(oldKey);
  await nativeBridge.canvas?.remove?.(oldKey).catch(() => undefined);
  return true;
}

/** The same, stored with the download instead of only for a while. */
export async function keepMusicVideoClip(track: CanonicalTrack): Promise<MusicVideoClip | null> {
  // A build without video storage has nowhere to keep it.
  if (!nativeBridge.canvas?.available() || !(await musicVideoClip(track))) return null;
  const file = await nativeBridge.canvas.keep(canvasStorageKey(track));
  if (!file) throw new Error('The clip could not be saved');
  return { uri: file.localUri, sizeBytes: file.sizeBytes };
}

/**
 * After another quality was chosen: every page gets its Canvas anew. The ones
 * saved with a download stay as they are, so that they keep working offline.
 */
export async function renewClips(): Promise<void> {
  await nativeBridge.canvas?.clearRecent?.().catch(() => undefined);
  for (const key of [...streamed.keys()]) release(key);
  forgetAllCanvases();
}

/** An online address stops working after some hours: get a new one next time. */
export function forgetStreamedClip(key: string): void {
  const address = streamed.get(key)?.uri.split('#')[0];
  if (address) void forgetAddress(address);
  release(key);
}
