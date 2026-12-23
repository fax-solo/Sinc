/**
 * Cross-entity Top Result selection.
 *
 * Category scores are not comparable as raw numbers: an exact track title and
 * an exact artist name both mean "perfect match" but the track scale reaches
 * several hundred while the artist scale stops near one hundred. Each category
 * leader is therefore normalized by that category's own excellence reference
 * before they are compared.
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
}

export interface TopResult {
  type: TopResultEntityType;
  id: string;
  title: string;
  subtitle?: string;
  /** 0..1 comparable confidence after normalization and intent prior. */
  confidence: number;
}

/** A score at or above this is a perfect match for its category. */
const CATEGORY_EXCELLENCE: Record<TopResultEntityType, number> = {
  track: 180,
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
 * confidences break by raw score, then type name, then id.
 */
export function selectTopResult(
  candidates: TopResultCandidate[],
  intent?: SearchIntent
): TopResult | null {
  const scored = candidates
    .filter((candidate) => candidate.score > 0 && candidate.id)
    .map((candidate) => ({
      ...candidate,
      confidence:
        candidate.score / CATEGORY_EXCELLENCE[candidate.type] + intentPrior(candidate.type, intent),
    }))
    .sort(
      (a, b) =>
        b.confidence - a.confidence ||
        b.score - a.score ||
        a.type.localeCompare(b.type) ||
        a.id.localeCompare(b.id)
    );

  const first = scored[0];
  if (!first || first.confidence < MIN_CONFIDENCE) return null;
  const second = scored[1];
  if (second && first.confidence < second.confidence * LEAD_RATIO) return null;
  return {
    type: first.type,
    id: first.id,
    title: first.title,
    ...(first.subtitle ? { subtitle: first.subtitle } : {}),
    confidence: Math.round(clamp01(first.confidence) * 100) / 100,
  };
}
