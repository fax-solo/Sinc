/**
 * Query planning for catalog search.
 *
 * Turns one raw user string into a bounded, ordered set of retrieval requests
 * with an explicit intent, script and reason per request. The plan never sends
 * every variant to every provider: callers execute the literal request first,
 * assess what came back, and only then spend the fallback budget.
 */
import type { MusicProviderId } from '../providers/index.js';
import { aliasQueryVariants, hasArtistAliases } from './searchAliases.js';
import {
  detectVersion,
  extractBaseStem,
  isSearchStopword,
  parseQuery,
  suggestSpelling,
} from './search.js';
import { normalizeText, tokenize } from './text.js';

export type SearchScript = 'latin' | 'arabic' | 'mixed' | 'other';
export type SearchIntent = 'identifier' | 'track' | 'artist' | 'album' | 'playlist' | 'mixed';
export type PlannedEntityType = 'tracks' | 'artists' | 'albums' | 'playlists';
export type PlannedQueryKind =
  | 'literal'
  | 'normalized'
  | 'structured'
  | 'corrected'
  | 'prefix'
  | 'alias'
  | 'version'
  | 'fallback';

/** One bounded retrieval request in a search plan. */
export interface PlannedQuery {
  query: string;
  kind: PlannedQueryKind;
  reason: string;
  /** Lower runs first; the literal query is always 0. */
  priority: number;
  entityTypes: PlannedEntityType[];
  providers: MusicProviderId[];
  /** Maximum provider calls this request may spend. */
  budget: number;
}

export interface SearchPlan {
  raw: string;
  normalized: string;
  tokens: string[];
  script: SearchScript;
  intent: SearchIntent;
  category: PlannedEntityType | 'all';
  requestedVersion?: string;
  artistHint?: string;
  titleHint?: string;
  /** The trailing token may still be half-typed. */
  likelyIncomplete: boolean;
  queries: PlannedQuery[];
}

export interface QueryPlanInput {
  query: string;
  category?: PlannedEntityType | 'all';
  mode?: 'live' | 'full';
  /** Local/library vocabulary used for evidence-backed typo corrections. */
  vocabulary?: Iterable<string>;
  /** Hard cap on how many query variants a plan may contain (literal included). */
  maxVariants?: number;
}

/** Catalog providers that can answer each entity type today. */
const PROVIDERS_BY_ENTITY: Record<PlannedEntityType, MusicProviderId[]> = {
  tracks: ['itunes', 'deezer', 'audius'],
  artists: ['itunes', 'deezer', 'audius'],
  albums: ['itunes', 'deezer'],
  playlists: ['deezer', 'audius'],
};

const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/u;
const LATIN_SCRIPT = /[A-Za-z]/;

export function detectScript(text: string): SearchScript {
  const arabic = ARABIC_SCRIPT.test(text);
  const latin = LATIN_SCRIPT.test(text);
  if (arabic && latin) return 'mixed';
  if (arabic) return 'arabic';
  if (latin) return 'latin';
  return 'other';
}

/**
 * Strong identifiers are matched verbatim by the ranking layer. Recognising
 * them early keeps the planner from "correcting" an ISRC or MBID.
 */
export function looksLikeIdentifier(text: string): boolean {
  const compact = text.trim();
  if (!compact) return false;
  if (/^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/.test(compact)) return true; // ISRC
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(compact)) return true; // MBID
  if (/^(itunes|deezer|audius|musicbrainz):\S+$/i.test(compact)) return true; // provider id
  return false;
}

function categoryTypes(
  category: PlannedEntityType | 'all',
  mode: 'live' | 'full'
): PlannedEntityType[] {
  if (category !== 'all') return [category];
  return mode === 'live' ? ['tracks'] : ['tracks', 'artists', 'albums', 'playlists'];
}

