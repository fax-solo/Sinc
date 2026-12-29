/**
 * Intelligent Music Search Engine Core:
 * - Query parsing & tokenization
 * - Version / variant detection
 * - Multi-factor relevance scoring
 * - Confidence estimation
 * - Smart track deduplication with provider ID merging
 */

import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
} from '../types/index.js';
import {
  compactText,
  normalizeText,
  remembered,
  tokenize,
  transliterationSimilarity,
} from './text.js';
import { artistAliases } from './searchAliases.js';

export type SearchConfidence = 'high' | 'medium' | 'low';

export interface ScoredTrack {
  track: CanonicalTrack;
  score: number;
  confidence: SearchConfidence;
  matchReasons: string[];
}

export interface ParsedSearchQuery {
  raw: string;
  normalized: string;
  tokens: string[];
  artistHint?: string;
  titleHint?: string;
  requestedVersion?: string;
  hasArtistSeparator: boolean;
}

export const KNOWN_VERSION_TAGS = [
  'remix',
  'remaster',
  'remastered',
  'live',
  'acoustic',
  'instrumental',
  'cover',
  'karaoke',
  'mashup',
  'sped up',
  'slowed',
  'reverb',
  '8d',
  'extended',
  'radio edit',
  'edit',
  'clean',
  'explicit',
  'club mix',
  'original mix',
] as const;

/** True when [phrase] occurs in [value] as a whole word sequence. */
function containsWholePhrase(value: string, phrase: string): boolean {
  return phrase.length > 0 && ` ${value} `.includes(` ${phrase} `);
}

/**
 * Every version tag that actually signals a version: inside
 * parentheses/brackets, after a dash, or as a trailing word. A song literally
 * titled "Live Forever" is not a live version, and "edit" inside "edition" is
 * not an edit. Tags are returned in the canonical KNOWN_VERSION_TAGS order,
 * without tags subsumed by a longer one ("radio edit" supersedes "edit").
 */
export const detectVersions: (text: string) => string[] = remembered((text) => {
  if (!text) return [];
  // "Savage Remix (feat. Beyoncé)": the guest hides that the title ends there.
  const { name } = splitTitleCredits(text);
  const norm = normalizeText(name);
  const groups = [...name.matchAll(/[([{]([^)\]}]*)[)\]}]/g)].map((match) =>
    normalizeText(match[1] ?? '')
  );
  const dashIndex = norm.lastIndexOf(' - ');
  const tail = dashIndex >= 0 ? norm.slice(dashIndex + 3) : '';
  const found: string[] = [];
  for (const tag of KNOWN_VERSION_TAGS) {
    const normalizedTag = normalizeText(tag);
    if (!normalizedTag) continue;
    if (
      groups.some((group) => containsWholePhrase(group, normalizedTag)) ||
      containsWholePhrase(tail, normalizedTag) ||
      norm.endsWith(` ${normalizedTag}`)
    ) {
      found.push(tag);
    }
  }
  return found.filter((tag) => !found.some((other) => other !== tag && other.includes(tag)));
});

/**
 * Detects the primary version tag only where it actually signals a version.
 * Kept for callers that need one label; use [detectVersions] when every
 * version matters (identity, requested-version matching).
 */
export function detectVersion(text: string): string | null {
  return detectVersions(text)[0] ?? null;
}

/** "(feat. A & B)", "[with C]" */
const BRACKETED_CREDIT = /[([]\s*(?:feat|ft|featuring|with)\b\.?\s+([^)\]]*)[)\]]/gi;
/** "Song feat. A" without brackets, up to a bracket or a dash. */
const OPEN_CREDIT = /\s(?:feat|ft|featuring)\b\.?\s+([^()[\]]+?)(?=\s*[([]|\s+[-–—]\s|$)/gi;

/**
 * Separates a title from the guests named in it: "Embrace It (feat. Sexyy Red)
 * (Remix)" is the song "Embrace It (Remix)" with Sexyy Red. The names say who
 * sings, so they must not make the title look like a different one.
 */
export const splitTitleCredits: (title: string) => {
  name: string;
  credits: string[];
} = remembered((title) => {
  const credits: string[] = [];
  const take = (_match: string, names: string): string => {
    credits.push(...names.split(/\s*(?:,|&|\+)\s*|\s+(?:and|x)\s+/i).filter(Boolean));
    return ' ';
  };
  const name = title
    .replace(BRACKETED_CREDIT, take)
    .replace(OPEN_CREDIT, take)
    .replace(/\s+/g, ' ')
    .trim();
  // A title that is nothing but a credit keeps its text.
  return name ? { name, credits } : { name: title, credits: [] };
});

/**
 * Strips parentheticals and every trailing version tag to extract the core
 * stem. Unlike a blind keyword strip, "Live Forever" keeps its title.
 */
export const extractBaseStem: (title: string) => string = remembered((title) => {
  const withoutParens = splitTitleCredits(title).name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  let norm = normalizeText(withoutParens);
  let changed = true;
  while (changed) {
    changed = false;
    for (const tag of KNOWN_VERSION_TAGS) {
      const normalizedTag = normalizeText(tag);
      if (normalizedTag && norm.endsWith(` ${normalizedTag}`)) {
        norm = norm.slice(0, -(normalizedTag.length + 1)).trim();
        changed = true;
        break;
      }
    }
  }
  return norm.trim().replace(/\s+/g, ' ');
});

/**
 * Parses user input to extract artist hints, title hints, and requested versions.
 * Handles patterns like "Artist - Title", "Title - Artist", "Artist : Title", etc.
 */
export function parseQuery(query: string): ParsedSearchQuery {
  const trimmed = query.trim();
  const normalized = normalizeText(trimmed);
  const tokens = tokenize(trimmed);
  const requestedVersion = detectVersion(trimmed) ?? undefined;

  // Check for common artist/title separators: " - ", " : ", " by "
  const separatorMatch = trimmed.match(/\s+[-–—:]\s+|\s+by\s+/i);
  if (separatorMatch && separatorMatch.index !== undefined) {
    const part1 = trimmed.slice(0, separatorMatch.index).trim();
    const part2 = trimmed.slice(separatorMatch.index + separatorMatch[0].length).trim();
    return {
      raw: trimmed,
      normalized,
      tokens,
      artistHint: normalizeText(part2),
      titleHint: normalizeText(part1),
      requestedVersion,
      hasArtistSeparator: true,
    };
  }

  return {
    raw: trimmed,
    normalized,
    tokens,
    requestedVersion,
    hasArtistSeparator: false,
  };
}

/**
 * Calculates a Levenshtein distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const m = a.length;
  const n = b.length;
  const dp: number[] = new Array<number>(n + 1);

  for (let j = 0; j <= n; j++) {
    dp[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    let prevDiag = dp[0] ?? 0;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j] ?? 0;
      if (a.charAt(i - 1) === b.charAt(j - 1)) {
        dp[j] = prevDiag;
      } else {
        const insertOrDelete = Math.min(dp[j - 1] ?? 0, dp[j] ?? 0);
        dp[j] = Math.min(prevDiag, insertOrDelete) + 1;
      }
      prevDiag = temp;
    }
  }

  return dp[n] ?? Math.max(m, n);
}

/**
 * Optimal-string-alignment Damerau-Levenshtein distance: like Levenshtein but
 * an adjacent transposition ("mamaztoa" -> "mamazota") costs one edit instead
 * of two. [maxDistance] prunes the DP once a row cannot beat it, so typo
 * checks against long titles stay cheap.
 */
export function damerauLevenshteinDistance(
  a: string,
  b: string,
  maxDistance = Number.POSITIVE_INFINITY
): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

  const m = a.length;
  const n = b.length;
  let prevPrev = new Array<number>(n + 1).fill(0);
  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j += 1) {
      const substitutionCost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      let value = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + substitutionCost
      );
      if (
        i > 1 &&
        j > 1 &&
        a.charAt(i - 1) === b.charAt(j - 2) &&
        a.charAt(i - 2) === b.charAt(j - 1)
      ) {
        value = Math.min(value, (prevPrev[j - 2] ?? 0) + 1);
      }
      curr[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    const recycled = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = recycled;
  }

  return prev[n] ?? Math.max(m, n);
}

/**
 * How many typos a token of this length may contain. Short tokens (<= 3)
 * must match exactly: one edit in "cat" is "car", which is a different word.
 */
function typoBudget(length: number): number {
  if (length <= 3) return 0;
  if (length <= 5) return 1;
  if (length <= 8) return 2;
  return 3;
}

/**
 * Similarity between one query token and one candidate token, tolerant of
 * one or two typos in long-enough words. Prefix relationships (partial words)
 * score high without allowing unrelated short words to match.
 */
export function tokenSimilarity(token: string, candidate: string): number {
  if (!token || !candidate) return 0;
  if (token === candidate) return 1;
  if (token.length >= 3 && candidate.startsWith(token)) {
    return 0.9 + 0.1 * (token.length / candidate.length);
  }
  if (candidate.length >= 3 && token.startsWith(candidate)) return 0.88;
  const maxLen = Math.max(token.length, candidate.length);
  const minLen = Math.min(token.length, candidate.length);
  // A one-character query fragment matching everywhere is noise, not recall.
  if (minLen < 4) return 0;
  const budget = typoBudget(maxLen);
  if (budget === 0) return 0;
  const dist = damerauLevenshteinDistance(token, candidate, budget);
  if (dist > budget) return 0;
  const similarity = 1 - dist / maxLen;
  return similarity >= 0.62 ? similarity : 0;
}

/**
 * Normalized string similarity ratio between 0.0 and 1.0.
 */
export function stringSimilarity(a: string, b: string): number {
  const normA = normalizeText(a);
  const normB = normalizeText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;
  const maxLen = Math.max(normA.length, normB.length);
  if (maxLen === 0) return 1.0;
  // Full distance: a pruned search returns maxDistance + 1, which would look
  // like a high similarity on long strings instead of a miss.
  const dist = damerauLevenshteinDistance(normA, normB);
  return Math.max(0, 1.0 - dist / maxLen);
}

/**
 * [stringSimilarity] when it reaches [min], otherwise 0. Texts too different to
 * get there are given up early, which is nearly all of them in a search.
 */
function similarityFrom(min: number, a: string, b: string): number {
  const normA = normalizeText(a);
  const normB = normalizeText(b);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const maxLen = Math.max(normA.length, normB.length);
  const allowed = Math.floor((1 - min) * maxLen + 1e-9);
  const distance = damerauLevenshteinDistance(normA, normB, allowed);
  return distance > allowed ? 0 : 1 - distance / maxLen;
}

/** Likeness from which two whole names may be the same one misspelled. */
const FUZZY_MATCH = 0.75;

const SEARCH_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  '&',
  'of',
  'feat',
  'ft',
  'featuring',
  'with',
  'by',
  'vs',
]);

function isMeaningfulToken(token: string): boolean {
  return token.length > 1 && !SEARCH_STOPWORDS.has(token);
}

/** True for glue words that carry no matching signal ("the", "feat"...). */
export function isSearchStopword(token: string): boolean {
  return SEARCH_STOPWORDS.has(token);
}

