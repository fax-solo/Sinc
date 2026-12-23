/**
 * Candidate evaluation for downloads.
 *
 * The first search result is never downloaded: every usable candidate is
 * inspected, hard-rejected when it cannot be the requested recording, and only
 * then scored. Popularity or a perfect title can never compensate for a wrong
 * artist, a wrong variant or an unlicensed/unusable file.
 *
 * Pure functions so the ranking policy is testable without native code. The
 * native engine has its own gates in SincTrackMatch/SincTrackVariant; the
 * variant rules themselves come from trackVariant.ts (mirrored in Kotlin).
 */
import {
  matchVariantIdentity,
  parseVariantIdentity,
  variantIdentityKey,
  type VariantKind,
} from './trackVariant';
import { permissionAllowsDownload, type DownloadPermission } from './downloadPermission';

export interface DownloadRequestIdentity {
  title: string;
  artist: string;
  durationMs?: number | null;
  album?: string | null;
}

export interface DownloadCandidateIdentity {
  title: string;
  artist?: string | null;
  album?: string | null;
  durationMs?: number | null;
  provider?: string;
  mimeType?: string | null;
  /** Titles of the containing item/album/playlist (context, not identity). */
  itemTitles?: readonly string[];
  /** Higher is a better container/bitrate for the user's quality tier. */
  qualityRank?: number;
  /** Provider reliability 0..1 (Archive 0.7, Jamendo 0.8, Audius 0.6...). */
  reliability?: number;
  /** Explicit download permission for this recording (missing = unknown). */
  permission?: DownloadPermission | null;
  url?: string;
  ref?: unknown;
}

export type CandidateRejection =
  | 'non_audio'
  | 'permission_unknown'
  | 'permission_restricted'
  | 'not_permitted'
  | 'preview_or_sample'
  | 'incomplete_recording'
  | 'duration_unavailable'
  | 'wrong_artist'
  | 'title_mismatch'
  | 'wrong_variant'
  | 'uncertain_variant'
  | 'wrong_duration'
  | 'unrelated_item';

export interface CandidateEvidence {
  titleExact: boolean;
  titleContainment: boolean;
  titleSimilarity: number;
  artistSimilarity: number;
  variantStatus: 'match' | 'mismatch' | 'uncertain';
  variantMissing: VariantKind[];
  variantExtra: VariantKind[];
  durationDeltaMs: number | null;
  /** False when the provider omitted duration metadata. */
  durationKnown: boolean;
}

export interface CandidateEvaluation {
  candidate: DownloadCandidateIdentity;
  accepted: boolean;
  rejection?: CandidateRejection;
  rejectionDetail?: string;
  score: number;
  evidence: CandidateEvidence;
}

const MIN_TITLE_SIMILARITY = 0.6;
const MIN_DURATION_TOLERANCE_MS = 5_000;
const DURATION_TOLERANCE_RATIO = 0.03;
const MIN_FULL_TRACK_MS = 45_000;

function normalize(input: string): string {
  return parseVariantIdentity(input).baseTitle;
}

function tokens(input: string): string[] {
  return normalize(input).split(' ').filter(Boolean);
}

function tokenSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  const intersection = ta.filter((t) => setB.has(t)).length;
  const union = ta.length + tb.length - intersection;
  return union === 0 ? 0 : intersection / union;
}

function compact(input: string): string {
  return normalize(input).replace(/ /g, '');
}

const CREDIT_SEPARATORS = /\s*(?:,|&|\+|\b(?:feat(?:\.|uring)?|ft|duet|versus|vs|x|with)\b)\s*/i;

function artistCredits(artist: string): string[] {
  return artist
    .split(CREDIT_SEPARATORS)
    .map((credit) => credit.trim())
    .filter((credit) => normalize(credit).length > 0);
}

/** Same credit-aware semantics as the native matcher: evidence from any credit. */
export function artistMatches(requestedArtist: string, candidateArtist: string): boolean {
  const check = (credit: string): boolean => {
    const c = compact(credit);
    const u = compact(candidateArtist);
    if (!c || !u) return false;
    if (u.includes(c) || c.includes(u)) return true;
    return tokenSimilarity(credit, candidateArtist) >= 0.5;
  };
  if (check(requestedArtist)) return true;
  return artistCredits(requestedArtist).some(check);
}

