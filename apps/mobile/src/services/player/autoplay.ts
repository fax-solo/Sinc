/**
 * Similar songs for when the queue runs out, so music does not stop after an
 * album or a single song.
 */
import { normalizeText, type CanonicalTrack } from '@sinc/shared';
import { buildLibraryPayload } from '../../features/home/libraryPayload';
import { useProfileStore } from '../../features/profile/profileStore';
import { isDeviceOnline } from '../library/downloadsStore';
import { blacklistedTrackIds } from '../local/affinity';
import { deezer } from '../providers/deezer';

const BATCH_SIZE = 20;
/** A slow answer must not hold back the player's other commands. */
const LOOKUP_TIMEOUT_MS = 6_000;

function songKey(track: CanonicalTrack): string {
  return `${normalizeText(track.title)}|${normalizeText(track.artists[0]?.name ?? '')}`;
}

async function lookUp(seed: CanonicalTrack, queue: CanonicalTrack[]): Promise<CanonicalTrack[]> {
  const artist = seed.artists[0]?.name;
  if (!artist || !(await isDeviceOnline())) return [];
  const similar = await deezer.artistRadio(artist);
  // Small artists have no radio of their own.
  const found = similar.length > 0 ? similar : await deezer.artistTopTracks(artist, BATCH_SIZE);

  const { signals } = buildLibraryPayload();
  const blocked = blacklistedTrackIds(signals);
  const hiddenArtists = new Set(
    (signals?.hiddenArtistNames ?? []).map((name) => name.toLowerCase())
  );
  const seen = new Set(queue.map(songKey));
  return found
    .filter((track) => {
      const key = songKey(track);
      if (seen.has(key) || blocked.has(track.id)) return false;
      if (track.artists.some((entry) => hiddenArtists.has(entry.name.toLowerCase()))) return false;
      seen.add(key);
      return true;
    })
    .slice(0, BATCH_SIZE);
}

/** Never rejects: without an answer the queue simply ends, as it always did. */
export async function similarSongsFor(
  seed: CanonicalTrack,
  queue: CanonicalTrack[]
): Promise<CanonicalTrack[]> {
  if (!useProfileStore.getState().autoplaySimilar) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CanonicalTrack[]>((resolve) => {
    timer = setTimeout(() => resolve([]), LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookUp(seed, queue).catch(() => []), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
