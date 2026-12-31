/**
 * Canvas identity.
 *
 * A Canvas is a video for ONE recording, so every lookup, cache file and
 * authorization entry is keyed by the exact track id plus the structured
 * variant identity. Title-only keys are deliberately impossible here: a remix
 * must never inherit the original's visual, and an artist with two songs of
 * the same name must not share one clip.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { variantIdentityKey } from '../library/trackVariant';
import { canvasChoiceOf, type CanvasChoice } from './canvasChoices';

/** Stable, human-readable fingerprint of the exact recording. */
export function canvasTrackFingerprint(track: Pick<CanonicalTrack, 'id' | 'title'>): string {
  return `${track.id}::${variantIdentityKey(track.title)}`;
}

function shortHash(input: string): string {
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36).padStart(6, '0');
}

/**
 * Filename-safe storage key. The readable prefix is only for debugging; the
 * hash of the full fingerprint is what makes it collision-resistant. A video the
 * user picked gets a key of its own, so that pages notice the change and the old
 * clip stays until the new one is ready.
 */
export function canvasStorageKey(
  track: Pick<CanonicalTrack, 'id' | 'title'>,
  choice: CanvasChoice | undefined = canvasChoiceOf(track.id)
): string {
  const fingerprint = canvasTrackFingerprint(track);
  const prefix = track.id
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const { video, start } = choice ?? {};
  const chosen = video ? `-${shortHash(`${video}@${start ?? ''}`)}` : '';
  return `${prefix || 'track'}-${shortHash(fingerprint)}${chosen}`;
}

/** True when two tracks describe the same recording (and may share a Canvas). */
export function sameCanvasRecording(
  a: Pick<CanonicalTrack, 'id' | 'title'>,
  b: Pick<CanonicalTrack, 'id' | 'title'>
): boolean {
  return canvasTrackFingerprint(a) === canvasTrackFingerprint(b);
}