function artistSimilarity(requestedArtist: string, candidateArtist: string): number {
  const best = (credit: string): number => {
    const c = compact(credit);
    const u = compact(candidateArtist);
    if (!c || !u) return 0;
    if (c === u) return 1;
    if (u.includes(c) || c.includes(u)) return 0.75;
    return tokenSimilarity(credit, candidateArtist);
  };
  return Math.max(best(requestedArtist), ...artistCredits(requestedArtist).map(best), 0);
}

const PREVIEW_PATTERN = /\b(preview|sample|snippet|teaser|clip|demo\s+reel)\b|_64kb|64kbps/i;

/**
 * Cross-script artist names are a transliteration, not necessarily a different
 * artist ("وينجى" vs "Wingii"). Only this case may use the near-exact duration
 * escape; a same-script unlabeled cover must never pass on title alone.
 */
function differentScripts(a: string, b: string): boolean {
  const hasArabic = (value: string) => /[\u0600-\u06FF]/.test(value);
  const hasLatin = (value: string) => /[A-Za-z]/.test(value);
  const arabicA = hasArabic(a);
  const arabicB = hasArabic(b);
  const latinA = hasLatin(a);
  const latinB = hasLatin(b);
  return (arabicA && latinB && !latinA) || (arabicB && latinA && !latinB);
}

function durationToleranceMs(expectedMs: number): number {
  return Math.max(MIN_DURATION_TOLERANCE_MS, expectedMs * DURATION_TOLERANCE_RATIO);
}

/**
 * Evaluates one candidate against the request. Hard gates run first; the score
 * is only meaningful for accepted candidates.
 */
