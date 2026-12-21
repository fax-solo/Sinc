/**
 * Shared matching for lyric search results.
 *
 * Lyrics providers return flat lists where several entries can share a title:
 * the original, a remix, a live cut, a cover, or a different artist's song with
 * the same name. This scores a candidate against the canonical track using
 * title similarity, version awareness, every credited artist and duration, so
 * the right recording wins instead of whichever row came first.
 */
import { detectVersion, extractBaseStem, normalizeText, type CanonicalTrack } from '@sinc/shared';

export interface LyricsCandidate {
  title: string;
  artists: string[];
  durationMs?: number;
  albumTitle?: string;
}

function tokensOf(text: string): string[] {
  return normalizeText(text).split(' ').filter(Boolean);
}

/** Jaccard overlap of word tokens. */
function tokenOverlap(a: string, b: string): number {
  const at = tokensOf(a);
  const bt = tokensOf(b);
  if (at.length === 0 || bt.length === 0) return 0;
  const bs = new Set(bt);
  let shared = 0;
  for (const token of new Set(at)) if (bs.has(token)) shared += 1;
  const union = new Set([...at, ...bt]).size;
  return union === 0 ? 0 : shared / union;
}

/** Splits a provider's combined artist string ("A, B & C feat. D"). */
export function splitArtistCredit(value: string): string[] {
  return value
    .split(/\s*(?:,|&|\+|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

const STRONG_VARIANTS = new Set([
  'remix',
  'live',
  'cover',
  'karaoke',
  'instrumental',
  'acoustic',
  'sped up',
  'slowed',
  'mashup',
  'demo',
]);

/**
 * Higher is better; `Number.NEGATIVE_INFINITY` means "definitely not this
 * recording" (different title or a wildly different duration).
 */
export function scoreLyricsCandidate(track: CanonicalTrack, candidate: LyricsCandidate): number {
  const wantedTitle = normalizeText(track.title);
  const candidateTitle = normalizeText(candidate.title);
  if (!wantedTitle || !candidateTitle) return Number.NEGATIVE_INFINITY;

  let score = 0;

  // --- Title -----------------------------------------------------------------
  if (candidateTitle === wantedTitle) {
    score += 50;
  } else {
    const wantedBase = normalizeText(extractBaseStem(track.title));
    const candidateBase = normalizeText(extractBaseStem(candidate.title));
    if (wantedBase && candidateBase && wantedBase === candidateBase) {
      score += 40;
    } else if (candidateTitle.includes(wantedTitle) || wantedTitle.includes(candidateTitle)) {
      score += 22;
    } else {
      const overlap = tokenOverlap(wantedTitle, candidateTitle);
      if (overlap < 0.34) return Number.NEGATIVE_INFINITY;
      score += Math.round(overlap * 25);
    }
  }

  // --- Version (remix / live / cover / ...) -----------------------------------
  const wantedVersion =
    detectVersion(track.title) ?? (track.album?.title ? detectVersion(track.album.title) : null);
  const candidateVersion = detectVersion(candidate.title);
  if (wantedVersion) {
    if (candidateVersion === wantedVersion) score += 25;
    else if (candidateVersion) score -= 40;
    else score -= 10;
  } else if (candidateVersion) {
    score -= STRONG_VARIANTS.has(candidateVersion) ? 30 : 8;
  }

  // --- Artists ---------------------------------------------------------------
  const wantedArtists = track.artists.map((artist) => normalizeText(artist.name)).filter(Boolean);
  const candidateArtists = candidate.artists.map((artist) => normalizeText(artist)).filter(Boolean);
  if (wantedArtists.length > 0 && candidateArtists.length > 0) {
    const exact = wantedArtists.some((wanted) =>
      candidateArtists.some((candidateName) => candidateName === wanted)
    );
    let bestOverlap = 0;
    for (const wanted of wantedArtists) {
      for (const candidateName of candidateArtists) {
        bestOverlap = Math.max(bestOverlap, tokenOverlap(wanted, candidateName));
      }
    }
    if (exact) score += 40;
    else if (bestOverlap >= 0.5) score += 18;
    else if (
      candidateArtists.some((candidateName) =>
        wantedArtists.some(
          (wanted) => candidateName.includes(wanted) || wanted.includes(candidateName)
        )
      )
    ) {
      score += 10;
    } else {
      score -= 35;
    }
  } else if (wantedArtists.length > 0) {
    // No artist metadata: rely on title + duration rather than guessing.
    score -= 5;
  }

  // --- Duration --------------------------------------------------------------
  if (track.durationMs > 0 && candidate.durationMs && candidate.durationMs > 0) {
    const diffSec = Math.abs(track.durationMs - candidate.durationMs) / 1000;
    if (diffSec <= 3) score += 20;
    else if (diffSec <= 8) score += 10;
    else if (diffSec <= 15) score += 0;
    else if (diffSec <= 30) score -= 30;
    else return Number.NEGATIVE_INFINITY; // preview / different recording
  }

  // --- Album -----------------------------------------------------------------
  if (track.album?.title && candidate.albumTitle) {
    const wantedAlbum = normalizeText(track.album.title);
    const candidateAlbum = normalizeText(candidate.albumTitle);
    if (
      wantedAlbum &&
      candidateAlbum &&
      (wantedAlbum === candidateAlbum ||
        wantedAlbum.includes(candidateAlbum) ||
        candidateAlbum.includes(wantedAlbum))
    ) {
      score += 8;
    }
  }

  return score;
}

/** Best candidate above the minimum, or null. */
export function pickBestLyricsCandidate<T>(
  track: CanonicalTrack,
  candidates: readonly T[],
  toCandidate: (value: T) => LyricsCandidate,
  minScore = 40
): T | null {
  let best: T | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const value of candidates) {
    const score = scoreLyricsCandidate(track, toCandidate(value));
    if (score > bestScore) {
      bestScore = score;
      best = value;
    }
  }
  return bestScore >= minScore ? best : null;
}
