/**
 * One ranking pipeline for the Top Result card and the track sections.
 *
 * The catalog layer already ranked remote rows with correction and provider
 * evidence. The UI must not re-score them from scratch: it merges local rows
 * (which get the same shared text scorer), then applies bounded
 * personalization that can only reorder comparable scores. Top Result is
 * split from that same final list, so the card and the sections can never
 * disagree.
 */
import {
  personalizeRankedTracks,
  rankTracksForQuery,
  type CanonicalTrack,
  type PersonalizationSearchSignals,
  type ScoredTrack,
  type SearchConfidence,
} from '@sinc/shared';
import { splitTopResult } from './searchLocal';

export type SearchTrackSignals = PersonalizationSearchSignals;

/** A track plus whatever the catalog layer already knows about its rank. */
export interface RankableSearchTrack {
  track: CanonicalTrack;
  /** Catalog base/final score. Omitted for local rows, which are scored here. */
  score?: number;
  confidence?: SearchConfidence;
  matchReasons?: string[];
}

export type RankedSearchRow = ScoredTrack & { personalizationBoost: number };

export interface RankedSearchTracks {
  rows: RankedSearchRow[];
  top: RankedSearchRow | null;
  rest: RankedSearchRow[];
}

export function rankSearchTracks(
  entries: RankableSearchTrack[],
  query: string,
  signals: SearchTrackSignals,
  splitTop: boolean
): RankedSearchTracks {
  const rows: ScoredTrack[] = entries.map((entry) => {
    if (entry.score !== undefined) {
      return {
        track: entry.track,
        score: entry.score,
        confidence: entry.confidence ?? 'low',
        matchReasons: entry.matchReasons ?? [],
      };
    }
    if (!query) {
      return { track: entry.track, score: 0, confidence: 'low', matchReasons: [] };
    }
    // Same pipeline as the catalog, so both kinds of rows share one scale.
    // Library songs have no provider position; they count as a near-top one.
    const scored = rankTracksForQuery([entry.track], query, { providerPositionOf: () => 1 })[0]!;
    return {
      track: entry.track,
      score: scored.score,
      confidence: scored.confidence,
      matchReasons: scored.matchReasons,
    };
  });

  const sorted = rows.sort((a, b) => b.score - a.score);
  const personalized: RankedSearchRow[] = personalizeRankedTracks(sorted, signals);
  if (!splitTop) return { rows: personalized, top: null, rest: personalized };
  const { top, rest } = splitTopResult(personalized);
  return { rows: personalized, top, rest };
}
