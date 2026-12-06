/**
 * Intelligent Music Search Engine Core:
 * - Query parsing & tokenization
 * - Version / variant detection
 * - Multi-factor relevance scoring
 * - Confidence estimation
 * - Smart track deduplication with provider ID merging
 */

import type { CanonicalAlbum, CanonicalPlaylist, CanonicalTrack } from '../types/index.js';
import { compactText, normalizeText, tokenize } from './text.js';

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

/**
 * Detects version tags only where they actually signal a version: inside
 * parentheses/brackets, after a dash, or as a trailing word. A song literally
 * titled "Live Forever" is not a live version.
 */
export function detectVersion(text: string): string | null {
  if (!text) return null;
  const norm = normalizeText(text);
  const groups = [...text.matchAll(/[([{]([^)\]}]*)[)\]}]/g)].map((match) =>
    normalizeText(match[1] ?? '')
  );
  const dashIndex = norm.lastIndexOf(' - ');
  const tail = dashIndex >= 0 ? norm.slice(dashIndex + 3) : '';
  for (const tag of KNOWN_VERSION_TAGS) {
    const normalizedTag = normalizeText(tag);
    if (!normalizedTag) continue;
    if (groups.some((group) => group.includes(normalizedTag))) return tag;
    if (tail.includes(normalizedTag)) return tag;
    if (norm.endsWith(` ${normalizedTag}`)) return tag;
  }
  return null;
}

/**
 * Strips parentheticals and a trailing version tag to extract the core stem.
 * Unlike a blind keyword strip, "Live Forever" keeps its title.
 */
export function extractBaseStem(title: string): string {
  const withoutParens = title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
  let norm = normalizeText(withoutParens);
  for (const tag of KNOWN_VERSION_TAGS) {
    const normalizedTag = normalizeText(tag);
    if (normalizedTag && norm.endsWith(` ${normalizedTag}`)) {
      norm = norm.slice(0, -(normalizedTag.length + 1));
      break;
    }
  }
  return norm.trim().replace(/\s+/g, ' ');
}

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
 * Shared name relevance for artists, albums and playlists. Mirrors the track
 * title tiers (exact > prefix > contains > token > fuzzy) so every search
 * category benefits from the same typo tolerance.
 */
export function scoreEntityName(query: string, name: string): number {
  const q = normalizeText(query);
  const n = normalizeText(name);
  if (!q || !n) return 0;
  if (n === q) return 100;
  if (n.startsWith(q)) return 85;
  if (q.startsWith(n) && n.length >= 3) return 78;
  if (n.includes(q)) return 65;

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

  const fuzzy = stringSimilarity(q, n);
  return fuzzy >= 0.75 ? Math.round(45 * fuzzy) : 0;
}