/** Best similarity between one query token and a list of candidate tokens. */
function tokenMatchScore(token: string, candidates: string[]): number {
  let best = 0;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const similarity = tokenSimilarity(token, candidate);
    if (similarity >= 1) return 1;
    if (similarity > best) best = similarity;
  }
  return best;
}

/**
 * Every spelling of a name that belongs to a curated alias group (bounded by
 * [max]). Names without aliases return themselves, so ordinary matching is
 * untouched.
 */
function entityNameVariants(name: string, max: number): string[] {
  const variants: string[] = [];
  const seen = new Set<string>();
  for (const candidate of artistAliases(name)) {
    const key = normalizeText(candidate);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    variants.push(candidate);
    if (variants.length >= max) break;
  }
  return variants.length > 0 ? variants : [name];
}

/**
 * True when the query is a misspelled beginning of the name: "arlena" for
 * "Arlene MC". The first letters have to be right, because typos rarely hit the
 * start of a word and other words resemble each other all the time.
 */
function isMisspelledStart(q: string, n: string): boolean {
  if (q.slice(0, 2) !== n.slice(0, 2)) return false;
  const minSimilarity = q[2] === n[2] ? 0.7 : 0.8;
  const nameTokens = n.split(' ');
  const queryTokens = q.split(' ');
  return (
    queryTokens.length <= nameTokens.length &&
    queryTokens.every((token, index) => tokenSimilarity(token, nameTokens[index]!) >= minSimilarity)
  );
}

function scoreNamePair(query: string, name: string): number {
  const q = normalizeText(query);
  const n = normalizeText(name);
  if (!q || !n) return 0;
  // Nobody types the article: "week" means "The Weeknd".
  if (n.startsWith('the ') && n.length > 6 && !'the '.startsWith(q) && !q.startsWith('the ')) {
    const bare = n.slice(4);
    if (bare === q) return 97;
    if (bare.startsWith(q)) return 85;
  }
  if (n === q) return 100;
  if (n.startsWith(q)) return 85;
  if (q.startsWith(n) && n.length >= 3) return 78;
  if (n.includes(q)) return 65;
  if (isMisspelledStart(q, n)) return 75;

  const nameTokens = n.split(' ').filter(Boolean);
  const queryTokens = q.split(' ').filter((token) => isMeaningfulToken(token));
  if (queryTokens.length > 0) {
    const scores = queryTokens.map((token) => tokenMatchScore(token, nameTokens));
    const matched = scores.filter((score) => score >= 0.7).length;
    if (matched === queryTokens.length) return 52;
    if (matched > 0) return Math.round(40 * (matched / queryTokens.length));
    const bestToken = Math.max(0, ...scores);
    if (bestToken > 0) return Math.round(35 * bestToken);
  }

  const fuzzy = similarityFrom(FUZZY_MATCH, q, n);
  if (fuzzy > 0) return Math.round(45 * fuzzy);
  // Cross-script names ("Amr Diab" vs "عمرو دياب") never match literally.
  // The skeleton comparison is conservative and only fires across scripts.
  const translit = transliterationSimilarity(q, n);
  return translit >= 0.75 ? Math.round(30 + 25 * translit) : 0;
}

/**
 * Shared name relevance for artists, albums and playlists. Mirrors the track
 * title tiers (exact > prefix > contains > token > fuzzy) so every search
 * category benefits from the same typo tolerance. Curated artist aliases are
 * compared as alternate spellings of the same name.
 */
export function scoreEntityName(query: string, name: string): number {
  const queryVariants = entityNameVariants(query, 4);
  const nameVariants = entityNameVariants(name, 6);
  let best = 0;
  for (const q of queryVariants) {
    for (const n of nameVariants) {
      const score = scoreNamePair(q, n);
      if (score > best) best = score;
      if (best === 100) return best;
    }
  }
  return best;
}

export interface NamedEntityRankingOptions<T> {
  /** Searchable names for an item (title, artist, owner, genres...). */
  namesOf: (item: T) => Array<string | undefined>;
  /** Overrides the default name-based relevance (e.g. scorePlaylist). */
  baseScoreOf?: (item: T, query: string) => number;
  correctedQuery?: string;
  popularityOf?: (item: T) => number;
  popularityWeight?: number;
  /** Place in the provider's own order, the only popularity albums have. */
  positionOf?: (item: T) => number | undefined;
}

export interface RankedNamedEntity<T> {
  item: T;
  score: number;
  baseScore: number;
  popularity: number;
  matchType: 'literal' | 'corrected' | 'unrelated';
}

/** Points for a provider's own first album, fading over the next ones. */
const ENTITY_POSITION_POINTS = 30;

/**
 * One ranking pipeline for artists, albums and playlists. Mirrors the track
 * engine on the essentials: typo-tolerant relevance first, a bounded
 * popularity lift second (artists only, since only they expose real metrics),
 * and a stable order for ties.
 */
export function rankNamedEntities<T>(
  items: T[],
  query: string,
  options: NamedEntityRankingOptions<T>
): RankedNamedEntity<T>[] {
  const weight = options.popularityWeight ?? 0.1;
  const positionPoints = (position: number | undefined): number =>
    position === undefined ? 0 : ENTITY_POSITION_POINTS * Math.exp(-position / 5);
  const relevance = (item: T, value: string): number => {
    if (options.baseScoreOf) return options.baseScoreOf(item, value);
    const names = options.namesOf(item).filter((name): name is string => Boolean(name));
    let best = 0;
    for (const name of names) best = Math.max(best, scoreEntityName(value, name));
    return best;
  };
  return items
    .map((item, index) => {
      const literal = relevance(item, query);
      const corrected = options.correctedQuery ? relevance(item, options.correctedQuery) : 0;
      const baseScore = Math.max(literal, corrected);
      const popularity = options.popularityOf?.(item) ?? 0.5;
      return {
        item,
        index,
        matchType:
          baseScore === 0
            ? ('unrelated' as const)
            : literal >= corrected
              ? ('literal' as const)
              : ('corrected' as const),
        popularity,
        baseScore,
        score:
          baseScore > 0
            ? baseScore * (1 + weight * popularity) + positionPoints(options.positionOf?.(item))
            : 0,
      };
    })
    .sort((a, b) => b.score - a.score || b.baseScore - a.baseScore || a.index - b.index)
    .map(({ item, score, baseScore, popularity, matchType }) => ({
      item,
      score,
      baseScore,
      popularity,
      matchType,
    }));
}

/** Deezer's most followed artists have around twenty million fans. */
const ARTIST_FANS_LOG_MAX = 7.3;
/** Audius is a small network, so its stars are not worldwide stars. */
const AUDIUS_ARTIST_POPULARITY_MAX = 0.6;
/** Popularity assumed for an artist nobody published a number for. */
const UNKNOWN_ARTIST_POPULARITY = 0.15;

/** Popularity of an artist on one worldwide 0..1 scale. */
export function worldwideArtistPopularity(artist: CanonicalArtist): number {
  let best: number | null = null;
  for (const { provider, value } of artistPopularitySignals(artist)) {
    const scaled = Math.min(1, Math.log10(1 + value) / ARTIST_FANS_LOG_MAX);
    const comparable = provider === 'deezer' ? scaled : scaled * AUDIUS_ARTIST_POPULARITY_MAX;
    best = best === null ? comparable : Math.max(best, comparable);
  }
  return best ?? UNKNOWN_ARTIST_POPULARITY;
}

/**
 * How big a hit a song is, 0..1. Deezer gives even forgotten songs a few
 * hundred thousand points, so only what lies above that counts.
 */
function hitLevel(popularity: number): number {
  return Math.max(0, (popularity - 0.3) / 0.7) * 0.95;
}

export interface ArtistRankingOptions {
  correctedQuery?: string;
  /** Songs found for the same query; a current hit lifts a small artist. */
  songs?: CanonicalTrack[];
  /** 0..1: how much the listener plays this artist. */
  tasteOf?: (artistName: string) => number;
}

export interface RankedArtist extends RankedNamedEntity<CanonicalArtist> {
  /** 0..1: how likely this artist is the one meant, whatever was typed. */
  prominence: number;
}

/** Points a worldwide star gets over an unknown artist with a similar name. */
const ARTIST_POPULARITY_POINTS = 100;
/** One hit lifts a small artist, but it does not make them a star. */
const SONG_LIFT_MAX = 0.8;
const ARTIST_TASTE_POINTS = 60;
const TASTE_PROMINENCE = 0.3;

/**
 * Ranks artists the way people search: a few letters are typed and the famous
 * artist (or the listener's own) is expected, not the unknown one whose whole
 * name happens to be those letters.
 */
export function rankArtistsForQuery(
  artists: CanonicalArtist[],
  query: string,
  options?: ArtistRankingOptions
): RankedArtist[] {
  const hitBySinger = new Map<string, number>();
  for (const song of options?.songs ?? []) {
    const singer = normalizeText(song.artists[0]?.name ?? '');
    const popularity = globalTrackPopularity(song);
    const hit = popularity === null ? null : hitLevel(popularity);
    if (singer && hit !== null)
      hitBySinger.set(singer, Math.max(hitBySinger.get(singer) ?? 0, hit));
  }
  return rankNamedEntities(artists, query, {
    namesOf: (artist) => [artist.name, ...artist.genres],
    correctedQuery: options?.correctedQuery,
  })
    .map((row, index) => {
      const popularity = Math.max(
        worldwideArtistPopularity(row.item),
        Math.min(SONG_LIFT_MAX, hitBySinger.get(normalizeText(row.item.name)) ?? 0)
      );
      const taste = options?.tasteOf?.(row.item.name) ?? 0;
      // A name that hardly fits must not win on fame alone.
      const fit = Math.min(1, row.baseScore / 80);
      return {
        ...row,
        index,
        popularity,
        prominence: Math.min(1, popularity + TASTE_PROMINENCE * taste),
        score:
          row.baseScore > 0
            ? row.baseScore +
              fit * (ARTIST_POPULARITY_POINTS * popularity + ARTIST_TASTE_POINTS * taste)
            : 0,
      };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ index: _index, ...row }) => row);
}

/**
 * "Did you mean" over a local vocabulary (library, downloads, followed
 * artists...). Only tokens long enough for a typo to be meaningful are
 * corrected, and only when the match is clearly better than the input.
 * Prefixes/extensions are different words, not misspellings, and an exact
 * vocabulary spelling always wins. Returns null when nothing should change,
 * so callers never issue a redundant provider request.
 */