function intentFor(
  raw: string,
  category: PlannedEntityType | 'all',
  hasSeparator: boolean,
  requestedVersion: string | undefined
): SearchIntent {
  if (looksLikeIdentifier(raw)) return 'identifier';
  if (category !== 'all') {
    switch (category) {
      case 'tracks':
        return 'track';
      case 'artists':
        return 'artist';
      case 'albums':
        return 'album';
      case 'playlists':
        return 'playlist';
    }
  }
  if (requestedVersion) return 'track';
  if (hasSeparator) return 'mixed';
  const norm = normalizeText(raw);
  if (hasArtistAliases(norm)) return 'artist';
  return 'mixed';
}

function budgetFor(entityTypes: PlannedEntityType[]): number {
  return entityTypes.reduce((total, type) => total + PROVIDERS_BY_ENTITY[type].length, 0);
}

function providersFor(entityTypes: PlannedEntityType[]): MusicProviderId[] {
  const providers = new Set<MusicProviderId>();
  for (const type of entityTypes) {
    for (const provider of PROVIDERS_BY_ENTITY[type]) providers.add(provider);
  }
  return [...providers];
}

/**
 * The one generic relaxed query used when the literal query returned nothing:
 * a structured "Artist - Title" query falls back to its title half, a
 * multi-word query to its longest distinctive token. A single misspelled token
 * has no safe generic expansion.
 */