/**
 * "Did you mean" over a local vocabulary (library, downloads, followed
 * artists...). Only tokens long enough for a typo to be meaningful are
 * corrected, and only when the match is clearly better than the input.
 * Returns null when nothing should change, so callers never issue a
 * redundant provider request.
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
    let best = token;
    let bestSimilarity = 0.8;
    for (const candidate of candidates) {
      if (Math.abs(candidate.length - token.length) > 2) continue;
      const similarity = tokenSimilarity(token, candidate);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        best = candidate;
      }
    }
    if (best !== token) changed = true;
    return best;
  });

  return changed ? corrected.join(' ') : null;
}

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
  const titleNorm = normalizeText(track.title);
  const baseTitleNorm = extractBaseStem(track.title);
  const artistNorms = track.artists.map((artist) => normalizeText(artist.name));
  const primaryArtist = artistNorms[0] ?? '';
  const albumTitle = normalizeText(track.album?.title ?? '');
  const albumArtist = normalizeText(track.album?.artist?.name ?? '');
  const trackVersion =
    detectVersion(track.title) ?? (track.album?.title ? detectVersion(track.album.title) : null);
  const titleTokens = tokenize(track.title);
  const artistTokens = artistNorms.flatMap((name) => name.split(' ').filter(Boolean));

  let score = 0;
  const matchReasons: string[] = [];
  let titleMatched = false;
  let artistMatched = false;

  const identifier = identifierBoost(parsed.raw, track);
  if (identifier.reason) {
    score += identifier.score;
    matchReasons.push(identifier.reason);
  }

  // 1. Title tiers.
  if (qNorm && titleNorm === qNorm) {
    score += 130;
    matchReasons.push('exact_title');
    titleMatched = true;
  } else if (qNorm && baseTitleNorm === qNorm) {
    score += 115;
    matchReasons.push('exact_base_title');
    titleMatched = true;
  } else if (qNorm && titleNorm.startsWith(qNorm)) {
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
      stringSimilarity(qNorm, titleNorm),
      stringSimilarity(qNorm, baseTitleNorm)
    );
    if (titleFuzzy >= 0.75) {
      score += Math.round(60 * titleFuzzy);
      matchReasons.push('title_fuzzy_similarity');
      titleMatched = true;
    }
  }

  // 2. Artist identity.
  if (qNorm && primaryArtist === qNorm) {
    score += 95;
    matchReasons.push('exact_artist');
    artistMatched = true;
  } else if (qNorm && artistNorms.includes(qNorm)) {
    score += 80;
    matchReasons.push('exact_featured_artist');
    artistMatched = true;
  } else if (
    qNorm &&
    primaryArtist &&
    (primaryArtist.startsWith(qNorm) || qNorm.startsWith(primaryArtist))
  ) {
    score += 55;
    matchReasons.push('artist_prefix_match');
    artistMatched = true;
  } else if (qNorm && artistNorms.some((name) => name.includes(qNorm))) {
    score += 45;
    matchReasons.push('artist_contains');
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
  if (!artistMatched && qNorm && artistNorms.length > 0) {
    const artistFuzzy = Math.max(0, ...artistNorms.map((name) => stringSimilarity(qNorm, name)));
    if (artistFuzzy >= 0.75) {
      score += Math.round(48 * artistFuzzy);
      matchReasons.push('artist_fuzzy_similarity');
      artistMatched = true;
    }
  }

  // 3. Structured "Artist - Title" hints.
  if (parsed.hasArtistSeparator && parsed.titleHint && parsed.artistHint) {
    const hintTitleSim = Math.max(
      stringSimilarity(parsed.titleHint, titleNorm),
      stringSimilarity(parsed.titleHint, primaryArtist)
    );
    const hintArtistSim = Math.max(
      stringSimilarity(parsed.artistHint, primaryArtist),
      stringSimilarity(parsed.artistHint, titleNorm)
    );
    if (hintTitleSim > 0.8 && hintArtistSim > 0.7) {
      score += 80;
      matchReasons.push('structured_hint_match');
      titleMatched = true;
      artistMatched = true;
    }
  }

  // 4. Artist + title combination.
  if (titleMatched && artistMatched && qTokens.length > 1) {
    const comboBonus = 90 + Math.min(60, qTokens.length * 15);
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

  // 6. Album / release relevance.
  if (qNorm && albumTitle) {
    if (albumTitle === qNorm) {
      score += 25;
      matchReasons.push('album_exact');
    } else if (albumTitle.includes(qNorm) || qNorm.includes(albumTitle)) {
      score += 15;
      matchReasons.push('album_match');
    } else {
      const albumFuzzy = stringSimilarity(qNorm, albumTitle);
      if (albumFuzzy >= 0.8) {
        score += Math.round(12 * albumFuzzy);
        matchReasons.push('album_fuzzy_match');
      }
    }
  }
  if (qNorm && albumArtist && albumArtist === qNorm) {
    score += 10;
    matchReasons.push('album_artist_match');
  }

  // 7. Version awareness: distinct versions stay distinct.
  if (parsed.requestedVersion) {
    if (trackVersion && trackVersion === parsed.requestedVersion) {
      score += 80;
      matchReasons.push(`requested_version_match(${trackVersion})`);
    } else if (trackVersion) {
      score -= 90;
      matchReasons.push(`version_mismatch(${trackVersion})`);
    } else {
      score -= 30;
      matchReasons.push('missing_requested_version');
    }
  } else if (trackVersion) {
    if (['remix', 'mashup', 'sped up', 'slowed'].includes(trackVersion)) {
      score -= 45;
      matchReasons.push(`penalize_unrequested_${trackVersion}`);
    } else if (['live', 'cover', 'karaoke', 'instrumental', 'acoustic'].includes(trackVersion)) {
      score -= 35;
      matchReasons.push(`penalize_unrequested_${trackVersion}`);
    } else {
      score -= 10;
      matchReasons.push(`minor_version_penalty(${trackVersion})`);
    }
  }

  // 8. Penalize unrelated extra query tokens. tokenMatchScore already gates
  // weak matches, so a typo-tolerant hit is not punished twice.
  let unmatchedTokens = 0;
  for (const token of parsed.tokens.filter(isMeaningfulToken)) {
    const best = Math.max(
      tokenMatchScore(token, titleTokens),
      tokenMatchScore(token, artistTokens)
    );
    if (best === 0) unmatchedTokens += 1;
  }
  if (unmatchedTokens > 0) {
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
  const qNorm = normalizeText(query);
  const nameNorm = normalizeText(playlist.name);
  let s = 0;
  if (nameNorm === qNorm) s += 120;
  else if (nameNorm.startsWith(qNorm)) s += 85;
  else if (nameNorm.includes(qNorm)) s += 60;
  else if (qNorm) {
    const fuzzy = stringSimilarity(qNorm, nameNorm);
    if (fuzzy >= 0.75) s += Math.round(55 * fuzzy);
  }

  if (qNorm && playlist.owner?.name) {
    const owner = normalizeText(playlist.owner.name);
    if (owner === qNorm) s += 25;
    else if (owner.includes(qNorm)) s += 20;
    else {
      const ownerFuzzy = stringSimilarity(qNorm, owner);
      if (ownerFuzzy >= 0.8) s += Math.round(18 * ownerFuzzy);
    }
  }
  if (playlist.trackCount && playlist.trackCount > 0) {
    s += Math.min(10, Math.floor(playlist.trackCount / 5));
  }
  return s;
}

/**
 * Splits a title into (base stem, version key). Every known version tag in a
 * title is kept, so a remix of a live version never collapses into the studio
 * original.
 */