export function suggestSpelling(
  query: string,
  vocabulary: Iterable<string>,
  maxVocabulary = 5000
): string | null {
  const tokens = normalizeText(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return null;

  const candidates = new Set<string>();
  let inspected = 0;
  for (const entry of vocabulary) {
    if (inspected >= maxVocabulary) break;
    inspected += 1;
    for (const token of normalizeText(entry).split(' ')) {
      if (token.length >= 4) candidates.add(token);
    }
  }
  if (candidates.size === 0) return null;

  let changed = false;
  const corrected = tokens.map((token) => {
    if (token.length < 4) return token;
    // The word already exists as spelled: never "correct" it away.
    if (candidates.has(token)) return token;
    let best = token;
    let bestSimilarity = 0;
    let secondSimilarity = 0;
    for (const candidate of candidates) {
      if (Math.abs(candidate.length - token.length) > 2) continue;
      // Partial words and extensions are not misspellings here: a vocabulary
      // has no provider evidence to justify expanding "light" to "lights".
      if (candidate.startsWith(token) || token.startsWith(candidate)) continue;
      const similarity = tokenSimilarity(token, candidate);
      if (similarity > bestSimilarity) {
        secondSimilarity = bestSimilarity;
        bestSimilarity = similarity;
        best = candidate;
      } else if (similarity > secondSimilarity) {
        secondSimilarity = similarity;
      }
    }
    if (bestSimilarity <= 0.8) return token;
    // Two equally plausible spellings are ambiguous: do not guess.
    if (bestSimilarity - secondSimilarity < 0.05) return token;
    changed = true;
    return best;
  });

  return changed ? corrected.join(' ') : null;
}

// ---------------------------------------------------------------------------
// Popularity-aware ranking
// ---------------------------------------------------------------------------

/** One provider-attributed popularity value. Never compared across providers. */
export interface PopularitySignal {
  provider: string;
  value: number;
}

function numericMetadata(
  metadata: Record<string, unknown> | undefined,
  key: string
): number | null {
  const value = metadata?.[key];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Raw popularity evidence carried by a canonical track, with its source.
 * Deezer's `rank` and Audius engagement counts are the only real signals the
 * current providers return; iTunes has no equivalent and is simply neutral.
 */
export function trackPopularitySignals(track: CanonicalTrack): PopularitySignal[] {
  const signals: PopularitySignal[] = [];
  const meta = track.providerMetadata;
  const deezerRank = numericMetadata(meta, 'deezerRank');
  if (deezerRank != null) signals.push({ provider: 'deezer', value: deezerRank });
  const plays = numericMetadata(meta, 'audiusPlayCount') ?? 0;
  const favorites = numericMetadata(meta, 'audiusFavoriteCount') ?? 0;
  if (plays > 0 || favorites > 0) {
    // Favorites are rarer than plays, so they weigh more. Still Audius-only.
    signals.push({ provider: 'audius', value: plays + favorites * 3 });
  }
  return signals;
}

/** Artist-level signals, keeping Deezer fans and Audius followers separate. */
export function artistPopularitySignals(artist: CanonicalArtist): PopularitySignal[] {
  const signals: PopularitySignal[] = [];
  const fans = numericMetadata(artist.providerMetadata, 'deezerFans');
  if (fans != null) signals.push({ provider: 'deezer', value: fans });
  const followers = numericMetadata(artist.providerMetadata, 'audiusFollowers');
  if (followers != null) signals.push({ provider: 'audius', value: followers });
  if (signals.length === 0 && artist.popularityScore && artist.popularityScore > 0) {
    // Legacy rows only stored one number; attribute it to the id we do have.
    const provider = Object.keys(artist.providerIds)[0];
    if (provider) signals.push({ provider, value: artist.popularityScore });
  }
  return signals;
}

/**
 * Builds a pool-relative popularity normalizer. Each provider's values are
 * log-compressed and min-max scaled among that provider's own results, so a
 * Deezer rank is never compared with an Audius play count, and relative
 * magnitude is preserved instead of collapsing into rank buckets.
 * Items with no signal at all are neutral (0.5), never penalized.
 */
export function buildPopularityNormalizer<T>(
  items: T[],
  signalsOf: (item: T) => PopularitySignal[]
): (item: T) => number {
  const byProvider = new Map<string, number[]>();
  const signalsByItem = new Map<T, PopularitySignal[]>();
  for (const item of items) {
    const signals = signalsOf(item);
    signalsByItem.set(item, signals);
    for (const signal of signals) {
      const list = byProvider.get(signal.provider) ?? [];
      list.push(Math.log1p(signal.value));
      byProvider.set(signal.provider, list);
    }
  }
  const boundsByProvider = new Map<string, { min: number; max: number }>();
  for (const [provider, values] of byProvider) {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const value of values) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    boundsByProvider.set(provider, { min, max });
  }
  const NEUTRAL = 0.5;
  return (item: T) => {
    const signals = signalsByItem.get(item) ?? signalsOf(item);
    let best = NEUTRAL;
    let found = false;
    for (const signal of signals) {
      const bounds = boundsByProvider.get(signal.provider);
      // A single value carries no relative information: stay neutral.
      if (!bounds || bounds.max - bounds.min < 1e-9) continue;
      const value = Math.log1p(signal.value);
      const normalized = Math.min(1, Math.max(0, (value - bounds.min) / (bounds.max - bounds.min)));
      best = found ? Math.max(best, normalized) : normalized;
      found = true;
    }
    return found ? best : NEUTRAL;
  };
}

export const DEFAULT_POPULARITY_WEIGHT = 0.35;

/** Deezer's `rank` runs from 0 to about one million on a worldwide scale. */
const DEEZER_RANK_MAX = 1_000_000;
/** The biggest Audius songs have a few million plays, far from a global hit. */
const AUDIUS_POPULARITY_MAX = 0.6;
const AUDIUS_ENGAGEMENT_MAX = 5_000_000;

/**
 * Popularity of a track on one worldwide 0..1 scale, or null without a signal.
 * Unlike [buildPopularityNormalizer] this does not depend on the other results:
 * the most played song of a tiny provider must not look like a global hit.
 */
function globalTrackPopularity(track: CanonicalTrack): number | null {
  let best: number | null = null;
  for (const { provider, value } of trackPopularitySignals(track)) {
    const scaled =
      provider === 'deezer'
        ? Math.min(1, value / DEEZER_RANK_MAX)
        : AUDIUS_POPULARITY_MAX *
          Math.min(1, Math.log1p(value) / Math.log1p(AUDIUS_ENGAGEMENT_MAX));
    best = best === null ? scaled : Math.max(best, scaled);
  }
  return best;
}

export interface TrackRankingOptions {
  /** A strongly supported spelling correction of the query. */
  correctedQuery?: string;
  /** 0..1 support for the correction (from [deriveQueryCorrection]). */
  correctionConfidence?: number;
  /** How much popularity may lift a relevant result; 0 disables it. */
  popularityWeight?: number;
  /** Provider-relative position of a track, used to order similar matches. */
  providerPositionOf?: (track: CanonicalTrack) => number | undefined;
  /** Skip deduplication when the caller already merged the pool. */
  dedupe?: boolean;
  /** 0..1: how much the listener plays this artist. */
  tasteOf?: (artistName: string) => number;
}

/** Explicit, explainable evidence behind a ranked track. */
export interface RankingFeatures {
  exactTitle: boolean;
  exactArtist: boolean;
  /** The track's title exactly matches the supported correction. */
  correctedTitle: boolean;
  /** Corrected title AND the artist also matches the corrected query. */
  correctedTitleArtistConfirmed: boolean;
  partialTitle: boolean;
  /** Fraction of meaningful query tokens matched by title or artist. */
  tokenCoverage: number;
  /** Best whole-string similarity across title and artist; 0 when unlike. */
  fuzzySimilarity: number;
  albumMatch: boolean;
  /** 0..1 from provider position (1 = first result). */
  providerRelevance: number;
  /** 0..1 worldwide popularity; 0.5 neutral. */
  popularity: number;
  /** A strong identifier (ISRC/MBID/provider id) was matched. */
  isrcIdentity: boolean;
}

export interface RankedTrack extends ScoredTrack {
  /** Relevance before the popularity adjustment. */
  baseScore: number;
  /** Worldwide popularity in [0,1]; 0.5 is neutral. */
  popularity: number;
  /** 0..1: how big a hit the song is; null when nobody published a number. */
  hitLevel: number | null;
  features: RankingFeatures;
  /** The correction that was applied to this track, if any. */
  correction?: string;
}

const CORRECTION_TITLE_BONUS = 35;
const CORRECTION_ARTIST_BONUS = 20;
/** Points for a provider's own first result, fading quickly after it. */
const PROVIDER_POSITION_WEIGHT = 30;
/**
 * Lift for the artist's songs when the query is an artist name: enough to pass
 * unrelated songs that merely have that name as their title.
 */
const ARTIST_QUERY_BONUS = 45;
/**
 * Points a worldwide hit gets when only the beginning of its title or artist
 * was typed: enough to pass a forgotten song simply called "Blind".
 */
const UNFINISHED_HIT_POINTS = 110;
/** The same for a complete title, which already scores higher by itself. */
const FULL_TITLE_HIT_POINTS = 50;
/** Share of the points when the query ends at a word of a longer title. */
const WHOLE_WORD_SHARE = 0.8;
/** Popularity from which a song counts as a hit. */
const HIT_THRESHOLD = 0.4;
const SONG_TASTE_POINTS = 40;
/**
 * Artists release their own sped up or slowed version when a song goes viral.
 * When that version is a hit too, the song is what people look for right now,
 * and it passes an older song of the same name that is about as popular.
 */
const VIRAL_POINTS = 40;
const VIRAL_VERSION_POPULARITY = 0.5;
/** Keeps an unknown artist of the same name off the top result. */
const VIRAL_HIT_LEVEL = 0.15;
const SPEED_VERSION = /\b(sped up|speed up|slowed)\b/;

function isExactArtistMatch(matchReasons: string[]): boolean {
  return matchReasons.includes('exact_artist') || matchReasons.includes('exact_artist_alias');
}

function providerRelevanceOf(position: number | undefined): number {
  if (position === undefined || position < 0) return 0;
  return 1 / (1 + position);
}

/**
 * The ranking pipeline used by every search surface: dedupe, score literally,
 * re-score against a supported typo correction with explicit features, then
 * apply a bounded popularity lift.
 *
 * A high-confidence correction is not equivalent to an unrelated literal
 * match: an exact corrected title carries its own bonus, and a corrected title
 * confirmed by the artist carries more. Popularity is multiplicative and only
 * applies to relevant tracks, so it reorders comparable results but can never
 * lift an unrelated track above a strong match. Missing popularity is neutral.
 */
export function rankTracksForQuery(
  tracks: CanonicalTrack[],
  query: string,
  options?: TrackRankingOptions
): RankedTrack[] {
  const merged = options?.dedupe === false ? tracks : mergeAndDedupeTracks(tracks);
  const weight = Math.max(0, options?.popularityWeight ?? DEFAULT_POPULARITY_WEIGHT);
  const correction =
    options?.correctedQuery && normalizeText(options.correctedQuery) !== normalizeText(query)
      ? options.correctedQuery
      : null;
  const parsedCorrection = correction ? parseQuery(correction) : null;
  const correctedNorm = parsedCorrection?.normalized ?? '';
  const correctionConfidence = Math.min(1, Math.max(0, options?.correctionConfidence ?? 0.8));
  const parsedQuery = parseQuery(query);
  const queryTokens = parsedQuery.tokens.filter(isMeaningfulToken);

  // Providers often carry popularity on only one copy of a recording (the
  // remaster, say), so a copy without any borrows it from the same song.
  const songKeyOf = (track: CanonicalTrack): string =>
    `${extractBaseStem(track.title)}|${normalizeText(track.artists[0]?.name ?? '')}`;
  const songPopularity = new Map<string, number>();
  const isPlainCopy = (track: CanonicalTrack): boolean =>
    normalizeText(splitTitleCredits(track.title).name) === extractBaseStem(track.title);
  // The sped up version of a hit can be listed as more popular than the hit.
  const versionPopularity = new Map<string, number>();
  const viralSongs = new Set<string>();
  for (const track of merged) {
    const value = globalTrackPopularity(track);
    if (value === null) continue;
    const key = songKeyOf(track);
    songPopularity.set(key, Math.max(songPopularity.get(key) ?? 0, value));
    if (value >= VIRAL_VERSION_POPULARITY && SPEED_VERSION.test(normalizeText(track.title)))
      viralSongs.add(key);
    if (!isPlainCopy(track))
      versionPopularity.set(key, Math.max(versionPopularity.get(key) ?? 0, value));
  }

  // A song without any signal counts as an ordinary result of this search: it
  // must not pass a song whose popularity is known to be higher than usual.
  const known = [...songPopularity.values()].sort((a, b) => a - b);
  const unknownPopularity = Math.min(0.5, known[Math.floor(known.length / 2)] ?? 0.5);

  // Labels often release a remix as the same song "(feat. Someone)" without
  // calling it one. It is the remix when the artist also has the song alone.
  const soloSongs = new Set(
    parsedQuery.requestedVersion === 'remix'
      ? merged
          .filter((track) => splitTitleCredits(track.title).credits.length === 0)
          .filter(isPlainCopy)
          .map(songKeyOf)
      : []
  );
  const isUnlabelledRemix = (track: CanonicalTrack): boolean =>
    soloSongs.has(songKeyOf(track)) &&
    isPlainCopy(track) &&
    splitTitleCredits(track.title).credits.length > 0 &&
    detectVersions(track.title).length === 0;
  const literalScores = merged.map((track) =>
    isUnlabelledRemix(track)
      ? { ...scoreTrack(parsedQuery, { ...track, title: `${track.title} (Remix)` }), track }
      : scoreTrack(parsedQuery, track)
  );
  // "Metallica" returns mostly songs by Metallica, "Halo" mostly songs called
  // Halo: what the providers found tells which of the two was meant.
  const byArtist = literalScores.filter((row) => isExactArtistMatch(row.matchReasons)).length;
  const byTitle = literalScores.filter((row) => row.matchReasons.includes('exact_title')).length;
  const isArtistQuery = byArtist > byTitle;
  // When the typed words are the whole title of a known hit, they are probably
  // finished. Every song with that title shares the bonus, so it decides against
  // longer titles only and not between an original and its covers.
  const isFullTitle = (row: ScoredTrack): boolean =>
    row.matchReasons.includes('exact_title') ||
    row.matchReasons.includes('exact_version_title') ||
    row.matchReasons.includes('exact_base_title');
  // A requested version is as wanted as its song is known: "embrace it remix"
  // means the remix of the hit, not an unknown song with that exact title.
  const isRequestedVersion = (row: ScoredTrack): boolean =>
    isFullTitle(row) &&
    row.matchReasons.some((reason) => reason.startsWith('requested_version_match'));
  const hitShare = (value: number | undefined): number =>
    Math.max(0, ((value ?? 0) - HIT_THRESHOLD) / (1 - HIT_THRESHOLD));
  const biggestHitNamed = (rows: ScoredTrack[]): number =>
    rows.reduce(
      (best, row) =>
        isFullTitle(row)
          ? Math.max(best, hitShare(songPopularity.get(songKeyOf(row.track))))
          : best,
      0
    );
  const fullTitleHit = biggestHitNamed(literalScores);
  const correctedScores = parsedCorrection
    ? merged.map((track) => scoreTrack(parsedCorrection, track))
    : null;
  const correctedTitleHit = correctedScores ? biggestHitNamed(correctedScores) : 0;

  const ranked = merged.map((track, index) => {
    const literal = literalScores[index]!;
    const matchReasons = [...literal.matchReasons];
    let baseScore = literal.score;
    let confidence = literal.confidence;

    const titleNorm = normalizeText(splitTitleCredits(track.title).name);
    const artistNorms = track.artists.map((artist) => normalizeText(artist.name));
    let correctedTitle = false;
    let correctedTitleArtistConfirmed = false;
    /** The reading this row is ranked by: as typed, or as corrected. */
    let meant: ScoredTrack = literal;

    if (correctedScores) {
      const corrected = correctedScores[index]!;
      const correctedExactArtist = corrected.matchReasons.includes('exact_artist');
      // The title is the head of the corrected query ("mamazota" in
      // "mamazota arlene"), so a two-word query can confirm the artist.
      const titleInCorrected =
        titleNorm.length > 0 &&
        (correctedNorm === titleNorm || correctedNorm.startsWith(`${titleNorm} `));
      const remainingTokens = titleInCorrected
        ? correctedNorm.slice(titleNorm.length).trim().split(' ').filter(Boolean)
        : [];
      const artistConfirmed = artistNorms.some((name) => {
        const leadToken = name.split(' ').filter(Boolean)[0];
        return Boolean(leadToken) && tokenMatchScore(leadToken!, remainingTokens) >= 0.8;
      });
      if (titleInCorrected || correctedExactArtist) {
        const bonus = Math.round(
          ((titleInCorrected ? CORRECTION_TITLE_BONUS : 0) +
            (titleInCorrected && artistConfirmed ? CORRECTION_ARTIST_BONUS : 0)) *
            correctionConfidence
        );
        correctedTitle = titleInCorrected;
        correctedTitleArtistConfirmed = titleInCorrected && artistConfirmed;
        // The corrected relevance replaces the literal one when it is better;
        // the bonus is what separates a supported typo from an unrelated
        // literal match with the same title.
        const correctedBase = corrected.score + bonus;
        if (correctedBase > baseScore) {
          baseScore = correctedBase;
          meant = corrected;
          matchReasons.push(
            correctedTitleArtistConfirmed
              ? `typo_corrected_title_artist(+${Math.round(bonus)})`
              : `typo_corrected_title(+${Math.round(bonus)})`
          );
        }
        if (confidence === 'low') confidence = 'medium';
      }
    }

    // How big the song is does not depend on which copy of it this is: the
    // plain "Let It Be" is as famous as the remaster everybody plays.
    const bestCopyPopularity = songPopularity.get(songKeyOf(track));
    const ownPopularity = globalTrackPopularity(track);
    const popularity =
      ownPopularity === null
        ? (bestCopyPopularity ?? unknownPopularity)
        : Math.max(
            ownPopularity,
            isPlainCopy(track) ? (versionPopularity.get(songKeyOf(track)) ?? 0) : 0,
            isRequestedVersion(literal) ? (bestCopyPopularity ?? 0) : 0
          );
    const hitPoints = meant.matchReasons.includes('title_starts_with')
      ? // Stopping inside a word ("blind" for "Blinding") shows more is coming.
        UNFINISHED_HIT_POINTS *
        hitShare(bestCopyPopularity) *
        (titleNorm[parsedQuery.normalized.length] === ' ' ? WHOLE_WORD_SHARE : 1)
      : isFullTitle(meant)
        ? FULL_TITLE_HIT_POINTS *
          (isRequestedVersion(meant)
            ? hitShare(bestCopyPopularity)
            : meant === literal
              ? fullTitleHit
              : correctedTitleHit)
        : meant.matchReasons.includes('artist_prefix_match') &&
            artistNorms.some((name) => name.startsWith(parsedQuery.normalized))
          ? UNFINISHED_HIT_POINTS * hitShare(bestCopyPopularity)
          : 0;
    const viralPoints =
      isFullTitle(literal) && isPlainCopy(track) && viralSongs.has(songKeyOf(track))
        ? VIRAL_POINTS
        : 0;
    const tastePoints =
      baseScore >= 40
        ? SONG_TASTE_POINTS * (options?.tasteOf?.(track.artists[0]?.name ?? '') ?? 0)
        : 0;
    const albumTitle = normalizeText(track.album?.title ?? '');
    const providerRelevance = providerRelevanceOf(options?.providerPositionOf?.(track));
    const titleTokens = tokenize(track.title);
    const artistTokens = artistNorms.flatMap((name) => name.split(' ').filter(Boolean));
    const tokenCoverage =
      queryTokens.length === 0
        ? 0
        : queryTokens.filter(
            (token) =>
              Math.max(tokenMatchScore(token, titleTokens), tokenMatchScore(token, artistTokens)) >
              0
          ).length / queryTokens.length;
    const fuzzySimilarity = Math.max(
      similarityFrom(FUZZY_MATCH, parsedQuery.normalized, titleNorm),
      ...artistNorms.map((name) => similarityFrom(FUZZY_MATCH, parsedQuery.normalized, name)),
      0
    );
    const features: RankingFeatures = {
      exactTitle: literal.matchReasons.includes('exact_title'),
      exactArtist: isExactArtistMatch(literal.matchReasons),
      correctedTitle,
      correctedTitleArtistConfirmed,
      partialTitle:
        literal.matchReasons.includes('exact_version_title') ||
        literal.matchReasons.includes('title_starts_with') ||
        literal.matchReasons.includes('title_contains') ||
        literal.matchReasons.includes('title_all_tokens') ||
        literal.matchReasons.includes('title_token_match'),
      tokenCoverage,
      fuzzySimilarity,
      albumMatch:
        Boolean(albumTitle) &&
        (albumTitle === parsedQuery.normalized || albumTitle.includes(parsedQuery.normalized)),
      providerRelevance,
      popularity,
      isrcIdentity: literal.matchReasons.some((reason) => reason.includes('identifier_match')),
    };
    const score =
      baseScore > 0
        ? baseScore * (1 + weight * popularity) +
          PROVIDER_POSITION_WEIGHT * providerRelevance +
          hitPoints +
          viralPoints +
          tastePoints +
          (isArtistQuery && features.exactArtist ? ARTIST_QUERY_BONUS : 0)
        : 0;
    return {
      track,
      score,
      baseScore,
      popularity,
      hitLevel:
        bestCopyPopularity === undefined
          ? null
          : Math.min(1, hitLevel(bestCopyPopularity) + (viralPoints > 0 ? VIRAL_HIT_LEVEL : 0)),
      confidence,
      matchReasons,
      features,
      ...(correctedTitle && correction ? { correction } : {}),
    };
  });

  ranked.sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id));
  return ranked;
}

