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
  deduplicateAlbums,
  hasPartialFailure,
  isNonLatin,
  isSearchStopword,
  isSuccessStatus,
  mergeAndDedupeTracks,
  normalizeText,
  parseQuery,
  scoreEntityName,
  scorePlaylist,
  scoreTrack,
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
   * Optional local spelling correction ("did you mean"). Only consulted when
   * every responding provider returned an empty page, and only once per
   * search, so a typo never doubles the normal request count.
   */
  correctQuery?: (query: string) => string | null;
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
  query: string
): Array<{
  track: CanonicalTrack;
  score: number;
  confidence: ReturnType<typeof scoreTrack>['confidence'];
  matchReasons: string[];
}> {
  const merged = mergeAndDedupeTracks(tracks, query);
  const scored = merged.map((track) => {
    const scoredTrack = scoreTrack(query, track);
    return {
      track,
      score: scoredTrack.score,
      confidence: scoredTrack.confidence,
      matchReasons: scoredTrack.matchReasons,
    };
  });
  scored.sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id));
  return diversifyByProvider(scored);
}

function nameScore(name: string, query: string): number {
  return scoreEntityName(query, name);
}

function rankByName<T extends { name: string }>(items: T[], query: string): T[] {
  return items
    .map((item, index) => ({ item, index, score: nameScore(item.name, query) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

function rankPlaylists(playlists: CanonicalPlaylist[], query: string): CanonicalPlaylist[] {
  const seen = new Set<string>();
  const unique: CanonicalPlaylist[] = [];
  for (const playlist of playlists) {
    if (seen.has(playlist.id)) continue;
    seen.add(playlist.id);
    unique.push(playlist);
  }
  return unique
    .map((playlist, index) => ({ playlist, index, score: scorePlaylist(query, playlist) }))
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

  // One carefully controlled retry with an alternative query, and only when a
  // provider actually answered with an empty page. This improves recall for
  // literal-only providers without multiplying requests on every keystroke,
  // on later pages (which would duplicate page 1), or during an outage.
  if (page === 1) {
    const needsFallback =
      (needTracks && respondedEmpty(trackOutcomes)) ||
      (needArtists && respondedEmpty(artistOutcomes)) ||
      (needAlbums && respondedEmpty(albumOutcomes)) ||
      (needPlaylists && respondedEmpty(playlistOutcomes));
    // Spelling correction scans the local vocabulary; only pay for it when a
    // category actually came back empty.
    const corrected = needsFallback ? (options?.correctQuery?.(trimmed) ?? null) : null;
    const fallbackRaw =
      corrected && normalizeText(corrected) !== normalized
        ? corrected.trim()
        : needsFallback
          ? fallbackSearchQuery(trimmed)
          : null;
    const fallback = fallbackRaw && normalizeText(fallbackRaw) !== normalized ? fallbackRaw : null;
    if (fallback) {
      const fallbackSuffix = `${normalizeText(fallback)}:${page}:${fetchLimit}:relaxed`;
      const fallbackTrackTasks =
        needTracks && respondedEmpty(trackOutcomes)
          ? [
              callList(
                'itunes',
                `tracks:${fallbackSuffix}`,
                () => itunes.searchTracks(fallback, fetchLimit, providerOptions),
                signal
              ),
              callList(
                'deezer',
                `tracks:${fallbackSuffix}`,
                () => deezer.searchTracks(fallback, fetchLimit, providerOptions),
                signal
              ),
              callList(
                'audius',
                `tracks:${fallbackSuffix}`,
                () => audius.searchTracks(fallback, fetchLimit, providerOptions),
                signal
              ),
            ]
          : [];
      const fallbackArtistTasks =
        needArtists && respondedEmpty(artistOutcomes)
          ? [
              ...(type === 'artists'
                ? [
                    callList(
                      'itunes',
                      `artists:${fallbackSuffix}`,
                      () => itunes.searchArtists(fallback, fetchLimit, providerOptions),
                      signal
                    ),
                  ]
                : []),
              callList(
                'deezer',
                `artists:${fallbackSuffix}`,
                () => deezer.searchArtists(fallback, fetchLimit, providerOptions),
                signal
              ),
              callList(
                'audius',
                `artists:${fallbackSuffix}`,
                () => audius.searchArtists(fallback, fetchLimit, providerOptions),
                signal
              ),
            ]
          : [];
      const fallbackAlbumTasks =
        needAlbums && respondedEmpty(albumOutcomes)
          ? [
              ...(type === 'albums'
                ? [
                    callList(
                      'itunes',
                      `albums:${fallbackSuffix}`,
                      () => itunes.searchAlbums(fallback, fetchLimit, providerOptions),
                      signal
                    ),
                  ]
                : []),
              callList(
                'deezer',
                `albums:${fallbackSuffix}`,
                () => deezer.searchAlbums(fallback, fetchLimit, providerOptions),
                signal
              ),
            ]
          : [];
      const fallbackPlaylistTasks =
        needPlaylists && respondedEmpty(playlistOutcomes)
          ? [
              callList(
                'deezer',
                `playlists:${fallbackSuffix}`,
                () => deezer.searchPlaylists(fallback, fetchLimit, providerOptions),
                signal
              ),
              callList(
                'audius',
                `playlists:${fallbackSuffix}`,
                () => audius.searchPlaylists(fallback, fetchLimit, providerOptions),
                signal
              ),
            ]
          : [];

      const [fallbackTracks, fallbackArtists, fallbackAlbums, fallbackPlaylists] =
        await Promise.all([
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
    }
  }

  const allOutcomes: ProviderOutcome<unknown>[] = [
    ...trackOutcomes,
    ...artistOutcomes,
    ...albumOutcomes,
    ...playlistOutcomes,
  ];

  const trackPool = poolFromOutcomes(trackOutcomes, nonLatin);
  const rankedTracks = needTracks ? rankTracks(trackPool, trimmed).slice(0, limit) : [];

  const artistPool = poolFromOutcomes(artistOutcomes, nonLatin);
  const rankedArtists = needArtists
    ? rankByName(deduplicateArtists(artistPool), trimmed).slice(0, limit)
    : [];

  const albumPool = poolFromOutcomes(albumOutcomes, nonLatin);
  const rankedAlbums = needAlbums
    ? deduplicateAlbums(albumPool)
        .map((album, index) => ({ album, index, score: nameScore(album.title, trimmed) }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .map((entry) => entry.album)
        .slice(0, limit)
    : [];

  const playlistPool = poolFromOutcomes(playlistOutcomes, nonLatin);
  const rankedPlaylists = needPlaylists ? rankPlaylists(playlistPool, trimmed).slice(0, limit) : [];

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
