/**
 * Unified catalog search orchestrator.
 *
 * Responsibilities:
 * - query independent providers with per-provider outcomes (never turn a
 *   failure into an empty array);
 * - share in-flight requests and cache successful pages per provider;
 * - cancel only the caller that aborted, never the shared request;
 * - merge, deduplicate and rank results from every successful source.
 *
 * Catalog providers only: MusicBrainz enrichment, ListenBrainz discovery and
 * YouTube video search live in their own flows.
 */
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
  MusicProviderId,
  ProviderOutcome,
  ProviderOutcomeStatus,
} from '@sinc/shared';
import {
  allProvidersFailed,
  artistPopularitySignals,
  buildPopularityNormalizer,
  deduplicateAlbums,
  deriveQueryCorrection,
  hasPartialFailure,
  isNonLatin,
  isSearchStopword,
  isSuccessStatus,
  normalizeText,
  parseQuery,
  rankTracksForQuery,
  scoreEntityName,
  scorePlaylist,
  trackPopularitySignals,
  type ScoredTrack,
  type CorrectionCandidate,
  type QueryCorrection,
} from '@sinc/shared';
import { PROVIDER_CACHE_TTL_MS, getProviderCache, setProviderCache } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { ProviderError } from '../providers/http';
import { deduplicateArtists } from './artistIdentity';
import type {
  ProviderStatusSummary,
  SearchPageMeta,
  SearchResults,
  SearchType,
} from './searchTypes';

const DEFAULT_LIMIT = 25;
const MIN_FETCH_LIMIT = 25;
const PROVIDER_TIMEOUT_MS = 4500;

export interface SearchEngineOptions {
  page?: number;
  limit?: number;
  /**
   * Optional local vocabulary (library, downloads, followed artists) for
   * "did you mean" corrections. Read lazily and only when needed.
   */
  vocabulary?: () => Iterable<string>;
  /** How much popularity may lift a relevant result (default 0.15). */
  popularityWeight?: number;
}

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
function respondedEmpty<T>(outcomes: ReadonlyArray<ProviderOutcome<T[]>>): boolean {
  const successes = outcomes.filter((outcome) => isSuccessStatus(outcome.status));
  return successes.length > 0 && successes.every((outcome) => outcome.data.length === 0);
}

/**
 * Flattens provider pages into correction candidates while keeping each
 * item's position in its provider's own relevance order (a legitimate
 * tie-breaker between equally close spellings).
 */