/**
 * Development-only explanation of a track ranking. Returns one row per
 * candidate with the evidence used and the final position. Callers must not
 * render this to normal users (see `__DEV__` use in the app).
 */
export interface SearchDiagnosticRow {
  trackId: string;
  providers: string[];
  providerPosition?: number;
  normalizedTitle: string;
  normalizedArtist: string;
  matchType: string;
  correctionApplied?: string;
  relevanceScore: number;
  popularityScore: number;
  dedupeIdentity: string;
  finalPosition: number;
}

function bestMatchType(features: RankingFeatures): string {
  if (features.isrcIdentity) return 'isrc_identity';
  if (features.correctedTitleArtistConfirmed) return 'corrected_title_artist';
  if (features.correctedTitle) return 'corrected_title';
  if (features.exactTitle && features.exactArtist) return 'exact_title_artist';
  if (features.exactTitle) return 'exact_title';
  if (features.exactArtist) return 'exact_artist';
  if (features.partialTitle) return 'partial_title';
  if (features.tokenCoverage > 0) return 'token_match';
  if (features.fuzzySimilarity >= 0.75) return 'fuzzy';
  return 'unrelated';
}

function identityOf(track: CanonicalTrack): string {
  if (track.isrc) return `isrc:${track.isrc.toUpperCase()}`;
  const mbid = track.providerIds['musicbrainz'];
  if (mbid) return `mbid:${mbid}`;
  const provider = Object.keys(track.providerIds)[0];
  if (provider) return `${provider}:${track.providerIds[provider]}`;
  return `text:${trackTextIdentity(track)}`;
}

