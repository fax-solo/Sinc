/**
 * Pure search heuristics: query fallbacks, provider pools and ranking glue.
 *
 * Extracted from searchEngine so the ranking helpers are testable without
 * the network orchestration around them.
 */
import {
  fallbackQueryFor,
  isSearchStopword,
  isSuccessStatus,
  normalizeText,
  rankTracksForQuery,
  scoreEntityName,
  tokenSimilarity,
  trackTextIdentity,
  type CanonicalArtist,
  type CanonicalTrack,
  type CorrectionCandidate,
  type MusicProviderId,
  type ProviderOutcome,
  type RankedTrack,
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
  return fallbackQueryFor(query);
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
    ? ['youtube', 'deezer', 'audius', 'itunes']
    : ['youtube', 'itunes', 'deezer', 'audius'];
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
 * Best provider position for a track, keyed by provider id and by the same
 * conservative text identity the deduplicator uses. A merged recording keeps
 * the strongest position any provider gave it; positions from different
 * providers are only used as a small tie-breaker, never as popularity.
 */
export function trackProviderPositionOf(
  outcomes: ReadonlyArray<ProviderOutcome<CanonicalTrack[]>>
): (track: CanonicalTrack) => number | undefined {
  const byId = new Map<string, number>();
  const byText = new Map<string, number>();
  for (const outcome of outcomes) {
    if (!isSuccessStatus(outcome.status)) continue;
    outcome.data.forEach((track, index) => {
      if (!byId.has(track.id)) byId.set(track.id, index);
      const key = trackTextIdentity(track);
      const existing = byText.get(key);
      if (existing === undefined || index < existing) byText.set(key, index);
    });
  }
  return (track) => {
    const byIdPosition = byId.get(track.id);
    const byTextPosition = byText.get(trackTextIdentity(track));
    if (byIdPosition === undefined) return byTextPosition;
    if (byTextPosition === undefined) return byIdPosition;
    // A merged recording keeps the strongest position any provider gave it.
    return Math.min(byIdPosition, byTextPosition);
  };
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
  correctionConfidence?: number,
  providerPositionOf?: (track: CanonicalTrack) => number | undefined,
  tasteOf?: (artistName: string) => number
): RankedTrack[] {
  // The shared pipeline owns dedupe, typo re-scoring and the bounded
  // popularity lift; provider order only breaks remaining ties.
  return diversifyByProvider(
    withoutTwins(
      rankTracksForQuery(tracks, query, {
        correctedQuery,
        popularityWeight,
        correctionConfidence,
        providerPositionOf,
        tasteOf,
      })
    )
  );
}

const TWIN_DURATION_MS = 2_000;

/**
 * A single and its album release are filed as two recordings, but in a list
 * they are the same row twice. The better-ranked one stays; a clean and an
 * explicit version, or another length, are a real choice and both stay.
 */
function withoutTwins(rows: RankedTrack[]): RankedTrack[] {
  const kept = new Map<string, number[]>();
  return rows.filter(({ track }) => {
    const names = track.artists.map((artist) => normalizeText(artist.name)).join('+');
    const key = `${normalizeText(track.title)}|${names}|${track.explicit}`;
    const lengths = kept.get(key) ?? [];
    if (
      track.durationMs > 0 &&
      lengths.some((length) => Math.abs(length - track.durationMs) <= TWIN_DURATION_MS)
    ) {
      return false;
    }
    kept.set(key, [...lengths, track.durationMs]);
    return true;
  });
}

/** Position of an album or artist in its provider's own order. */
export function entityPositionOf<T extends { providerIds: Record<string, string | undefined> }>(
  outcomes: ReadonlyArray<ProviderOutcome<T[]>>
): (item: T) => number | undefined {
  const positions = new Map<string, number>();
  for (const outcome of outcomes) {
    if (!isSuccessStatus(outcome.status)) continue;
    outcome.data.forEach((item, index) => {
      const key = `${outcome.provider}:${item.providerIds[outcome.provider] ?? ''}`;
      if (!positions.has(key)) positions.set(key, index);
    });
  }
  return (item) => {
    let best: number | undefined;
    for (const [provider, id] of Object.entries(item.providerIds)) {
      const position = positions.get(`${provider}:${id ?? ''}`);
      if (position !== undefined && (best === undefined || position < best)) best = position;
    }
    return best;
  };
}

/** How well the title or artist of a song fits the query, 0..1. */
export function trackRelevance(row: RankedTrack): number {
  const typedStart = row.matchReasons.includes('title_starts_with') ? 0.9 : 0;
  return Math.min(1, Math.max(typedStart, row.baseScore / 130));
}

/** How well an artist's name fits the query, 0..1. */
export function artistRelevance(row: { baseScore: number }): number {
  return row.baseScore >= 85 && row.baseScore < 90 ? 0.9 : Math.min(1, row.baseScore / 100);
}

/**
 * How much of the query an artist's name accounts for, 0..1. A name that shares
 * no word with it was matched some other way (another script, an alias).
 */
export function shareOfWords(words: string[], name: string): number {
  const typed = words.filter((word) => !isSearchStopword(word));
  const parts = normalizeText(name).split(' ');
  const found = typed.filter((word) =>
    parts.some((part) => part.startsWith(word) || tokenSimilarity(word, part) >= 0.8)
  ).length;
  return found === 0 ? 1 : found / typed.length;
}

/**
 * The artists to rank: what the artist search found, plus singers of the songs
 * that were found and the listener's own artists. Providers often miss a small
 * artist by name while returning their songs.
 */
export function artistCandidates(
  found: CanonicalArtist[],
  query: string,
  songs: CanonicalTrack[],
  own: Iterable<CanonicalArtist>
): CanonicalArtist[] {
  const extra: CanonicalArtist[] = [];
  const seen = new Set(found.map((artist) => normalizeText(artist.name)));
  for (const artist of [...songs.map((song) => song.artists[0]), ...own]) {
    if (!artist) continue;
    const name = normalizeText(artist.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    if (scoreEntityName(query, artist.name) >= 75) extra.push(artist);
  }
  return [...found, ...extra];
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
