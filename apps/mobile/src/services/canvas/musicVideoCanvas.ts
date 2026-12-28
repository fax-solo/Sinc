/**
 * The song's own music video as its Canvas: a short, silent piece from the
 * middle, unless the user picked a video or a moment. This is not an authorized Canvas (see canvasSources.ts); it comes from
 * YouTube, like the audio, and only from a video on the artist's own channel, or
 * from Apple's catalog when YouTube has none or does not answer. The moving cover
 * of the album is the other kind of Canvas; the settings say which goes first.
 * The phone cuts out the piece once and then plays the file.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { canvasLines, useDisplayPreferences } from '../../features/display/displayPreferences';
import { getDevicePerformance } from '../display/devicePerformance';
import { nativeBridge } from '../native';
import {
  findChannelVideos,
  findOfficialVideos,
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
const SEARCH_RULES = 5;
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

/** The first video of the song that shows something, remembered for next time. */
async function pictureFor(track: CanonicalTrack): Promise<VideoPicture | null> {
  const chosen = canvasChoiceOf(track.id)?.video;
  if (chosen === null) return null;
  if (chosen) {
    if (isMotionCover(chosen)) return motionPicture(chosen, lines());
    if (isAppleVideo(chosen)) return applePicture(chosen);
    const ask = () => pictureOf(chosen, undefined, { patient: true, lines: lines() });
    // Someone picked exactly this one: a new address is worth another wait.
    return ask().catch((error: unknown) => {
      if (error instanceof PictureNotReadyError) return ask();
      throw error;
    });
  }
  const saved = remembered().find(([id]) => id === track.id);
  // Version 4 knew no moving covers, but the videos it found are still right.
  const stillRight = saved?.[3] === 4 && saved[1] !== null && !coverFirst();
  const known = saved?.[3] === rulesNow() || stillRight ? saved : undefined;
  if (known && known[1] === null) {
    if (Date.now() - known[2] < NONE_TTL_MS) return null;
  } else if (known?.[1]) {
    if (isAppleVideo(known[1]) && !isMotionCover(known[1])) return applePicture(known[1]);
    const picture = await (
      isMotionCover(known[1])
        ? motionPicture(known[1], lines())
        : pictureOf(known[1], undefined, { patient: true, lines: lines() })
    ).catch(() => null);
    if (picture) return picture;
  }
  const tried = new Set([known?.[1]]);
  /** The first video its server did not give out yet. */
  let notReady: string | null = null;
  const onYouTube = (search: typeof findOfficialVideos) => async () => {
    for (const videoId of (await search(track)).slice(0, MAX_TRIED)) {
      if (tried.has(videoId)) continue;
      tried.add(videoId);
      const picture = await pictureOf(videoId, undefined, { lines: lines() }).catch(
        (error: unknown) => {
          if (error instanceof PictureNotReadyError) notReady ??= videoId;
          throw error;
        }
      );
      if (picture) return { video: videoId, picture };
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
    const picture = await pictureOf(notReady, undefined, { patient: true, lines: lines() });
    return picture ? { video: notReady, picture } : null;
  };
  let unanswered: unknown = null;
  // Official videos first; the artist's channel is mostly live performances.
  for (const look of [
    ...(coverFirst() ? [onCover] : []),
    onYouTube(findOfficialVideos),
    // Quicker than waiting for a video that is not ready.
    onApple,
    ...(coverFirst() ? [] : [onCover]),
    onceReady,
    onYouTube(findChannelVideos),
  ]) {
    try {
      const found = await look();
      if (!found) continue;
      remember(track.id, found.video);
      return found.picture;
    } catch (error) {
      unanswered = error;
    }
  }
  // Only when everybody answered does "none" mean none.
  if (unanswered) throw unanswered;
  remember(track.id, null);
  return null;
}

/** An Apple preview that no longer plays has to be looked up again. */
function forgetAddress(url: string): void {
  const all = remembered();
  const kept = all.filter(([, video]) => video !== url);
  if (kept.length < all.length) storage.setObject(STORAGE_KEYS.YT_CLIPS, kept);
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

async function makeClip(track: CanonicalTrack, key: string): Promise<MusicVideoClip | null> {
  if (canvasChoiceOf(track.id)?.video === null) return null;
  const canvas = nativeBridge.canvas;
  const onPhone = canvas.available();
  const ready = onPhone ? await canvas.local(key) : null;
  if (ready) return { uri: ready.localUri, sizeBytes: ready.sizeBytes };

  const picture = await pictureFor(track);
  if (!picture) return null;
  const { startMs, endMs } = picture.whole
    ? { startMs: 0, endMs: Math.round(picture.durationSeconds * 1000) }
    : loopWindow(
        picture.durationSeconds,
        useDisplayPreferences.getState().canvasLength,
        canvasChoiceOf(track.id)?.start
      );
  if (onPhone) {
    const file = await canvas
      .clip(picture.url, picture.userAgent, key, startMs, endMs - startMs)
      .catch((error: unknown) => {
        forgetAddress(picture.url);
        throw error;
      });
    return { uri: file.localUri, sizeBytes: file.sizeBytes };
  }
  const piece = await canvas
    .piece?.(picture.url, picture.userAgent, startMs / 1000, (endMs - startMs) / 1000)
    .catch(() => null);
  const part = picture.whole ? '' : `#t=${startMs / 1000},${endMs / 1000}`;
  const clip = piece ?? { uri: picture.url + part };
  streamed.set(key, clip);
  dropOldPieces();
  return clip;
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
  const work = makeClip(track, key).finally(() => inFlight.delete(key));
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

/** The video that was picked is a cover with sound: nothing in it moves. */
export class StillPictureError extends Error {}

/** The video a song shows without a choice of the user, when it is known. */
export function automaticVideo(trackId: string): string | null {
  return remembered().find(([id]) => id === trackId)?.[1] ?? null;
}

/**
 * Switches a song to another video, another moment of it, or (null) back to
 * automatic. Nothing changes when the new clip cannot be made.
 */
export async function chooseCanvas(
  track: CanonicalTrack,
  picked: Pick<CanvasChoice, 'video' | 'title' | 'start' | 'seconds'> | null
): Promise<void> {
  const { set } = useCanvasChoices.getState();
  const before = canvasChoiceOf(track.id);
  const oldKey = canvasStorageKey(track);
  const { page, mini } = before ?? {};
  const framing = { ...(page ? { page } : {}), ...(mini ? { mini } : {}) };
  const next: CanvasChoice = { ...framing, ...picked };
  set(track.id, Object.keys(next).length > 0 ? next : null);
  const key = canvasStorageKey(track);
  if (picked?.video !== null) {
    try {
      const clip = await musicVideoClip(track);
      if (clip) rememberCanvas(key, { uri: clip.uri, provider: 'music video' });
      else if (picked) throw new StillPictureError();
      forgetCanvasFailure(key);
    } catch (error) {
      // Unless something else was picked in the meantime.
      if (canvasChoiceOf(track.id) === next) set(track.id, before ?? null);
      throw error;
    }
  }
  if (key === oldKey) return;
  release(oldKey);
  forgetCanvas(oldKey);
  await nativeBridge.canvas?.remove?.(oldKey).catch(() => undefined);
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
  if (address) forgetAddress(address);
  release(key);
}