export function diagnoseTrackSearch(
  tracks: CanonicalTrack[],
  query: string,
  options?: TrackRankingOptions
): SearchDiagnosticRow[] {
  return rankTracksForQuery(tracks, query, options).map((entry, index) => ({
    trackId: entry.track.id,
    providers: Object.keys(entry.track.providerIds),
    providerPosition: options?.providerPositionOf?.(entry.track),
    normalizedTitle: normalizeText(entry.track.title),
    normalizedArtist: normalizeText(entry.track.artists[0]?.name ?? ''),
    matchType: bestMatchType(entry.features),
    correctionApplied: entry.correction,
    relevanceScore: Math.round(entry.baseScore * 100) / 100,
    popularityScore: Math.round(entry.popularity * 100) / 100,
    dedupeIdentity: identityOf(entry.track),
    finalPosition: index + 1,
  }));
}

/** A correction candidate: the text it exposes and how popular it is. */
export interface CorrectionCandidate {
  texts: string[];
  /** Pool-relative popularity in [0,1]; omit when unknown. */
  popularity?: number;
  /** 0-based position in the provider's own relevance order, when known. */
  providerPosition?: number;
}

/** How much more popular (0..1) a song must be to outweigh an exact title. */
const MISSPELLED_TITLE_GAP = 0.35;

export interface QueryCorrection {
  /** The rewritten query (only corrected tokens replaced). */
  corrected: string;
  /** 0..1 support for the rewrite. */
  confidence: number;
  from: string;
  to: string;
}

/**
 * Derives a "did you mean" correction from the candidate pool itself.
 *
 * A token is corrected only when the replacement is a real typo (bounded
 * Damerau distance, not a prefix/extension) AND its combined evidence
 * (similarity + popularity + provider position) beats the literal token's
 * evidence. Provider position breaks ties between equally close spellings
 * ("mamazota" #1 vs "mamasita" #22); popularity separates a typo from a
 * correctly spelled word that merely resembles another.
 */
export function deriveQueryCorrection(
  query: string,
  candidates: Iterable<CorrectionCandidate>,
  vocabulary?: Iterable<string>
): QueryCorrection | null {
  const queryNorm = normalizeText(query);
  const tokens = queryNorm.split(' ').filter(Boolean);
  if (tokens.length === 0) return null;

  const counts = new Map<string, number>();
  const popularity = new Map<string, number>();
  const positions = new Map<string, number>();
  // Whole phrases are kept separately: a multi-word typo is best explained
  // against a complete candidate title/artist, not one token at a time.
  const phrases = new Map<
    string,
    { text: string; popularity: number; position: number; count: number }
  >();
  // The query itself was returned by a provider (or exists in the library):
  // its spelling is real, so phrase correction must never rewrite it.
  let exactPhraseSeen = false;
  let exactPhrasePopularity = 0;
  // The query is the beginning of something that was found ("bohem" of
  // "Bohemian Rhapsody"): the word is unfinished, not misspelled.
  let unfinishedWordSeen = false;
  const addText = (text: string, pop?: number, position?: number) => {
    const norm = normalizeText(text);
    if (!norm) return;
    if (queryNorm.length >= 3 && norm.length > queryNorm.length && norm.startsWith(queryNorm)) {
      if (norm[queryNorm.length] !== ' ') unfinishedWordSeen = true;
    }
    if (norm === queryNorm) {
      exactPhraseSeen = true;
      exactPhrasePopularity = Math.max(exactPhrasePopularity, pop ?? 1);
    } else {
      const phrase = phrases.get(norm);
      if (phrase) {
        phrase.count += 1;
        if (pop !== undefined) phrase.popularity = Math.max(phrase.popularity, pop);
        if (position !== undefined) phrase.position = Math.min(phrase.position, position);
      } else {
        phrases.set(norm, {
          text: text.trim(),
          popularity: pop ?? 0.5,
          position: position ?? Number.POSITIVE_INFINITY,
          count: 1,
        });
      }
    }
    for (const token of norm.split(' ')) {
      if (token.length < 4) continue;
      counts.set(token, (counts.get(token) ?? 0) + 1);
      if (pop !== undefined) popularity.set(token, Math.max(popularity.get(token) ?? 0, pop));
      if (position !== undefined) {
        positions.set(token, Math.min(positions.get(token) ?? Number.POSITIVE_INFINITY, position));
      }
    }
  };
  for (const candidate of candidates) {
    for (const text of candidate.texts) {
      addText(text, candidate.popularity, candidate.providerPosition);
    }
  }
  for (const entry of vocabulary ?? []) addText(entry);
  if (unfinishedWordSeen) return null;

  // A provider's own order is meaningful but decays fast: #1 is strong
  // evidence, #20 barely matters.
  const positionScore = (position: number | undefined): number =>
    position === undefined || !Number.isFinite(position) ? 0 : Math.exp(-position / 8);
  // Missing popularity is neutral (0.5), matching the ranking lift.
  const popularityScore = (token: string): number =>
    popularity.has(token) ? (popularity.get(token) ?? 0) : 0.5;
  const evidence = (similarity: number, token: string): number =>
    similarity + 0.8 * popularityScore(token) + 0.5 * positionScore(positions.get(token));

  /**
   * Whole-query correction against same-length phrases. This is what turns
   * "blnding lghts" into "Blinding Lights" when each token alone is too short
   * or too ambiguous to correct safely. Requires a unique, strong winner:
   * two equally close phrases mean the query is ambiguous, not misspelled.
   */
  const derivePhraseCorrection = (): QueryCorrection | null => {
    if (tokens.length < 2 || queryNorm.length < 6) return null;
    let best: { text: string; score: number; similarity: number } | undefined;
    let runnerUp = 0;
    for (const [norm, info] of phrases) {
      // Somebody nearly always published the misspelling too. Only a far better
      // known song may replace it: "Bohemian Rapsody" is meant to be Queen's.
      if (
        exactPhraseSeen &&
        (queryNorm.length < 10 ||
          norm[0] !== queryNorm[0] ||
          info.popularity < exactPhrasePopularity + MISSPELLED_TITLE_GAP)
      ) {
        continue;
      }
      const phraseTokens = norm.split(' ').filter(Boolean);
      // Never collapse or invent words: the phrase must keep the same shape.
      if (phraseTokens.length !== tokens.length) continue;
      const maxLen = Math.max(queryNorm.length, norm.length);
      const budget = maxLen <= 8 ? 1 : maxLen <= 14 ? 2 : maxLen <= 22 ? 3 : 4;
      if (Math.abs(norm.length - queryNorm.length) > budget) continue;
      const distance = damerauLevenshteinDistance(queryNorm, norm, budget);
      if (distance === 0 || distance > budget) continue;
      const similarity = 1 - distance / maxLen;
      if (similarity < 0.84) continue;
      const score =
        similarity +
        0.8 * info.popularity +
        0.5 * positionScore(Number.isFinite(info.position) ? info.position : undefined);
      if (!best || score > best.score) {
        runnerUp = best?.score ?? 0;
        best = { text: info.text, score, similarity };
      } else if (score > runnerUp) {
        runnerUp = score;
      }
    }
    if (!best) return null;
    if (runnerUp > 0 && best.score - runnerUp < 0.05) return null;
    return {
      corrected: best.text,
      confidence: Math.min(1, Math.max(0.35, 0.35 + (best.similarity - 0.84) * 4)),
      from: query.trim(),
      to: best.text,
    };
  };

  let correctedAny = false;
  let confidenceSum = 0;
  let confidenceCount = 0;
  let strongest: { from: string; to: string; score: number } | undefined;

  const correctedTokens = tokens.map((token) => {
    if (token.length < 4 || SEARCH_STOPWORDS.has(token)) return token;
    // A literal token nobody returned has no popularity/position evidence of
    // its own; only a real occurrence can defend the original spelling.
    const literalEvidence = (counts.has(token) ? evidence(1, token) : 1) + 0.02;
    let bestToken = token;
    let bestScore = 0;
    let secondScore = 0;
    for (const [candidate, count] of counts) {
      if (candidate === token) continue;
      if (Math.abs(candidate.length - token.length) > 2) continue;
      // The query exists as typed, so only a very close word may replace it.
      if (exactPhraseSeen && candidate.slice(0, 3) !== token.slice(0, 3)) continue;
      // Partial words are not misspellings. Extensions are allowed only with
      // strong provider evidence: "مكانكك" -> "مكانك" is a typo, while
      // expanding "blind" to "blinding" just because it is a prefix is not.
      const prefixRelation = candidate.startsWith(token) || token.startsWith(candidate);
      if (prefixRelation) {
        const shorter = Math.min(token.length, candidate.length);
        const strongEvidence =
          count >= 2 ||
          positionScore(positions.get(candidate)) >= 0.5 ||
          (popularity.get(candidate) ?? 0) >= 0.7;
        if (Math.abs(candidate.length - token.length) > 2 || shorter < 5 || !strongEvidence) {
          continue;
        }
      }
      const maxLen = Math.max(token.length, candidate.length);
      const budget = typoBudget(maxLen);
      if (budget === 0) continue;
      const distance = damerauLevenshteinDistance(token, candidate, budget);
      if (distance === 0 || distance > budget) continue;
      const similarity = 1 - distance / maxLen;
      // Short words need a near-perfect match: one edit in five letters is
      // usually a different word ("hello" vs "halo").
      if (similarity <= 0.8) continue;
      // Evidence: repeated spelling, a single edit on a long word, a clearly
      // more popular candidate, or a high provider position.
      const support =
        count >= 2 ||
        (distance === 1 && Math.min(token.length, candidate.length) >= 6) ||
        (popularity.get(candidate) ?? 0) >= (popularity.get(token) ?? 0) + 0.2 ||
        positionScore(positions.get(candidate)) >= 0.5;
      if (!support) continue;
      const score = evidence(similarity, candidate);
      if (score <= literalEvidence) continue;
      if (score > bestScore) {
        secondScore = bestScore;
        bestScore = score;
        bestToken = candidate;
      } else if (score > secondScore) {
        secondScore = score;
      }
    }
    // Two spellings explain the typo equally well: keep the original.
    if (bestToken !== token && bestScore - secondScore < 0.05) return token;
    if (bestToken !== token) {
      correctedAny = true;
      // Confidence is the evidence margin over the literal spelling, not the
      // raw score: a barely-better candidate must not act like a certain one.
      const margin = Math.max(0, bestScore - Math.max(literalEvidence, secondScore));
      confidenceSum += Math.min(1, margin * 6);
      confidenceCount += 1;
      if (!strongest || bestScore > strongest.score) {
        strongest = { from: token, to: bestToken, score: bestScore };
      }
    }
    return bestToken;
  });

  // A complete phrase match is more specific than token patches ("blnding
  // lghts" -> "Blinding Lights" instead of "blinding lghts").
  const phraseCorrection = derivePhraseCorrection();
  if (phraseCorrection) return phraseCorrection;

  if (!correctedAny || !strongest) return null;
  const chosen: { from: string; to: string; score: number } = strongest;
  return {
    corrected: correctedTokens.join(' '),
    confidence: Math.min(1, confidenceSum / Math.max(1, confidenceCount)),
    from: chosen.from,
    to: chosen.to,
  };
}

