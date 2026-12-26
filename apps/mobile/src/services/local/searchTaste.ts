/**
 * What the listener plays, in the shape search needs: their own artists come
 * first when a few typed letters could mean several people.
 */
import type { CanonicalArtist } from '@sinc/shared';
import { buildLibraryPayload } from '../../features/home/libraryPayload';
import { useLibraryStore } from '../library/libraryStore';
import { computeArtistAffinity } from './affinity';
import { buildLocalEvidence } from './homeRecommendations';
import { usePersonalizationStore } from './personalizationStore';
import type { SearchTaste } from './searchEngine';

/** Affinity score of an artist who is played all the time. */
const FULL_TASTE_SCORE = 5;
/** A follow, a favourite or an onboarding pick counts before the first play. */
const FAMILIAR_TASTE = 0.3;
/** Taste hardly changes between two keystrokes, and building it reads the
 *  whole listening history. */
const TASTE_TTL_MS = 60_000;

let cached: { taste: SearchTaste; at: number } | null = null;

export function resetSearchTaste(): void {
  cached = null;
}

/** Undefined when the listener switched personalization off. */
export function searchTaste(nowMs = Date.now()): SearchTaste | undefined {
  if (!usePersonalizationStore.getState().enabled) return undefined;
  if (cached && nowMs - cached.at < TASTE_TTL_MS) return cached.taste;

  const local = buildLocalEvidence(nowMs);
  const levels = new Map<string, number>();
  for (const artist of computeArtistAffinity(buildLibraryPayload().signals, {
    ...local,
    recentTracks: local.recentTracks.slice(0, 20),
  })) {
    if (artist.score <= 0) continue;
    const level = Math.min(1, artist.score / FULL_TASTE_SCORE);
    levels.set(artist.name.toLowerCase(), Math.max(level, artist.familiar ? FAMILIAR_TASTE : 0));
  }

  const artists = new Map<string, CanonicalArtist>();
  const add = (artist: CanonicalArtist | undefined): void => {
    const key = artist?.name.trim().toLowerCase();
    if (artist && key && levels.has(key) && !artists.has(key)) artists.set(key, artist);
  };
  for (const artist of useLibraryStore.getState().followedArtists) add(artist);
  for (const track of local.knownTracks.values()) add(track.artists[0]);

  const taste: SearchTaste = {
    of: (name) => levels.get(name.trim().toLowerCase()) ?? 0,
    artists: [...artists.values()],
  };
  cached = { taste, at: nowMs };
  return taste;
}