export function fallbackQueryFor(query: string): string | null {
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

/** Drops a possibly half-typed trailing token, keeping the rest of the query. */
export function prefixQueryFor(query: string): string | null {
  const tokens = tokenize(query);
  if (tokens.length < 2) return null;
  const last = tokens[tokens.length - 1] ?? '';
  if (last.length < 3) return null;
  const prefix = tokens.slice(0, -1).join(' ');
  return prefix.length >= 2 && prefix !== normalizeText(query) ? prefix : null;
}

export function planSearch(input: QueryPlanInput): SearchPlan {
  const raw = input.query.trim();
  const normalized = normalizeText(raw);
  const tokens = tokenize(raw);
  const category = input.category ?? 'all';
  const mode = input.mode ?? 'full';
  const parsed = parseQuery(raw);
  const requestedVersion = detectVersion(raw) ?? undefined;
  const likelyIncomplete =
    mode === 'live' && !parsed.hasArtistSeparator && (tokens[tokens.length - 1]?.length ?? 0) >= 3;
  const intent = intentFor(raw, category, parsed.hasArtistSeparator, requestedVersion);
  const entityTypes = categoryTypes(category, mode);
  const maxVariants = Math.max(1, input.maxVariants ?? 4);
  const queries: PlannedQuery[] = [];
  const seen = new Set<string>();

  const push = (
    query: string | null | undefined,
    kind: PlannedQueryKind,
    reason: string,
    priority: number
  ): void => {
    if (!query) return;
    const value = query.trim();
    const key = normalizeText(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    queries.push({
      query: value,
      kind,
      reason,
      priority,
      entityTypes,
      providers: providersFor(entityTypes),
      budget: budgetFor(entityTypes),
    });
  };

  push(raw, 'literal', 'user query sent verbatim', 0);

  // A normalized variant only helps when punctuation/case actually changed
  // the string a provider would match on.
  const lowerRaw = raw.toLowerCase();
  if (normalized && normalized !== lowerRaw) {
    push(normalized, 'normalized', 'punctuation/case-insensitive form', 1);
  }

  // Alias variants are verified identities, not guesses.
  const aliasVariant = aliasQueryVariants(raw, 1)[0];
  if (aliasVariant) {
    push(aliasVariant, 'alias', 'verified artist alias', 2);
  }

  // Corrections need local evidence and never touch short/ambiguous words.
  if (input.vocabulary && normalized.length >= 5 && !looksLikeIdentifier(raw)) {
    const corrected = suggestSpelling(raw, input.vocabulary);
    if (corrected && normalizeText(corrected) !== normalized) {
      push(corrected, 'corrected', 'local vocabulary typo correction', 2);
    }
  }

  if (parsed.hasArtistSeparator) {
    push(parsed.titleHint, 'structured', 'structured title half', 3);
  }

  if (requestedVersion) {
    const base = extractBaseStem(raw);
    if (base && base !== normalized) {
      push(base, 'version', 'version term stripped to find the recording', 3);
    }
  }

  if (likelyIncomplete) {
    push(prefixQueryFor(raw), 'prefix', 'incomplete trailing token', 3);
  }

  push(fallbackQueryFor(raw), 'fallback', 'longest distinctive token', 4);

  return {
    raw,
    normalized,
    tokens,
    script: detectScript(raw),
    intent,
    category,
    ...(requestedVersion ? { requestedVersion } : {}),
    ...(parsed.artistHint ? { artistHint: parsed.artistHint } : {}),
    ...(parsed.titleHint ? { titleHint: parsed.titleHint } : {}),
    likelyIncomplete,
    queries: queries.sort((a, b) => a.priority - b.priority).slice(0, maxVariants),
  };
}

export interface RetrievalAssessment {
  quality: 'strong' | 'weak' | 'empty';
  bestScore: number;
  strongMatches: number;
  shouldExpand: boolean;
  reason: string;
}

/**
 * Decides whether the literal round already found something worth stopping
 * for. Scores are the ranking layer's own base relevance, so the threshold is
 * expressed in that scale rather than an arbitrary provider rank.
 *
 * Expansion contract:
 * - a strong exact match stops immediately;
 * - a supported correction may expand on a weak *or* empty round;
 * - an empty round without a correction may use one safe fallback;
 * - a weak round without a correction does not expand (no blind guessing);
 * - a provider failure is never treated as an empty answer, so it never
 *   triggers the empty-round fallback. A correction is evidence of its own
 *   and may still be tried.
 */
export function assessCandidateQuality(input: {
  scores: number[];
  exactMatches?: number;
  correction?: string | null;
  hasProviderFailure?: boolean;
}): RetrievalAssessment {
  const bestScore = input.scores.reduce((best, score) => Math.max(best, score), 0);
  const strongMatches = input.scores.filter((score) => score >= 110).length;
  const exactMatches = input.exactMatches ?? 0;
  const quality: RetrievalAssessment['quality'] =
    exactMatches > 0 || strongMatches > 0 || bestScore >= 110
      ? 'strong'
      : bestScore > 0
        ? 'weak'
        : 'empty';
  const hasCorrection = Boolean(input.correction);
  const shouldExpand =
    quality === 'strong'
      ? false
      : hasCorrection
        ? true
        : quality === 'empty' && !input.hasProviderFailure;
  const reason =
    quality === 'strong'
      ? 'literal round found a strong match'
      : hasCorrection
        ? `${
            quality === 'empty' ? 'empty result' : 'weak match'
          }; expand with the supported correction`
        : input.hasProviderFailure
          ? 'provider failed; not treated as an empty result'
          : quality === 'empty'
            ? 'empty result; safe fallback allowed'
            : 'weak match without correction; do not expand';
  return { quality, bestScore, strongMatches, shouldExpand, reason };
}

export interface LiveEntityEvidence {
  artistScore: number;
  titleScore: number;
  albumScore: number;
}

/**
 * Live All-tab entity intent: only ask for an artist/album entity when the
 * retrieved tracks actually support that reading. This keeps typing from
 * querying every provider for every keystroke.
 */
export function inferLiveEntityIntent(
  plan: SearchPlan,
  evidence: LiveEntityEvidence
): 'artist' | 'album' | null {
  if (plan.category !== 'all') return null;
  if (plan.intent === 'artist' && evidence.artistScore > 0) return 'artist';
  if (evidence.artistScore > evidence.titleScore && evidence.artistScore > 0) return 'artist';
  if (plan.intent === 'album' && evidence.albumScore > 0) return 'album';
  if (evidence.albumScore > evidence.titleScore && evidence.albumScore > 0) return 'album';
  return null;
}