/** Extra points when title and artist both match the same query words. */
const REPEATED_MATCH_BONUS = 10;

/** Exact identifier matches (ISRC or MusicBrainz recording MBID) outrank text. */
function identifierBoost(query: string, track: CanonicalTrack): { score: number; reason?: string } {
  const compactQuery = query.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const compactIsrc = track.isrc?.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (compactIsrc && compactQuery === compactIsrc) {
    return { score: 200, reason: 'isrc_identifier_match' };
  }
  const mbid = track.providerIds['musicbrainz']?.toLowerCase();
  if (mbid && query.trim().toLowerCase() === mbid) {
    return { score: 200, reason: 'musicbrainz_identifier_match' };
  }
  return { score: 0 };
}

/**
 * Scores a track against the parsed search query using transparent,
 * deterministic signals: title tiers, artist identity, token coverage, album
 * relevance, version awareness, identifier matches and provider confidence.
 */
export function scoreTrack(query: string | ParsedSearchQuery, track: CanonicalTrack): ScoredTrack {
  const parsed = typeof query === 'string' ? parseQuery(query) : query;
  const qNorm = parsed.normalized;
  const qTokens = parsed.tokens.filter((token) => !SEARCH_STOPWORDS.has(token));
  const { name: titleName, credits } = splitTitleCredits(track.title);
  const titleNorm = normalizeText(titleName);
  const writtenTitleNorm = normalizeText(track.title);
  const baseTitleNorm = extractBaseStem(track.title);
  const creditNorms = credits.map((name) => normalizeText(name)).filter(Boolean);
  const creditTokens = creditNorms.flatMap((name) => name.split(' '));
  const artistNorms = track.artists.map((artist) => normalizeText(artist.name));
  const artistMatchNorms: string[] = [];
  const seenArtistNorm = new Set<string>();
  for (const name of artistNorms) {
    for (const variant of artistAliases(name)) {
      const norm = normalizeText(variant);
      if (!norm || seenArtistNorm.has(norm)) continue;
      seenArtistNorm.add(norm);
      artistMatchNorms.push(norm);
    }
  }
  const primaryArtist = artistNorms[0] ?? '';
  const albumTitle = normalizeText(track.album?.title ?? '');
  const albumArtist = normalizeText(track.album?.artist?.name ?? '');
  const trackVersions = [
    ...new Set([
      ...detectVersions(track.title),
      ...(track.album?.title ? detectVersions(track.album.title) : []),
    ]),
  ];
  const titleTokens = tokenize(titleName);
  // Guests count as artists: "embrace it sexyy red" names a song and a singer.
  const artistTokens = [
    ...artistMatchNorms.flatMap((name) => name.split(' ').filter(Boolean)),
    ...creditTokens,
  ];
  const requestedFamilies = parsed.requestedVersion
    ? versionFamilies([parsed.requestedVersion])
    : [];
  const hasRequestedVersion = versionFamilies(trackVersions).some((family) =>
    requestedFamilies.includes(family)
  );

  let score = 0;
  const matchReasons: string[] = [];
  let titleMatched = false;
  let artistMatched = false;
  // Query words the title does not contain. When there are none, the title
  // already explains the whole query, and an artist or album that repeats the
  // same words ("Hells Bells" by a band called Hells Bells) proves nothing more.
  const unexplainedByTitle = qTokens.filter((token) => tokenMatchScore(token, titleTokens) < 0.8);

  const identifier = identifierBoost(parsed.raw, track);
  if (identifier.reason) {
    score += identifier.score;
    matchReasons.push(identifier.reason);
  }

  // 1. Title tiers.
  if (qNorm && (titleNorm === qNorm || writtenTitleNorm === qNorm)) {
    score += 130;
    matchReasons.push('exact_title');
    titleMatched = true;
  } else if (qNorm && hasRequestedVersion && baseTitleNorm === extractBaseStem(parsed.raw)) {
    // "layla acoustic" and "Layla (Acoustic Live at MTV)": the same song in the
    // requested version, however the release spells the rest.
    score += 125;
    matchReasons.push('exact_version_title');
    titleMatched = true;
  } else if (
    qNorm &&
    parsed.requestedVersion &&
    trackVersions.length === 0 &&
    baseTitleNorm === extractBaseStem(parsed.raw)
  ) {
    // The original belongs in the list too, below the version asked for.
    score += 120;
    matchReasons.push('song_of_requested_version');
    titleMatched = true;
  } else if (qNorm && baseTitleNorm === qNorm) {
    score += 115;
    matchReasons.push('exact_base_title');
    titleMatched = true;
  } else if (qNorm && (titleNorm.startsWith(qNorm) || writtenTitleNorm.startsWith(qNorm))) {
    score += 90;
    matchReasons.push('title_starts_with');
    titleMatched = true;
  } else if (qNorm && titleNorm.includes(qNorm)) {
    score += 70;
    matchReasons.push('title_contains');
    titleMatched = true;
  } else if (qNorm && qTokens.length > 0) {
    const tokenScores = qTokens.map((token) => tokenMatchScore(token, titleTokens));
    const matched = tokenScores.filter((value) => value >= 0.8).length;
    if (matched === qTokens.length) {
      score += 55;
      matchReasons.push('title_all_tokens');
      titleMatched = true;
    } else if (matched > 0) {
      score += Math.round(40 * (matched / qTokens.length));
      matchReasons.push('title_token_match');
      titleMatched = true;
    } else {
      const best = Math.max(0, ...tokenScores);
      if (best >= 0.75) {
        score += Math.round(best * 35);
        matchReasons.push('title_fuzzy');
        titleMatched = true;
      }
    }
  }

  // 1b. Whole-title fuzzy similarity catches multi-word typos that token
  // matching cannot ("blnding lghts"), while staying below the exact/prefix
  // tiers so a typo can never outrank a correct spelling.
  if (!titleMatched && qNorm) {
    const titleFuzzy = Math.max(
      similarityFrom(FUZZY_MATCH, qNorm, titleNorm),
      similarityFrom(FUZZY_MATCH, qNorm, baseTitleNorm)
    );
    if (titleFuzzy > 0) {
      score += Math.round(60 * titleFuzzy);
      matchReasons.push('title_fuzzy_similarity');
      titleMatched = true;
    }
  }
  // Cross-script title matching ("tamally maak" vs "تملي معاك"). Only fires
  // when the two sides use different scripts. A complete match is the same title
  // in other letters, so it sits just below an exact one; partial matches stay
  // below every literal tier. Short titles collide too easily without vowels.
  if (!titleMatched && qNorm) {
    const titleTranslit = Math.max(
      transliterationSimilarity(qNorm, titleNorm),
      transliterationSimilarity(qNorm, baseTitleNorm)
    );
    if (titleTranslit >= 0.75) {
      score += titleTranslit === 1 && qNorm.length >= 6 ? 125 : Math.round(45 * titleTranslit);
      matchReasons.push('title_transliteration');
      titleMatched = true;
    }
  }

  // 2. Artist identity.
  const titlePoints = score - identifier.score;
  if (qNorm && primaryArtist === qNorm) {
    score += 95;
    matchReasons.push('exact_artist');
    artistMatched = true;
  } else if (qNorm && artistMatchNorms.includes(qNorm)) {
    score += 88;
    matchReasons.push('exact_artist_alias');
    artistMatched = true;
  } else if (
    qNorm &&
    artistMatchNorms.some((name) => name.startsWith(qNorm) || qNorm.startsWith(name))
  ) {
    score += 55;
    matchReasons.push('artist_prefix_match');
    artistMatched = true;
  } else if (qNorm && artistMatchNorms.some((name) => name.includes(qNorm))) {
    score += 45;
    matchReasons.push('artist_contains');
    artistMatched = true;
  } else if (qNorm && creditNorms.includes(qNorm)) {
    score += 60;
    matchReasons.push('featured_artist');
    artistMatched = true;
  } else if (qNorm && qTokens.length > 0) {
    const tokenScores = qTokens.map((token) => tokenMatchScore(token, artistTokens));
    const matched = tokenScores.filter((value) => value >= 0.8).length;
    if (matched === qTokens.length) {
      score += 35;
      matchReasons.push('artist_all_tokens');
      artistMatched = true;
    } else if (matched > 0) {
      score += Math.round(30 * (matched / qTokens.length));
      matchReasons.push('artist_token_match');
      artistMatched = true;
    }
  }
  if (!artistMatched && qNorm && artistMatchNorms.length > 0) {
    const artistFuzzy = Math.max(
      0,
      ...artistMatchNorms.map((name) => similarityFrom(FUZZY_MATCH, qNorm, name))
    );
    if (artistFuzzy > 0) {
      score += Math.round(48 * artistFuzzy);
      matchReasons.push('artist_fuzzy_similarity');
      artistMatched = true;
    }
  }
  // Last artist resort: cross-script transliteration (Arabic name, Latin query
  // or the reverse). Same-script pairs return 0, so this never loosens them.
  if (!artistMatched && qNorm && artistMatchNorms.length > 0) {
    const translit = Math.max(
      0,
      ...artistMatchNorms.map((name) => transliterationSimilarity(qNorm, name))
    );
    if (translit >= 0.75) {
      score += Math.round(40 * translit);
      matchReasons.push('artist_transliteration');
      artistMatched = true;
    }
  }

  // "el bakht wegz" and "البخت" by Wegz: the words left over beside the singer
  // are the title in other letters.
  if (!titleMatched && artistMatched) {
    const rest = qTokens.filter((token) => tokenMatchScore(token, artistTokens) < 0.8).join(' ');
    if (rest && transliterationSimilarity(rest, baseTitleNorm) >= 0.9) {
      score += 55;
      matchReasons.push('title_transliteration');
      titleMatched = true;
    }
  }

  const titleExplainsQuery =
    titleMatched && titlePoints > 0 && qTokens.length > 0 && unexplainedByTitle.length === 0;
  const artistExplainsQuery =
    artistMatched && qTokens.every((token) => tokenMatchScore(token, artistTokens) >= 0.8);
  if (titleMatched && artistMatched && (titleExplainsQuery || artistExplainsQuery)) {
    // Count the better of the two matches, plus a little for a full name match.
    const artistPoints = score - identifier.score - titlePoints;
    score =
      identifier.score +
      Math.max(titlePoints, artistPoints) +
      // Sharing just a word ("The Northern Lights Quintet") earns nothing.
      (isExactArtistMatch(matchReasons)
        ? Math.min(REPEATED_MATCH_BONUS, titlePoints, artistPoints)
        : 0);
  }

  // 3. Structured "Artist - Title" hints.
  if (parsed.hasArtistSeparator && parsed.titleHint && parsed.artistHint) {
    const hintTitleSim = Math.max(
      similarityFrom(0.7, parsed.titleHint, titleNorm),
      similarityFrom(0.7, parsed.titleHint, primaryArtist)
    );
    const hintArtistSim = Math.max(
      similarityFrom(0.7, parsed.artistHint, primaryArtist),
      similarityFrom(0.7, parsed.artistHint, titleNorm)
    );
    if (hintTitleSim > 0.8 && hintArtistSim > 0.7) {
      score += 80;
      matchReasons.push('structured_hint_match');
      titleMatched = true;
      artistMatched = true;
    }
  }

  // 4. Artist + title combination ("hello adele"): each side must supply words
  // of the query that the other is missing.
  if (
    titleMatched &&
    artistMatched &&
    !titleExplainsQuery &&
    !artistExplainsQuery &&
    qTokens.length > 1
  ) {
    // One shared word out of a long title and one out of a band name is a
    // coincidence, so the bonus shrinks unless the query covers either name.
    const queryCovers = (words: string[]): number => {
      const meaningful = words.filter(isMeaningfulToken);
      if (meaningful.length === 0) return 1;
      return meaningful.filter((word) => parsed.tokens.includes(word)).length / meaningful.length;
    };
    // Names matched as a whole (fuzzy, cross-script) have no matching words.
    const matchedByWords =
      matchReasons.includes('artist_token_match') &&
      !matchReasons.includes('structured_hint_match');
    const coverage = matchedByWords
      ? Math.max(
          queryCovers(baseTitleNorm.split(' ')),
          ...[...artistMatchNorms, ...creditNorms].map((name) => queryCovers(name.split(' ')))
        )
      : 1;
    const comboBonus = Math.round((90 + Math.min(60, qTokens.length * 15)) * coverage);
    score += comboBonus;
    matchReasons.push(`artist_and_title_combo(+${comboBonus})`);
  }

  // 5. Compact match handles punctuation ("OT$HA" -> "otsha").
  const compactQuery = compactText(parsed.raw);
  const compactTitle = compactText(track.title);
  if (compactTitle === compactQuery && !matchReasons.includes('exact_title')) {
    score += 95;
    matchReasons.push('compact_title_match');
  }

  // "acdc thunder struck": the singer and the song, only split differently.
  if (
    !matchReasons.some((reason) => reason.startsWith('artist_and_title_combo')) &&
    compactQuery.length >= 8 &&
    [compactTitle, extractBaseStem(track.title).replace(/ /g, '')].some((title) =>
      artistMatchNorms.some((name) => {
        const singer = name.replace(/ /g, '');
        return (
          title !== singer && (compactQuery === singer + title || compactQuery === title + singer)
        );
      })
    )
  ) {
    score = Math.max(score, 220);
    matchReasons.push('artist_and_title_combo(compact)');
    titleMatched = true;
    artistMatched = true;
  }

  // 6. Album / release relevance, unless the title already says the same.
  if (qNorm && albumTitle && !titleExplainsQuery) {
    if (albumTitle === qNorm) {
      score += 25;
      matchReasons.push('album_exact');
    } else if (albumTitle.includes(qNorm) || qNorm.includes(albumTitle)) {
      score += 15;
      matchReasons.push('album_match');
    } else {
      const albumFuzzy = similarityFrom(0.8, qNorm, albumTitle);
      if (albumFuzzy > 0) {
        score += Math.round(12 * albumFuzzy);
        matchReasons.push('album_fuzzy_match');
      }
    }
  }
  if (qNorm && albumArtist && albumArtist === qNorm && !titleExplainsQuery) {
    score += 10;
    matchReasons.push('album_artist_match');
  }

  // 7. Version awareness: distinct versions stay distinct.
  if (parsed.requestedVersion) {
    if (hasRequestedVersion) {
      score += 80;
      matchReasons.push(`requested_version_match(${parsed.requestedVersion})`);
      // "(Remix) (Instrumental)" is the remix, but not the one to play first.
      if (
        versionFamilies(trackVersions).some(
          (family) =>
            !requestedFamilies.includes(family) &&
            ['cover', 'karaoke', 'instrumental', 'sped up', 'slowed'].includes(family)
        ) &&
        !unexplainedByTitle.length
      ) {
        score -= 35;
        matchReasons.push('extra_version');
      }
    } else if (trackVersions.length > 0) {
      score -= 90;
      matchReasons.push(`version_mismatch(${trackVersions.join('+')})`);
    } else {
      score -= 30;
      matchReasons.push('missing_requested_version');
    }
  } else if (
    // Typing the guest's name asks for the version they are on.
    trackVersions.length > 0 &&
    !unexplainedByTitle.some((token) => tokenMatchScore(token, creditTokens) >= 0.8)
  ) {
    const families = versionFamilies(trackVersions);
    if (families.some((family) => ['remix', 'mashup', 'sped up', 'slowed'].includes(family))) {
      score -= 45;
      matchReasons.push(`penalize_unrequested_${trackVersions.join('+')}`);
    } else if (
      families.some((family) =>
        ['live', 'cover', 'karaoke', 'instrumental', 'acoustic'].includes(family)
      )
    ) {
      score -= 35;
      matchReasons.push(`penalize_unrequested_${trackVersions.join('+')}`);
    } else {
      score -= 10;
      matchReasons.push(`minor_version_penalty(${trackVersions.join('+')})`);
    }
  }

  // 7b. Cover/tribute/karaoke acts are rarely what a bare title query means.
  // This is a small nudge, never a filter: when the user asks for a cover the
  // version logic above already dominates.
  if (!parsed.requestedVersion) {
    const noveltyAct = artistNorms.some((name) =>
      /karaoke|tribute|cover band|made famous|in the style of/.test(name)
    );
    if (noveltyAct) {
      score -= 25;
      matchReasons.push('cover_act_penalty');
    }
  }

  // 8. Penalize unrelated extra query tokens. tokenMatchScore already gates
  // weak matches, so a typo-tolerant hit is not punished twice. A query that
  // is fully explained by a cross-script artist name is not "unrelated extra
  // tokens": without this, matching "Amr Diab" to "عمرو دياب" scored 0.
  const explainedByTransliteratedArtist =
    qNorm.length > 0 &&
    artistMatchNorms.some((name) => transliterationSimilarity(qNorm, name) >= 0.75);
  // A cross-script title match already explains every token: the Latin query
  // cannot token-match Arabic letters, but the consonant skeletons agree.
  const explainedByTransliteration =
    explainedByTransliteratedArtist || matchReasons.includes('title_transliteration');
  let unmatchedTokens = 0;
  for (const token of parsed.tokens.filter(isMeaningfulToken)) {
    const best = Math.max(
      tokenMatchScore(token, titleTokens),
      tokenMatchScore(token, artistTokens)
    );
    if (best === 0) unmatchedTokens += 1;
  }
  // An identifier query (ISRC) never appears in the title or artist.
  if (
    unmatchedTokens > 0 &&
    !explainedByTransliteration &&
    !identifier.reason &&
    !matchReasons.includes('artist_and_title_combo(compact)')
  ) {
    score -= unmatchedTokens * 60;
    matchReasons.push(`unmatched_tokens(-${unmatchedTokens * 60})`);
  }

  // 9. Metadata completeness and provider confidence (tiny tie-breakers).
  if (track.album?.title && track.album.title !== 'Unknown Album') score += 5;
  if (track.artworkUrl) score += 5;
  if (track.durationMs > 30000 && track.durationMs < 1200000) score += 5;
  const providerCount = Object.keys(track.providerIds).length;
  if (providerCount > 1) {
    const boost = Math.min(6, (providerCount - 1) * 2);
    score += boost;
    matchReasons.push(`provider_confidence(+${boost})`);
  }
  if (track.isrc) score += 2;

  // 10. Confidence classification.
  let confidence: SearchConfidence = 'low';
  if (
    score >= 160 ||
    matchReasons.includes('exact_title') ||
    matchReasons.some((reason) => reason.startsWith('artist_and_title_combo'))
  ) {
    confidence = 'high';
  } else if (
    score >= 80 ||
    matchReasons.includes('exact_artist') ||
    matchReasons.includes('title_starts_with')
  ) {
    confidence = 'medium';
  }

  return {
    track,
    score: Math.max(0, score),
    confidence,
    matchReasons,
  };
}