export function evaluateDownloadCandidate(
  request: DownloadRequestIdentity,
  candidate: DownloadCandidateIdentity
): CandidateEvaluation {
  const requested = parseVariantIdentity(request.title);
  const candidateIdentity = parseVariantIdentity(candidate.title);
  const expectedMs = request.durationMs && request.durationMs > 0 ? request.durationMs : null;
  const actualMs = candidate.durationMs && candidate.durationMs > 0 ? candidate.durationMs : 0;
  const qNorm = requested.baseTitle;
  const rNorm = candidateIdentity.baseTitle;
  const qTitle = normalize(request.title);
  const rTitle = normalize(candidate.title);
  const titleExact = qTitle.length > 0 && qTitle === rTitle;
  const titleContainment =
    qTitle.length > 0 && rTitle.length > 0 && (rTitle.includes(qTitle) || qTitle.includes(rTitle));
  const similarity = tokenSimilarity(request.title, candidate.title);
  const variant = matchVariantIdentity(request.title, candidate.title);
  const artistSim = request.artist ? artistSimilarity(request.artist, candidate.artist ?? '') : 1;
  const durationDeltaMs =
    expectedMs != null && actualMs > 0 ? Math.abs(actualMs - expectedMs) : null;

  const evidence: CandidateEvidence = {
    titleExact,
    titleContainment,
    titleSimilarity: similarity,
    artistSimilarity: artistSim,
    variantStatus: variant.status,
    variantMissing: variant.missing ?? [],
    variantExtra: variant.extra ?? [],
    durationDeltaMs,
    durationKnown: actualMs > 0,
  };

  const reject = (
    rejection: CandidateRejection,
    rejectionDetail?: string
  ): CandidateEvaluation => ({
    candidate,
    accepted: false,
    rejection,
    rejectionDetail,
    score: 0,
    evidence,
  });

  // --- hard gates ---------------------------------------------------------
  const mime = (candidate.mimeType ?? '').toLowerCase().split(';')[0].trim();
  if (mime && !mime.startsWith('audio/') && mime !== 'application/ogg') {
    return reject('non_audio', `provider MIME ${mime} is not audio`);
  }
  const permission = candidate.permission ?? null;
  if (!permissionAllowsDownload(permission)) {
    if (permission?.state === 'not_permitted') {
      return reject('not_permitted', permission.reason ?? 'download not permitted');
    }
    if (permission?.state === 'verified_restricted') {
      return reject('permission_restricted', permission.reason ?? 'license restricts reuse');
    }
    return reject('permission_unknown', permission?.reason ?? 'no download permission metadata');
  }
  if (PREVIEW_PATTERN.test(candidate.title)) {
    return reject('preview_or_sample', 'candidate looks like a preview/sample');
  }
  if (
    actualMs > 0 &&
    actualMs < MIN_FULL_TRACK_MS &&
    (!expectedMs || expectedMs >= MIN_FULL_TRACK_MS)
  ) {
    return reject('incomplete_recording', `only ${Math.round(actualMs / 1000)}s of audio`);
  }
  if (expectedMs != null && actualMs > 0 && actualMs < expectedMs * 0.5) {
    return reject('incomplete_recording', 'less than half of the expected duration');
  }

  if (qNorm && rNorm) {
    const titleOk =
      titleExact || titleContainment || similarity >= MIN_TITLE_SIMILARITY || qNorm === rNorm;
    if (!titleOk) return reject('title_mismatch');
  }

  if (variant.status === 'mismatch') {
    return reject('wrong_variant', variant.reason ?? 'different version');
  }
  if (variant.status === 'uncertain') {
    return reject('uncertain_variant', variant.reason ?? 'variant metadata is insufficient');
  }

  // Featured-artist credits in the candidate title must not contradict the
  // request when the candidate is otherwise a different song.
  if (request.artist && !artistMatches(request.artist, candidate.artist ?? '')) {
    const nearExact =
      (titleExact || titleContainment) &&
      expectedMs != null &&
      actualMs > 0 &&
      actualMs / expectedMs >= 0.94 &&
      actualMs / expectedMs <= 1.07 &&
      differentScripts(request.artist, candidate.artist ?? '');
    if (!nearExact) return reject('wrong_artist');
  }

  if (expectedMs != null && actualMs > 0) {
    if (Math.abs(actualMs - expectedMs) > durationToleranceMs(expectedMs)) {
      return reject('wrong_duration');
    }
  } else if (expectedMs != null && actualMs <= 0) {
    // A provider that omits duration is not rejected outright, but it must be
    // corroborated by an exact title and real artist evidence; otherwise the
    // only identity signal would be a fuzzy title.
    const corroborated =
      titleExact && request.artist
        ? artistMatches(request.artist, candidate.artist ?? '')
        : titleExact;
    if (!corroborated) {
      return reject('duration_unavailable', 'provider did not report a duration');
    }
  }

  // --- scoring (only after every gate) ------------------------------------
  let score = 0;
  score += titleExact ? 100 : titleContainment ? 82 : Math.round(similarity * 75);
  score += variant.status === 'match' ? 20 : 0;
  score += variantIdentityKey(request.title) === variantIdentityKey(candidate.title) ? 10 : 0;
  score += Math.round(artistSim * 25);
  score +=
    durationDeltaMs == null
      ? expectedMs != null
        ? -15 // missing duration reduces confidence but does not zero the candidate
        : 0
      : Math.max(0, 20 - Math.round((durationDeltaMs / Math.max(1, expectedMs ?? 1)) * 100));
  score += Math.round((candidate.reliability ?? 0.5) * 10);
  score += Math.max(0, candidate.qualityRank ?? 0);
  score += permissionAllowsDownload(permission) ? 5 : 0;
  if (candidate.album && request.album) {
    score += tokenSimilarity(candidate.album, request.album) >= 0.5 ? 8 : 0;
  }

  return { candidate, accepted: true, score, evidence };
}

/** All accepted candidates, best first. Never falls back to a rejected one. */
export function rankDownloadCandidates(
  request: DownloadRequestIdentity,
  candidates: readonly DownloadCandidateIdentity[]
): CandidateEvaluation[] {
  return candidates
    .map((candidate) => evaluateDownloadCandidate(request, candidate))
    .filter((evaluation) => evaluation.accepted)
    .sort((a, b) => b.score - a.score);
}
