/**
 * Pure search heuristics: query fallbacks, provider pools and ranking glue.
 *
 * Extracted from searchEngine so the ranking helpers are testable without
 * the network orchestration around them.
 */
import {
  isSearchStopword,
  isSuccessStatus,
  parseQuery,
  rankTracksForQuery,
  type CanonicalTrack,
  type CorrectionCandidate,
  type MusicProviderId,
  type ProviderOutcome,
  type ScoredTrack,
} from '@sinc/shared';
import type { SearchPageMeta } from './searchTypes';

/**
 * The single alternative query a search may try when the literal one produced
 * nothing. A structured "Artist - Title" query falls back to its strongest
 * half; a multi-word query falls back to its longest distinctive token (the
 * one most likely to survive a provider's literal matching). A single
 * misspelled token has no safe generic expansion: guessing arbitrary edits
 * would spam providers with unrelated queries.
 */
export function fallbackSearchQuery(query: string): string | null {
  const parsed = parseQuery(query);
  if (parsed.hasArtistSeparator) {
    for (const hint of [parsed.titleHint, parsed.artistHint]) {
      if (hint && hint.length >= 2) return hint;
    }
    return null;
  }
  const tokens = parsed.tokens.filter((token) => token.length >= 3 && !isSearchStopword(token));
  if (tokens.length < 2) return null;
  return [...tokens].sort((a, b) => b.length - a.length)[0] ?? null;
}

/** At least one provider answered, and every answer was empty. */
export function respondedEmpty<T>(outcomes: ReadonlyArray<ProviderOutcome<T[]>>): boolean {
  const successes = outcomes.filter((outcome) => isSuccessStatus(outcome.status));
  return successes.length > 0 && successes.every((outcome) => outcome.data.length === 0);
}

/**
 * Flattens provider pages into correction candidates while keeping each
 * item's position in its provider's own relevance order (a legitimate
 * tie-breaker between equally close spellings).
 */
export function correctionCandidates<T>(
  outcomes: ReadonlyArray<ProviderOutcome<T[]>>,
  textsOf: (item: T) => string[],
  popularityOf?: (item: T) => number
): CorrectionCandidate[] {
  const candidates: CorrectionCandidate[] = [];
  for (const outcome of outcomes) {
    if (!isSuccessStatus(outcome.status)) continue;
    outcome.data.forEach((item, index) => {
      candidates.push({
        texts: textsOf(item),
        popularity: popularityOf?.(item),
        providerPosition: index,
      });
    });
  }
  return candidates;
}

export function poolFromOutcomes<T>(
  outcomes: ReadonlyArray<ProviderOutcome<T[]>>,
  nonLatin: boolean
): T[] {
  const order: MusicProviderId[] = nonLatin
    ? ['deezer', 'audius', 'itunes']
    : ['itunes', 'deezer', 'audius'];
  const pool: T[] = [];
  for (const provider of order) {
    // A search may have a literal outcome and a relaxed fallback outcome for
    // the same provider; both are candidates, not just the first one.
    for (const outcome of outcomes) {
      if (outcome.provider === provider && isSuccessStatus(outcome.status)) {
        pool.push(...outcome.data);
      }
    }
  }
  return pool;
}

function primaryProvider(track: CanonicalTrack): string {
  return Object.keys(track.providerIds)[0] ?? '';
}

/**
 * Provider diversity is a tie-breaker only: entries with different scores
 * keep their ranking; equal-score groups are round-robined by provider.
 */
function diversifyByProvider<T extends { track: CanonicalTrack; score: number }>(
  entries: T[]
): T[] {
  const result: T[] = [];
  let index = 0;
  while (index < entries.length) {
    let end = index + 1;
    while (end < entries.length && entries[end]?.score === entries[index]?.score) end += 1;
    const group = entries.slice(index, end);
    const buckets = new Map<string, T[]>();
    for (const entry of group) {
      const provider = primaryProvider(entry.track);
      const bucket = buckets.get(provider) ?? [];
      bucket.push(entry);
      buckets.set(provider, bucket);
    }
    const queues = [...buckets.values()];
    let added = true;
    while (added) {
      added = false;
      for (const queue of queues) {
        const next = queue.shift();
        if (next) {
          result.push(next);
          added = true;
        }
      }
    }
    index = end;
  }
  return result;
}

export function rankTracks(
  tracks: CanonicalTrack[],
  query: string,
  correctedQuery?: string,
  popularityWeight?: number,
  correctionConfidence?: number
): Array<{
  track: CanonicalTrack;
  score: number;
  confidence: ScoredTrack['confidence'];
  matchReasons: string[];
}> {
  // The shared pipeline owns dedupe, typo re-scoring and the bounded
  // popularity lift; provider order only breaks remaining ties.
  return diversifyByProvider(
    rankTracksForQuery(tracks, query, {
      correctedQuery,
      popularityWeight,
      correctionConfidence,
    })
  );
}

/** Keeps the first occurrence of each id, preserving provider order. */
export function uniqueById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function metaFor(
  page: number,
  limit: number,
  count: number,
  hasMore: boolean
): SearchPageMeta {
  return {
    page,
    limit,
    total: count,
    totalPages: hasMore ? page + 1 : page,
    hasMore,
  };
}

export function hasMoreFor<T>(
  outcomes: ReadonlyArray<ProviderOutcome<T[]>>,
  fetchLimit: number
): boolean {
  return outcomes.some(
    (outcome) => isSuccessStatus(outcome.status) && outcome.data.length >= fetchLimit
  );
}