function correctionCandidates<T>(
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

const inFlight = new Map<string, Promise<unknown>>();

function shared<T>(key: string, task: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = task().finally(() => {
    if (inFlight.get(key) === promise) inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

/**
 * Races a shared promise against the caller's signal. Aborting one caller
 * rejects only that caller; the shared request keeps running and still fills
 * the cache for the next query.
 */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new ProviderError('Provider request aborted', 0, 'aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new ProviderError('Provider request aborted', 0, 'aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

async function cachedCall<T>(
  provider: MusicProviderId,
  key: string,
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<{ data: T; fromCache: boolean }> {
  const cached = getProviderCache<T>(provider, key);
  if (cached) return { data: cached.data, fromCache: true };
  const data = await abortable(shared(`${provider}:${key}`, task), signal);
  setProviderCache(provider, key, data, PROVIDER_CACHE_TTL_MS[provider]);
  return { data, fromCache: false };
}

function statusFor(error: ProviderError): ProviderOutcomeStatus {
  switch (error.kind) {
    case 'rate_limited':
      return 'RATE_LIMITED';
    case 'timeout':
    case 'aborted':
      return 'TIMEOUT';
    case 'auth_required':
      return 'AUTH_REQUIRED';
    case 'invalid_response':
      return 'INVALID_RESPONSE';
    case 'unavailable':
      return 'UNAVAILABLE';
    default:
      return 'NETWORK_ERROR';
  }
}

function callList<T>(
  provider: MusicProviderId,
  key: string,
  task: () => Promise<T[]>,
  signal?: AbortSignal
): Promise<ProviderOutcome<T[]>> {
  const started = Date.now();
  return cachedCall(provider, key, task, signal)
    .then<ProviderOutcome<T[]>>(({ data, fromCache }) => ({
      provider,
      status: data.length > 0 ? 'SUCCESS_WITH_RESULTS' : 'SUCCESS_EMPTY',
      data,
      fromCache,
      latencyMs: Date.now() - started,
    }))
    .catch<ProviderOutcome<T[]>>((error: unknown) => {
      const err =
        error instanceof ProviderError
          ? error
          : new ProviderError(
              error instanceof Error ? error.message : 'Provider request failed',
              0,
              'network'
            );
      return {
        provider,
        status: statusFor(err),
        data: [],
        error: {
          message: err.message,
          retryable: err.retryable,
          status: err.status,
          retryAfterMs: err.retryAfterMs,
        },
        latencyMs: Date.now() - started,
      };
    });
}

const STATUS_SEVERITY: ProviderOutcomeStatus[] = [
  'AUTH_REQUIRED',
  'RATE_LIMITED',
  'TIMEOUT',
  'NETWORK_ERROR',
  'UNAVAILABLE',
  'INVALID_RESPONSE',
];

function summarizeOutcomes(
  outcomes: ReadonlyArray<ProviderOutcome<unknown>>
): Record<string, ProviderStatusSummary> {
  const byProvider = new Map<MusicProviderId, ProviderOutcome<unknown>[]>();
  for (const outcome of outcomes) {
    const list = byProvider.get(outcome.provider) ?? [];
    list.push(outcome);
    byProvider.set(outcome.provider, list);
  }

  const summary: Record<string, ProviderStatusSummary> = {};
  for (const [provider, list] of byProvider) {
    const successes = list.filter((outcome) => isSuccessStatus(outcome.status));
    const failures = list.filter((outcome) => !isSuccessStatus(outcome.status));
    if (successes.length > 0) {
      const hasResults = successes.some((outcome) => outcome.status === 'SUCCESS_WITH_RESULTS');
      summary[provider] = {
        status: hasResults ? 'SUCCESS_WITH_RESULTS' : 'SUCCESS_EMPTY',
        error: failures[0]?.error?.message,
        fromCache: successes.every((outcome) => outcome.fromCache),
      };
    } else {
      const status =
        [...failures]
          .map((outcome) => outcome.status)
          .sort((a, b) => STATUS_SEVERITY.indexOf(a) - STATUS_SEVERITY.indexOf(b))[0] ??
        'UNAVAILABLE';
      summary[provider] = { status, error: failures[0]?.error?.message };
    }
  }
  return summary;
}

function poolFromOutcomes<T>(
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

function rankTracks(
  tracks: CanonicalTrack[],
  query: string,
  correctedQuery?: string,
  popularityWeight?: number
): Array<{
  track: CanonicalTrack;
  score: number;
  confidence: ScoredTrack['confidence'];
  matchReasons: string[];
}> {
  // The shared pipeline owns dedupe, typo re-scoring and the bounded
  // popularity lift; provider order only breaks remaining ties.
  return diversifyByProvider(
    rankTracksForQuery(tracks, query, { correctedQuery, popularityWeight })
  );
}

function nameScore(name: string, query: string): number {
  return scoreEntityName(query, name);
}

/**
 * Entity ranking reuses the track tiers (exact > prefix > contains > tokens >
 * fuzzy) and, for artists, a bounded pool-relative popularity lift. Popularity
 * is only a tie-breaker among comparably relevant names.
 */
function rankByName<T extends { name: string }>(
  items: T[],
  query: string,
  opts?: {
    correctedQuery?: string;
    popularityOf?: (item: T) => number;
    popularityWeight?: number;
  }
): T[] {
  const weight = opts?.popularityWeight ?? 0.1;
  return items
    .map((item, index) => {
      const literal = nameScore(item.name, query);
      const corrected = opts?.correctedQuery ? nameScore(item.name, opts.correctedQuery) : 0;
      const base = Math.max(literal, corrected);
      const popularity = opts?.popularityOf?.(item) ?? 0.5;
      return {
        item,
        index,
        base,
        score: base > 0 ? base * (1 + weight * popularity) : 0,
      };
    })
    .sort((a, b) => b.score - a.score || b.base - a.base || a.index - b.index)
    .map((entry) => entry.item);
}

function rankAlbums(
  albums: CanonicalAlbum[],
  query: string,
  correctedQuery?: string
): CanonicalAlbum[] {
  return albums
    .map((album, index) => {
      const literal = Math.max(
        nameScore(album.title, query),
        scoreEntityName(query, album.artist?.name ?? '')
      );
      const corrected = correctedQuery
        ? Math.max(
            nameScore(album.title, correctedQuery),
            scoreEntityName(correctedQuery, album.artist?.name ?? '')
          )
        : 0;
      return { album, index, score: Math.max(literal, corrected) };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.album);
}

function rankPlaylists(
  playlists: CanonicalPlaylist[],
  query: string,
  correctedQuery?: string
): CanonicalPlaylist[] {
  const seen = new Set<string>();
  const unique: CanonicalPlaylist[] = [];
  for (const playlist of playlists) {
    if (seen.has(playlist.id)) continue;
    seen.add(playlist.id);
    unique.push(playlist);
  }
  return unique
    .map((playlist, index) => {
      const literal = scorePlaylist(query, playlist);
      const corrected = correctedQuery ? scorePlaylist(correctedQuery, playlist) : 0;
      return { playlist, index, score: Math.max(literal, corrected) };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.playlist);
}

function metaFor(page: number, limit: number, count: number, hasMore: boolean): SearchPageMeta {
  return {
    page,
    limit,
    total: count,
    totalPages: hasMore ? page + 1 : page,
    hasMore,
  };
}

function hasMoreFor<T>(outcomes: ReadonlyArray<ProviderOutcome<T[]>>, fetchLimit: number): boolean {
  return outcomes.some(
    (outcome) => isSuccessStatus(outcome.status) && outcome.data.length >= fetchLimit
  );
}

export async function searchCatalog(
  query: string,
  type: SearchType = 'all',
  signal?: AbortSignal,
  options?: SearchEngineOptions
): Promise<SearchResults> {
  const trimmed = query.trim();
  if (!trimmed) return {};
  if (signal?.aborted) return {};

  const page = Math.max(1, options?.page ?? 1);
  const limit = Math.max(1, options?.limit ?? DEFAULT_LIMIT);
  const fetchLimit = Math.max(limit, MIN_FETCH_LIMIT);
  const offset = (page - 1) * fetchLimit;
  const normalized = normalizeText(trimmed);
  const nonLatin = isNonLatin(trimmed);
  const providerOptions = { timeoutMs: PROVIDER_TIMEOUT_MS, offset };
  const suffix = `${normalized}:${page}:${fetchLimit}`;

  const needTracks = type === 'all' || type === 'tracks';
  const needArtists = type === 'all' || type === 'artists';
  const needAlbums = type === 'all' || type === 'albums';
  const needPlaylists = type === 'all' || type === 'playlists';

  const trackTasks: Array<Promise<ProviderOutcome<CanonicalTrack[]>>> = [];
  const artistTasks: Array<Promise<ProviderOutcome<CanonicalArtist[]>>> = [];
  const albumTasks: Array<Promise<ProviderOutcome<CanonicalAlbum[]>>> = [];
  const playlistTasks: Array<Promise<ProviderOutcome<CanonicalPlaylist[]>>> = [];

  if (needTracks) {
    trackTasks.push(
      callList(
        'itunes',
        `tracks:${suffix}`,
        () => itunes.searchTracks(trimmed, fetchLimit, providerOptions),
        signal
      ),
      callList(
        'deezer',
        `tracks:${suffix}`,
        () => deezer.searchTracks(trimmed, fetchLimit, providerOptions),
        signal
      ),
      callList(
        'audius',
        `tracks:${suffix}`,
        () => audius.searchTracks(trimmed, fetchLimit, providerOptions),
        signal
      )
    );
  }

  if (needArtists) {
    // iTunes is limited to ~20 requests/minute; for the mixed "all" view it is
    // only asked for songs. The Artists tab still queries it explicitly.
    if (type === 'artists') {
      artistTasks.push(
        callList(
          'itunes',
          `artists:${suffix}`,
          () => itunes.searchArtists(trimmed, fetchLimit, providerOptions),
          signal
        )
      );
    }
    artistTasks.push(
      callList(
        'deezer',
        `artists:${suffix}`,
        () => deezer.searchArtists(trimmed, fetchLimit, providerOptions),
        signal
      ),
      callList(
        'audius',
        `artists:${suffix}`,
        () => audius.searchArtists(trimmed, fetchLimit, providerOptions),
        signal
      )
    );
  }

  if (needAlbums) {
    if (type === 'albums') {
      albumTasks.push(
        callList(
          'itunes',
          `albums:${suffix}`,
          () => itunes.searchAlbums(trimmed, fetchLimit, providerOptions),
          signal
        )
      );
    }
    albumTasks.push(
      callList(
        'deezer',
        `albums:${suffix}`,
        () => deezer.searchAlbums(trimmed, fetchLimit, providerOptions),
        signal
      )
    );
  }

  if (needPlaylists) {
    playlistTasks.push(
      callList(
        'deezer',
        `playlists:${suffix}`,
        () => deezer.searchPlaylists(trimmed, fetchLimit, providerOptions),
        signal
      ),
      callList(
        'audius',
        `playlists:${suffix}`,
        () => audius.searchPlaylists(trimmed, fetchLimit, providerOptions),
        signal
      )
    );
  }

  const [trackOutcomes, artistOutcomes, albumOutcomes, playlistOutcomes] = await Promise.all([
    Promise.all(trackTasks),
    Promise.all(artistTasks),
    Promise.all(albumTasks),
    Promise.all(playlistTasks),
  ]);

  if (signal?.aborted) return {};

  const trackPool = poolFromOutcomes(trackOutcomes, nonLatin);
  const artistPool = poolFromOutcomes(artistOutcomes, nonLatin);
  const albumPool = poolFromOutcomes(albumOutcomes, nonLatin);
  const playlistPool = poolFromOutcomes(playlistOutcomes, nonLatin);

  // ---------------------------------------------------------------------
  // Typo-aware second pass (page 1 only).
  //
  // Corrections are derived from the result pool itself plus any local
  // vocabulary before ranking, so a typo query that returned many unrelated
  // literal matches still gets corrected. A corrected provider query is sent
  // only when the correction is strongly supported but no provider returned
  // its spelling: at most one extra request per provider/category, never on
  // later pages, never when the literal results already contain the target.
  // ---------------------------------------------------------------------
  let vocabularyCache: Iterable<string> | null = null;
  const localVocabulary = (): Iterable<string> => {
    if (vocabularyCache === null) vocabularyCache = options?.vocabulary?.() ?? [];
    return vocabularyCache;
  };

  const trackPopularity = buildPopularityNormalizer(trackPool, trackPopularitySignals);
  const trackCorrection = needTracks
    ? deriveQueryCorrection(
        trimmed,
        correctionCandidates(
          trackOutcomes,
          (entry) => [entry.title, ...entry.artists.map((a) => a.name)],
          trackPopularity
        ),
        localVocabulary()
      )
    : null;

  const artistPopularity = buildPopularityNormalizer(artistPool, artistPopularitySignals);
  const artistCorrection = needArtists
    ? deriveQueryCorrection(
        trimmed,
        correctionCandidates(artistOutcomes, (entry) => [entry.name], artistPopularity),
        localVocabulary()
      )
    : null;

  const albumCorrection = needAlbums
    ? deriveQueryCorrection(
        trimmed,
        correctionCandidates(albumOutcomes, (entry) => [entry.title, entry.artist?.name ?? '']),
        localVocabulary()
      )
    : null;

  const playlistCorrection = needPlaylists
    ? deriveQueryCorrection(
        trimmed,
        correctionCandidates(playlistOutcomes, (entry) => [entry.name, entry.owner?.name ?? '']),
        localVocabulary()
      )
    : null;

  const matchesCorrection = (correction: QueryCorrection | null, texts: string[]): boolean =>
    correction != null &&
    texts.some((text) => normalizeText(text) === normalizeText(correction.corrected));

  const trackFallback =
    page === 1
      ? trackCorrection &&
        !matchesCorrection(
          trackCorrection,
          trackPool.flatMap((t) => [t.title, ...t.artists.map((a) => a.name)])
        )
        ? trackCorrection.corrected
        : respondedEmpty(trackOutcomes)
          ? fallbackSearchQuery(trimmed)
          : null
      : null;
  const artistFallback =
    page === 1
      ? artistCorrection &&
        !matchesCorrection(
          artistCorrection,
          artistPool.map((a) => a.name)
        )
        ? artistCorrection.corrected
        : respondedEmpty(artistOutcomes)
          ? fallbackSearchQuery(trimmed)
          : null
      : null;
  const albumFallback =
    page === 1
      ? albumCorrection &&
        !matchesCorrection(
          albumCorrection,
          albumPool.map((a) => a.title)
        )
        ? albumCorrection.corrected
        : respondedEmpty(albumOutcomes)
          ? fallbackSearchQuery(trimmed)
          : null
      : null;
  const playlistFallback =
    page === 1
      ? playlistCorrection &&
        !matchesCorrection(
          playlistCorrection,
          playlistPool.map((p) => p.name)
        )
        ? playlistCorrection.corrected
        : respondedEmpty(playlistOutcomes)
          ? fallbackSearchQuery(trimmed)
          : null
      : null;

  const usableFallback = (value: string | null): string | null =>
    value && normalizeText(value) !== normalized ? value.trim() : null;

  const fallbackTrackQuery = usableFallback(trackFallback);
  const fallbackArtistQuery = usableFallback(artistFallback);
  const fallbackAlbumQuery = usableFallback(albumFallback);
  const fallbackPlaylistQuery = usableFallback(playlistFallback);

  if (fallbackTrackQuery || fallbackArtistQuery || fallbackAlbumQuery || fallbackPlaylistQuery) {
    const tasksFor = (fallbackQuery: string) =>
      `${normalizeText(fallbackQuery)}:${page}:${fetchLimit}:relaxed`;
    const fallbackTrackTasks = fallbackTrackQuery
      ? [
          callList(
            'itunes',
            `tracks:${tasksFor(fallbackTrackQuery)}`,
            () => itunes.searchTracks(fallbackTrackQuery, fetchLimit, providerOptions),
            signal
          ),
          callList(
            'deezer',
            `tracks:${tasksFor(fallbackTrackQuery)}`,
            () => deezer.searchTracks(fallbackTrackQuery, fetchLimit, providerOptions),
            signal
          ),
          callList(
            'audius',
            `tracks:${tasksFor(fallbackTrackQuery)}`,
            () => audius.searchTracks(fallbackTrackQuery, fetchLimit, providerOptions),
            signal
          ),
        ]
      : [];
    const fallbackArtistTasks = fallbackArtistQuery
      ? [
          ...(type === 'artists'
            ? [
                callList(
                  'itunes',
                  `artists:${tasksFor(fallbackArtistQuery)}`,
                  () => itunes.searchArtists(fallbackArtistQuery, fetchLimit, providerOptions),
                  signal
                ),
              ]
            : []),
          callList(
            'deezer',
            `artists:${tasksFor(fallbackArtistQuery)}`,
            () => deezer.searchArtists(fallbackArtistQuery, fetchLimit, providerOptions),
            signal
          ),
          callList(
            'audius',
            `artists:${tasksFor(fallbackArtistQuery)}`,
            () => audius.searchArtists(fallbackArtistQuery, fetchLimit, providerOptions),
            signal
          ),
        ]
      : [];
    const fallbackAlbumTasks = fallbackAlbumQuery
      ? [
          ...(type === 'albums'
            ? [
                callList(
                  'itunes',
                  `albums:${tasksFor(fallbackAlbumQuery)}`,
                  () => itunes.searchAlbums(fallbackAlbumQuery, fetchLimit, providerOptions),
                  signal
                ),
              ]
            : []),
          callList(
            'deezer',
            `albums:${tasksFor(fallbackAlbumQuery)}`,
            () => deezer.searchAlbums(fallbackAlbumQuery, fetchLimit, providerOptions),
            signal
          ),
        ]
      : [];
    const fallbackPlaylistTasks = fallbackPlaylistQuery
      ? [
          callList(
            'deezer',
            `playlists:${tasksFor(fallbackPlaylistQuery)}`,
            () => deezer.searchPlaylists(fallbackPlaylistQuery, fetchLimit, providerOptions),
            signal
          ),
          callList(
            'audius',
            `playlists:${tasksFor(fallbackPlaylistQuery)}`,
            () => audius.searchPlaylists(fallbackPlaylistQuery, fetchLimit, providerOptions),
            signal
          ),
        ]
      : [];

    const [fallbackTracks, fallbackArtists, fallbackAlbums, fallbackPlaylists] = await Promise.all([
      Promise.all(fallbackTrackTasks),
      Promise.all(fallbackArtistTasks),
      Promise.all(fallbackAlbumTasks),
      Promise.all(fallbackPlaylistTasks),
    ]);
    trackOutcomes.push(...fallbackTracks);
    artistOutcomes.push(...fallbackArtists);
    albumOutcomes.push(...fallbackAlbums);
    playlistOutcomes.push(...fallbackPlaylists);
    if (signal?.aborted) return {};
    trackPool.push(...poolFromOutcomes(fallbackTracks, nonLatin));
    artistPool.push(...poolFromOutcomes(fallbackArtists, nonLatin));
    albumPool.push(...poolFromOutcomes(fallbackAlbums, nonLatin));
    playlistPool.push(...poolFromOutcomes(fallbackPlaylists, nonLatin));
  }

  const allOutcomes: ProviderOutcome<unknown>[] = [
    ...trackOutcomes,
    ...artistOutcomes,
    ...albumOutcomes,
    ...playlistOutcomes,
  ];

  const rankedTracks = needTracks
    ? rankTracks(trackPool, trimmed, trackCorrection?.corrected, options?.popularityWeight).slice(
        0,
        limit
      )
    : [];

  const rankedArtists = needArtists
    ? rankByName(deduplicateArtists(artistPool), trimmed, {
        correctedQuery: artistCorrection?.corrected,
        popularityOf: buildPopularityNormalizer(
          deduplicateArtists(artistPool),
          artistPopularitySignals
        ),
      }).slice(0, limit)
    : [];

  const rankedAlbums = needAlbums
    ? rankAlbums(deduplicateAlbums(albumPool), trimmed, albumCorrection?.corrected).slice(0, limit)
    : [];

  const rankedPlaylists = needPlaylists
    ? rankPlaylists(playlistPool, trimmed, playlistCorrection?.corrected).slice(0, limit)
    : [];

  const results: SearchResults = {
    providers: summarizeOutcomes(allOutcomes),
    partial: hasPartialFailure(allOutcomes),
    allProvidersFailed: allProvidersFailed(allOutcomes),
  };

  if (needTracks) {
    results.tracks = {
      data: rankedTracks,
      meta: metaFor(page, limit, rankedTracks.length, hasMoreFor(trackOutcomes, fetchLimit)),
    };
  }
  if (needArtists) {
    results.artists = {
      data: rankedArtists,
      meta: metaFor(page, limit, rankedArtists.length, hasMoreFor(artistOutcomes, fetchLimit)),
    };
  }
  if (needAlbums) {
    results.albums = {
      data: rankedAlbums,
      meta: metaFor(page, limit, rankedAlbums.length, hasMoreFor(albumOutcomes, fetchLimit)),
    };
  }
  if (needPlaylists) {
    results.playlists = {
      data: rankedPlaylists,
      meta: metaFor(page, limit, rankedPlaylists.length, hasMoreFor(playlistOutcomes, fetchLimit)),
    };
  }

  return results;
}

/** Clears the in-flight map; used by tests. */
export function resetSearchEngineState(): void {
  inFlight.clear();
}