/**
 * Scores a playlist against the search query.
 */
export function scorePlaylist(query: string, playlist: CanonicalPlaylist): number {
  // "gym playlist" asks for the same lists as "gym".
  const qNorm = withoutPlaylistWord(normalizeText(query));
  const nameNorm = withoutPlaylistWord(normalizeText(playlist.name));
  // People write "rap caviar", the list is called "RapCaviar".
  const q = qNorm.replace(/ /g, '');
  const name = nameNorm.replace(/ /g, '');
  let s = 0;
  if (name === q) s += 120;
  else if (nameNorm.startsWith(qNorm) || (q.length >= 5 && name.startsWith(q))) s += 85;
  else if (nameNorm.includes(qNorm) || (q.length >= 5 && name.includes(q))) s += 60;
  else if (qNorm) {
    const fuzzy = similarityFrom(FUZZY_MATCH, qNorm, nameNorm);
    if (fuzzy > 0) s += Math.round(55 * fuzzy);
  }

  if (qNorm && playlist.owner?.name) {
    const owner = normalizeText(playlist.owner.name);
    if (owner === qNorm) s += 25;
    else if (owner.includes(qNorm)) s += 10;
    else {
      const ownerFuzzy = similarityFrom(0.8, qNorm, owner);
      if (ownerFuzzy > 0) s += Math.round(18 * ownerFuzzy);
    }
  }
  if (playlist.trackCount && playlist.trackCount > 0) {
    // A list of 14 songs is rarely the one people want.
    s += Math.min(20, Math.floor(playlist.trackCount / 5));
  }
  return s;
}

function withoutPlaylistWord(text: string): string {
  return (
    text
      .replace(/\bplaylists?\b/g, '')
      .replace(/ +/g, ' ')
      .trim() || text
  );
}

/** The most opened playlists have a few tens of millions of views. */
const PLAYLIST_VIEWS_LOG_MAX = 7.5;
/** Popularity assumed for a playlist nobody published a number for. */
const UNKNOWN_PLAYLIST_POPULARITY = 0.1;

/** Popularity of a playlist, 0..1. */
export function playlistPopularity(playlist: CanonicalPlaylist): number {
  if (playlist.viewCount === undefined) return UNKNOWN_PLAYLIST_POPULARITY;
  return Math.min(1, Math.log10(1 + playlist.viewCount) / PLAYLIST_VIEWS_LOG_MAX);
}

/**
 * Splits a title into (base stem, version key). Every version tag in a
 * version-signaling position is kept, so a remix of a live version never
 * collapses into the studio original, while a song literally titled
 * "Live Forever" stays an original recording.
 */
function versionKey(title: string): string {
  const tags = detectVersions(title);
  return tags.length > 0 ? tags.join('+') : 'original';
}