function versionKey(title: string): string {
  const norm = normalizeText(title);
  const tags = KNOWN_VERSION_TAGS.filter((tag) => {
    const normalizedTag = normalizeText(tag);
    return normalizedTag.length > 0 && norm.includes(normalizedTag);
  });
  return tags.length > 0 ? tags.join('+') : 'original';
}

function isValidIsrc(isrc: string | undefined): isrc is string {
  if (!isrc) return false;
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc.trim().toUpperCase());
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
    existing.providerIds = { ...existing.providerIds, ...incoming.providerIds };
    if (!existing.artworkUrl && incoming.artworkUrl) existing.artworkUrl = incoming.artworkUrl;
    if (!existing.previewUrl && incoming.previewUrl) existing.previewUrl = incoming.previewUrl;
    if (!existing.isrc && incoming.isrc) existing.isrc = incoming.isrc;
    if (!existing.album && incoming.album) existing.album = incoming.album;
    if (!existing.releaseDate && incoming.releaseDate) existing.releaseDate = incoming.releaseDate;
    if (!existing.providerMetadata && incoming.providerMetadata) {
      existing.providerMetadata = incoming.providerMetadata;
    } else if (incoming.providerMetadata) {
      existing.providerMetadata = { ...existing.providerMetadata, ...incoming.providerMetadata };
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
    for (const providerId of Object.values(track.providerIds)) {
      const hit = byProviderId.get(providerId);
      if (hit !== undefined) candidates.push(hit);
    }

    const textKey = `${extractBaseStem(track.title)}|${normalizeText(
      track.artists[0]?.name ?? ''
    )}|${versionKey(track.title)}`;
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
    for (const providerId of Object.values(track.providerIds)) {
      if (!byProviderId.has(providerId)) byProviderId.set(providerId, newIndex);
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
  const enabled = signals?.enabled ?? true;

  const scoredList = tracks.map((track) => {
    const scored = scoreTrack(parsed, track);
    let boost = 0;

    if (enabled && signals) {
      // Only apply personalization boost if the track has baseline text relevance (score >= 40).
      // This guarantees an unrelated favorited track NEVER outranks an exact match.
      if (scored.score >= 40) {
        if (signals.favoriteTrackIds?.has(track.id)) boost += 15;
        if (signals.playedTrackIds?.has(track.id)) boost += 10;
        if (signals.downloadedTrackIds?.has(track.id)) boost += 8;

        const leadArtist = track.artists[0]?.name.toLowerCase();
        if (leadArtist) {
          if (signals.favoriteArtistNames?.has(leadArtist)) boost += 10;
          else if (signals.followedArtistNames?.has(leadArtist)) boost += 8;
        }
        boost = Math.min(25, boost);
      }
    }

    return {
      track: scored.track,
      score: scored.score + boost,
      confidence: scored.confidence,
      matchReasons:
        boost > 0 ? [...scored.matchReasons, `personal_affinity(+${boost})`] : scored.matchReasons,
    };
  });

  return scoredList.sort((a, b) => b.score - a.score);
}
