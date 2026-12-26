/**
 * Cross-entity Top Result selection.
 *
 * Category scores are not comparable as raw numbers: an exact track title and
 * an exact artist name both mean "perfect match" but the track scale reaches
 * several hundred while the artist scale stops near one hundred. Each category
 * leader is therefore normalized by that category's own excellence reference
 * and clamped to 0..1 *before* candidates are compared. Intent priors are
 * applied on top of the clamped value; the reported confidence is clamped
 * again so it always stays in range.
 */
import type { SearchIntent } from './queryPlan.js';

export type TopResultEntityType = 'track' | 'artist' | 'album' | 'playlist';

export interface TopResultCandidate {
  type: TopResultEntityType;
  id: string;
  title: string;
  subtitle?: string;
  /** Raw score from this category's own ranking (not comparable across types). */
  score: number;
  /**
   * 0..1 worldwide popularity (or the listener's own taste). When known, it
   * decides between equally good name matches: "bad b" is Bad Bunny.
   */
  prominence?: number;
  /** 0..1 name match, when the category's raw score does not express it. */
  relevance?: number;
}

export interface TopResult {
  type: TopResultEntityType;
  id: string;
  title: string;
  subtitle?: string;
  /** 0..1 comparable confidence after normalization and intent prior. */
  confidence: number;
}

/**
 * A score at or above this is a perfect match for its category. The track
 * reference is the exact-title tier (130): a perfect *name* match. Title plus
 * artist matches score higher and simply clamp at 1.
 */
const CATEGORY_EXCELLENCE: Record<TopResultEntityType, number> = {
  track: 130,
  artist: 100,
  album: 100,
  playlist: 120,
};

const MIN_CONFIDENCE = 0.55;
const LEAD_RATIO = 1.12;

function intentPrior(type: TopResultEntityType, intent: SearchIntent | undefined): number {
  if (!intent || intent === 'mixed' || intent === 'identifier') return 0;
  const matches =
    (intent === 'track' && type === 'track') ||
    (intent === 'artist' && type === 'artist') ||
    (intent === 'album' && type === 'album') ||
    (intent === 'playlist' && type === 'playlist');
  return matches ? 0.08 : -0.04;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Picks one top result across entity types, or null when the leader is not
 * confident enough or is too close to the runner-up. Deterministic: equal
 * adjusted confidences only fall back to raw score within the same entity
 * type, never across types (a huge track score must not overpower an exact
 * artist or album match).
 */
export function selectTopResult(
  candidates: TopResultCandidate[],
  intent?: SearchIntent
): TopResult | null {
  const scored = candidates
    .filter((candidate) => candidate.score > 0 && candidate.id)
    .map((candidate) => {
      const match = clamp01(
        candidate.relevance ?? candidate.score / CATEGORY_EXCELLENCE[candidate.type]
      );
      const normalized =
        candidate.prominence === undefined
          ? match
          : 0.5 * match + 0.5 * clamp01(candidate.prominence);
      return {
        ...candidate,
        normalized,
        adjusted: normalized + intentPrior(candidate.type, intent),
      };
    })
    .sort(
      (a, b) =>
        b.adjusted - a.adjusted ||
        (a.type === b.type ? b.score - a.score : 0) ||
        a.type.localeCompare(b.type) ||
        a.id.localeCompare(b.id)
    );

  const first = scored[0];
  if (!first || first.adjusted < MIN_CONFIDENCE) return null;
  const second = scored[1];
  // Without popularity two close names are a coin toss, so neither is promoted.
  const isDecided = first.prominence !== undefined && second?.prominence !== undefined;
  if (second && !isDecided && first.adjusted < second.adjusted * LEAD_RATIO) return null;
  return {
    type: first.type,
    id: first.id,
    title: first.title,
    ...(first.subtitle ? { subtitle: first.subtitle } : {}),
    confidence: Math.round(clamp01(first.adjusted) * 100) / 100,
  };
}