/**
 * Tags that mean the same version for matching purposes but are spelled
 * differently by providers ("Remastered 2011" vs a "remaster" request).
 */
function versionFamily(tag: string): string {
  if (tag === 'remaster' || tag === 'remastered') return 'remaster';
  if (tag === 'edit' || tag === 'radio edit') return 'edit';
  return tag;
}

function versionFamilies(tags: string[]): string[] {
  return [...new Set(tags.map(versionFamily))];
}

/**
 * Conservative text identity used when no strong identifier exists:
 * base title + lead artist + full version key. Exported so retrieval evidence
 * (provider position, query variant) can be attached to the same identity the
 * deduplicator uses.
 */
export function trackTextIdentity(track: CanonicalTrack): string {
  return `${extractBaseStem(track.title)}|${normalizeText(
    track.artists[0]?.name ?? ''
  )}|${versionKey(track.title)}`;
}

function isValidIsrc(isrc: string | undefined): isrc is string {
  if (!isrc) return false;
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc.trim().toUpperCase());
}

const POPULARITY_METADATA = ['deezerRank', 'audiusPlayCount', 'audiusFavoriteCount'] as const;

/** Copies of one song keep the popularity of the most popular copy. */
function mergeProviderMetadata(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...incoming, ...existing };
  for (const key of POPULARITY_METADATA) {
    const best = Math.max(numericMetadata(existing, key) ?? 0, numericMetadata(incoming, key) ?? 0);
    if (best > 0) result[key] = best;
  }
  return result;
}

/**
 * Merges and deduplicates track results from multiple providers.
 *
 * Identity priority:
 * 1. valid ISRC;
 * 2. MusicBrainz recording MBID;
 * 3. exact provider-specific identity;
 * 4. normalized base title + artist + full version key.
 *
 * Duration is never a merge criterion by itself: two different recordings of
 * the same song can share a duration to the second. Provider IDs are merged
 * onto the winner so playback/download source selection keeps every mapping.
 */
export function mergeAndDedupeTracks(tracks: CanonicalTrack[], query?: string): CanonicalTrack[] {
  const merged: CanonicalTrack[] = [];
  const byIsrc = new Map<string, number>();
  const byMbid = new Map<string, number>();
  const byProviderId = new Map<string, number>();
  const byTextKey = new Map<string, number>();

  const enrich = (existing: CanonicalTrack, incoming: CanonicalTrack): void => {
    // The first copy is the provider's best match (and the ISRC kept below is
    // its ISRC), so a later re-release must not replace its id.
    existing.providerIds = { ...incoming.providerIds, ...existing.providerIds };
    if (!existing.artworkUrl && incoming.artworkUrl) existing.artworkUrl = incoming.artworkUrl;
    if (!existing.previewUrl && incoming.previewUrl) existing.previewUrl = incoming.previewUrl;
    if (!existing.isrc && incoming.isrc) existing.isrc = incoming.isrc;
    if (!existing.album && incoming.album) existing.album = incoming.album;
    if (!existing.releaseDate && incoming.releaseDate) existing.releaseDate = incoming.releaseDate;
    if (!existing.providerMetadata && incoming.providerMetadata) {
      existing.providerMetadata = incoming.providerMetadata;
    } else if (incoming.providerMetadata) {
      existing.providerMetadata = mergeProviderMetadata(
        existing.providerMetadata ?? {},
        incoming.providerMetadata
      );
    }
    if (!existing.artists.length && incoming.artists.length) existing.artists = incoming.artists;
  };

  for (const track of tracks) {
    const candidates: number[] = [];
    const isrc = isValidIsrc(track.isrc) ? track.isrc.trim().toUpperCase() : undefined;
    const mbid = track.providerIds['musicbrainz'];
    if (isrc) {
      const hit = byIsrc.get(isrc);
      if (hit !== undefined) candidates.push(hit);
    }
    if (mbid) {
      const hit = byMbid.get(mbid);
      if (hit !== undefined) candidates.push(hit);
    }
    for (const [provider, providerId] of Object.entries(track.providerIds)) {
      // Provider ids are only unique inside their own provider: iTunes "42"
      // and Deezer "42" are different recordings.
      const hit = byProviderId.get(`${provider}:${providerId}`);
      if (hit !== undefined) candidates.push(hit);
    }

    const textKey = trackTextIdentity(track);
    const textHit = byTextKey.get(textKey);
    // Text-only identity is never used to merge tracks that carry conflicting
    // strong identifiers (e.g. different ISRCs).
    if (textHit !== undefined) {
      const existing = merged[textHit];
      const conflict =
        existing !== undefined &&
        ((isrc && isValidIsrc(existing.isrc) && existing.isrc.toUpperCase() !== isrc) ||
          (mbid &&
            existing.providerIds['musicbrainz'] &&
            existing.providerIds['musicbrainz'] !== mbid));
      if (!conflict) candidates.push(textHit);
    }

    const matchedIndex = candidates.length > 0 ? candidates[0] : undefined;
    if (matchedIndex !== undefined) {
      const existing = merged[matchedIndex];
      if (existing) enrich(existing, track);
      continue;
    }

    const newIndex = merged.length;
    merged.push({ ...track, providerIds: { ...track.providerIds } });
    if (isrc) byIsrc.set(isrc, newIndex);
    if (mbid) byMbid.set(mbid, newIndex);
    for (const [provider, providerId] of Object.entries(track.providerIds)) {
      const key = `${provider}:${providerId}`;
      if (!byProviderId.has(key)) byProviderId.set(key, newIndex);
    }
    if (!byTextKey.has(textKey)) byTextKey.set(textKey, newIndex);
  }

  if (query) {
    const parsed = parseQuery(query);
    return merged
      .map((track) => scoreTrack(parsed, track))
      .sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id))
      .map((entry) => entry.track);
  }

  return merged;
}

export interface PersonalizationSearchSignals {
  favoriteTrackIds?: ReadonlySet<string>;
  playedTrackIds?: ReadonlySet<string>;
  followedArtistNames?: ReadonlySet<string>;
  favoriteArtistNames?: ReadonlySet<string>;
  downloadedTrackIds?: ReadonlySet<string>;
  /** Songs the listener skips a lot; downranked, never hidden. */
  skippedTrackIds?: ReadonlySet<string>;
  thumbsDownTrackIds?: ReadonlySet<string>;
  hiddenTrackIds?: ReadonlySet<string>;
  /** Lower-cased artist names the listener hid. */
  hiddenArtistNames?: ReadonlySet<string>;
  enabled?: boolean;
}

/**
 * Deduplicates albums across multiple providers by matching normalized title and artist name.
 */
export function deduplicateAlbums(albums: CanonicalAlbum[]): CanonicalAlbum[] {
  const merged: CanonicalAlbum[] = [];
  const seen = new Map<string, number>();

  for (const album of albums) {
    const key = `${normalizeText(album.title)}|${normalizeText(album.artist?.name ?? '')}`;
    const existingIndex = seen.get(key);
    if (existingIndex !== undefined) {
      const existing = merged[existingIndex]!;
      merged[existingIndex] = {
        ...existing,
        artworkUrl: existing.artworkUrl || album.artworkUrl,
        providerIds: { ...existing.providerIds, ...album.providerIds },
        trackCount: Math.max(existing.trackCount, album.trackCount),
        releaseDate: existing.releaseDate || album.releaseDate,
        year: existing.year || album.year,
      };
    } else {
      seen.set(key, merged.length);
      merged.push({ ...album, providerIds: { ...album.providerIds } });
    }
  }

  return merged;
}

/**
 * Bounded personalization evidence for one track: favorites, plays, follows,
 * downloads lift; dislikes, skips and hides lower. It is only applied to rows
 * that already have baseline text relevance (>= 40), so an unrelated favorite
 * can never outrank an exact match.
 */
export function personalizationBoost(
  track: CanonicalTrack,
  signals?: PersonalizationSearchSignals,
  relevanceScore = 40
): number {
  if (!signals || signals.enabled === false || relevanceScore < 40) return 0;
  let boost = 0;
  if (signals.favoriteTrackIds?.has(track.id)) boost += 15;
  if (signals.playedTrackIds?.has(track.id)) boost += 10;
  if (signals.downloadedTrackIds?.has(track.id)) boost += 8;

  const leadArtist = track.artists[0]?.name.toLowerCase();
  if (leadArtist) {
    if (signals.favoriteArtistNames?.has(leadArtist)) boost += 10;
    else if (signals.followedArtistNames?.has(leadArtist)) boost += 8;
    if (signals.hiddenArtistNames?.has(leadArtist)) boost -= 25;
  }
  // Negative feedback lowers a result but never removes it: search must still
  // be able to find a song the listener asked to stop recommending.
  if (signals.thumbsDownTrackIds?.has(track.id)) boost -= 20;
  if (signals.skippedTrackIds?.has(track.id)) boost -= 8;
  if (signals.hiddenTrackIds?.has(track.id)) boost -= 25;
  return Math.max(-30, Math.min(25, boost));
}

/**
 * Personalizes already-ranked rows without re-scoring their text.
 *
 * Rows are sorted by the catalog score, then only rows inside the same
 * [band] (default 25 points) may trade places. A clearly stronger textual
 * match is therefore never displaced, and the catalog's correction/provider
 * evidence stays the primary ordering. Ties keep the input order (the catalog
 * already broke them deterministically), so repeated searches are stable.
 */
export function personalizeRankedTracks<T extends { track: CanonicalTrack; score: number }>(
  rows: T[],
  signals?: PersonalizationSearchSignals,
  options?: { band?: number }
): Array<T & { personalizationBoost: number }> {
  const band = Math.max(0, options?.band ?? 25);
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const result: Array<T & { personalizationBoost: number }> = [];
  let start = 0;
  while (start < sorted.length) {
    const anchor = sorted[start]!;
    let end = start + 1;
    while (end < sorted.length && anchor.score - sorted[end]!.score <= band) end += 1;
    const group = sorted.slice(start, end).map((row, indexInGroup) => {
      const boost = personalizationBoost(row.track, signals, row.score);
      return { row, boost, finalScore: row.score + boost, index: start + indexInGroup };
    });
    group.sort((a, b) => b.finalScore - a.finalScore || a.index - b.index);
    for (const entry of group) {
      result.push({
        ...entry.row,
        score: entry.finalScore,
        personalizationBoost: entry.boost,
      });
    }
    start = end;
  }
  return result;
}

/**
 * Ranks tracks by combining base search relevance with subtle personalization signals.
 * Guarantees that exact text matches always dominate, while giving a controlled boost
 * to user favorites, previous plays, and followed artists within competitive matches.
 */
export function rankPersonalizedTracks(
  query: string,
  tracks: CanonicalTrack[],
  signals?: PersonalizationSearchSignals
): ScoredTrack[] {
  const parsed = parseQuery(query);

  const scoredList = tracks.map((track) => {
    const scored = scoreTrack(parsed, track);
    const boost = personalizationBoost(track, signals, scored.score);

    return {
      track: scored.track,
      score: scored.score + boost,
      confidence: scored.confidence,
      matchReasons:
        boost > 0 ? [...scored.matchReasons, `personal_affinity(+${boost})`] : scored.matchReasons,
    };
  });

  return scoredList.sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id));
}
