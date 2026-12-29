/**
 * Unified catalog search orchestrator.
 *
 * Responsibilities:
 * - plan one bounded set of query variants from the raw user string;
 * - query independent providers with per-provider outcomes (never turn a
 *   failure into an empty array);
 * - share in-flight requests and cache successful pages per provider;
 * - cancel only the caller that aborted, never the shared request;
 * - merge, deduplicate and rank results from every successful source, keeping
 *   provider position and query-variant evidence attached to the candidates.
 *
 * Catalog providers only: MusicBrainz enrichment, ListenBrainz discovery and
 * YouTube video search live in their own flows.
 */
import type {
  CanonicalAlbum,
  CanonicalArtist,
  CanonicalPlaylist,
  CanonicalTrack,
  ProviderOutcome,
  RankedArtist,
  RankedNamedEntity,
  RankedTrack,
  SearchIntent,
  TopResult,
  TopResultCandidate,
} from '@sinc/shared';
import {
  aliasQueryVariants,
  allProvidersFailed,
  artistPopularitySignals,
  assessCandidateQuality,
  buildPopularityNormalizer,
  deduplicateAlbums,
  deriveQueryCorrection,
  hasPartialFailure,
  inferLiveEntityIntent,
  isNonLatin,
  isSuccessStatus,
  normalizeText,
  planSearch,
  rankArtistsForQuery,
  rankNamedEntities,
  readQuery,
  playlistPopularity,
  scorePlaylist,
  selectTopResult,
  trackPopularitySignals,
  worldwideArtistPopularity,
  type NamedEntityRankingOptions,
  type QueryCorrection,
} from '@sinc/shared';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { getProviderCache } from '../providers/cache';
import { itunes } from '../providers/itunes';
import { ytmusicPlaylists } from '../providers/ytmusicPlaylists';
import { deduplicateArtists } from './artistIdentity';
import type { SearchResults, SearchType } from './searchTypes';
import { callList, resetSearchProviderInFlight, summarizeOutcomes } from './searchProviders';
import {
  artistCandidates,
  artistRelevance,
  correctionCandidates,
  entityPositionOf,
  hasMoreFor,
  metaFor,
  poolFromOutcomes,
  rankTracks,
  shareOfWords,
  respondedEmpty,
  trackProviderPositionOf,
  trackRelevance,
  uniqueById,
} from './searchHeuristics';

const DEFAULT_LIMIT = 25;
const MIN_FETCH_LIMIT = 25;
const PROVIDER_TIMEOUT_MS = 4500;
/**
 * Deezer alone knows how popular everything is, so it decides the order. Once
 * it has answered, the other catalogs get this much longer to add their songs.
 */
const LATE_CATALOG_MS = 1200;
/** Popularity assumed when nothing is known, as for albums and playlists. */
const UNKNOWN_PROMINENCE = 0.2;
/** Deezer's rank (0..1) of songs that are hits in one part of the world. */
const LOCAL_HIT_POPULARITY = 0.2;

/** How long typing must pause before YouTube is asked; it blocks busy callers. */
const YOUTUBE_TYPING_PAUSE_MS = 700;
/** YouTube Music's own best answers count even when the words differ. */
const OFFICIAL_PICKS = 5;
const OFFICIAL_PICK_SCORE = 70;
/** YouTube shows no views for its own playlists; they stand with the hits. */
const OFFICIAL_PICK_POPULARITY = 0.75;

const officialPicks = new WeakSet<CanonicalPlaylist>();

const PLAYLIST_RANKING: NamedEntityRankingOptions<CanonicalPlaylist> = {
  namesOf: (playlist) => [playlist.name, playlist.owner?.name],
  baseScoreOf: (playlist, value) =>
    Math.max(scorePlaylist(value, playlist), officialPicks.has(playlist) ? OFFICIAL_PICK_SCORE : 0),
  popularityOf: (playlist) =>
    officialPicks.has(playlist) ? OFFICIAL_PICK_POPULARITY : playlistPopularity(playlist),
  popularityWeight: 1.2,
};

/** Dozens of listeners use the same name; more copies only hide other lists. */
const MAX_SAME_NAME = 2;

function rankPlaylists(
  playlists: CanonicalPlaylist[],
  query: string,
  correctedQuery?: string
): RankedNamedEntity<CanonicalPlaylist>[] {
  const seen = new Map<string, number>();
  return rankNamedEntities(playlists, query, { ...PLAYLIST_RANKING, correctedQuery }).filter(
    ({ item }) => {
      const name = normalizeText(item.name).replace(/ /g, '') || item.id;
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      return count <= MAX_SAME_NAME;
    }
  );
}

/** Resolves false when the search was replaced before the pause was over. */
function typingPaused(signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (paused: boolean): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(paused);
    };
    const onAbort = (): void => done(false);
    const timer = setTimeout(() => done(true), YOUTUBE_TYPING_PAUSE_MS);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function youtubePlaylists(
  query: string,
  normalized: string,
  kind: 'listeners' | 'official',
  typing: boolean,
  signal?: AbortSignal
): Promise<ProviderOutcome<CanonicalPlaylist[]>> {
  const key = `playlists:${kind}:${normalized}`;
  if (typing && !getProviderCache('youtube', key) && !(await typingPaused(signal))) {
    return { provider: 'youtube', status: 'SUCCESS_EMPTY', data: [] };
  }
  const outcome = await callList(
    'youtube',
    key,
    () =>
      kind === 'official' ? ytmusicPlaylists.searchOfficial(query) : ytmusicPlaylists.search(query),
    signal
  );
  if (kind === 'official') {
    for (const playlist of outcome.data.slice(0, OFFICIAL_PICKS)) officialPicks.add(playlist);
  }
  return outcome;
}

/**
 * Category-specific relevance floors. Rows below them are not "results":
 * returning them just to fill a page makes the engine look wrong.
 */
const RELEVANCE_FLOOR = {
  tracks: 30,
  artists: 24,
  albums: 20,
  playlists: 18,
} as const;

/**
 * Keeps rows above the floor. When none clear it, returns the few closest
 * approximations (max 3) and marks the result as low confidence instead of
 * pretending nothing was found at all.
 */
function pickRelevant<T extends { baseScore: number }>(
  rows: T[],
  floor: number,
  isRelevant: (row: T) => boolean = (row) => row.baseScore > 0,
  maxWeak = 3
): { rows: T[]; weak: boolean } {
  const strong = rows.filter((row) => row.baseScore >= floor);
  if (strong.length > 0) return { rows: strong, weak: false };
  const weak = rows.filter(isRelevant).slice(0, maxWeak);
  return { rows: weak, weak: weak.length > 0 };
}

const CATEGORIES = ['tracks', 'artists', 'albums', 'playlists'] as const;
type Rankings = Partial<
  Record<(typeof CATEGORIES)[number], { rows: readonly unknown[]; weak: boolean }>
>;

/**
 * Approximations are for a search that matches nothing at all. When the song
 * "Shape of You" was found, artists like "Gang of Youths" are only noise.
 */
function settleGuesses(results: SearchResults, rankings: Rankings): void {
  const found = Object.values(rankings);
  if (!found.some(({ weak }) => weak)) return;
  if (!found.some(({ rows, weak }) => rows.length > 0 && !weak)) {
    results.lowConfidence = true;
    return;
  }
  for (const category of CATEGORIES) {
    const list = results[category];
    if (!list || !rankings[category]?.weak) continue;
    list.data = [];
    list.meta.total = 0;
  }
}

/** A real text match, not just the metadata completeness tie-breakers. */
function hasTextMatch(row: { matchReasons?: string[] }): boolean {
  return (row.matchReasons ?? []).some((reason) =>
    /title|artist|album|identifier|structured|typo|compact|correction/.test(reason)
  );
}

function matchesCorrection(correction: QueryCorrection | null, texts: string[]): boolean {
  if (!correction) return false;
  const target = normalizeText(correction.corrected);
  return texts.some((text) => normalizeText(text) === target);
}

export interface SearchTaste {
  /** 0..1: how much the listener plays this artist. */
  of: (artistName: string) => number;
  /** The listener's artists, offered even when no provider returns them. */
  artists: CanonicalArtist[];
}

export interface SearchEngineOptions {
  page?: number;
  limit?: number;
  /**
   * `live` is the typing mode: only the currently selected category is
   * fetched, plus the entity type the retrieved evidence clearly points at.
   * `full` fetches every entity type the submitted query asks for.
   */
  mode?: 'live' | 'full';
  /**
   * Optional local vocabulary (library, downloads, followed artists) for
   * "did you mean" corrections. Read lazily and only when needed.
   */
  vocabulary?: () => Iterable<string>;
  /** How much popularity may lift a relevant result (default 0.35). */
  popularityWeight?: number;
  /** What the listener plays; omitted when personalization is off. */
  taste?: SearchTaste;
  /**
   * Progressive results: called with a ranked partial each time a provider
   * group settles. Only useful on page 1; the final result follows.
   */
  onPartial?: (results: SearchResults) => void;
  /**
   * Takes the unfinished answers in place of `onPartial`, unranked: call `rank`
   * for the one that is really shown. Ranking each would cost a phone more than
   * the final answer does.
   */
  onInterim?: (rank: () => SearchResults | null) => void;
}

export * from './searchProviders';
export * from './searchHeuristics';

/** The one entity shown on top, chosen among the best row of every category. */
function pickTop(
  words: string[],
  intent: SearchIntent,
  tasteOf: SearchTaste['of'] | undefined,
  leaders: {
    track?: RankedTrack;
    artist?: RankedArtist;
    album?: RankedNamedEntity<CanonicalAlbum>;
    playlist?: RankedNamedEntity<CanonicalPlaylist>;
  }
): TopResult | null {
  const topCandidates: TopResultCandidate[] = [];
  const trackLeader = leaders.track;
  // An upload nobody plays must not take the card from the star it names.
  const isKnownSong = (trackLeader?.hitLevel ?? 0) > 0;
  if (trackLeader) {
    const hit = trackLeader.hitLevel ?? UNKNOWN_PROMINENCE;
    // Title and singer both typed: the song is meant, however small it is.
    const isNamedInFull =
      isKnownSong &&
      trackLeader.features.tokenCoverage === 1 &&
      trackLeader.matchReasons.some((reason) => reason.startsWith('artist_and_title_combo'));
    // The whole title of a song that is known somewhere, only not worldwide.
    const isLocalHit =
      trackLeader.hitLevel !== null &&
      trackLeader.popularity >= LOCAL_HIT_POPULARITY &&
      trackLeader.matchReasons.some((reason) =>
        /^(exact_title|title_transliteration|artist_and_title)/.test(reason)
      );
    topCandidates.push({
      type: 'track' as const,
      id: trackLeader.track.id,
      title: trackLeader.track.title,
      subtitle: trackLeader.track.artists[0]?.name,
      score: trackLeader.baseScore,
      relevance: trackRelevance(trackLeader),
      prominence:
        (isNamedInFull || isLocalHit ? Math.max(hit, UNKNOWN_PROMINENCE) : hit) +
        0.3 * (tasteOf?.(trackLeader.track.artists[0]?.name ?? '') ?? 0),
    });
  }
  const artistLeader = leaders.artist;
  if (artistLeader) {
    topCandidates.push({
      type: 'artist' as const,
      id: artistLeader.item.id,
      title: artistLeader.item.name,
      score: artistLeader.baseScore,
      // "embrace it sexyy red" is not about a band called Embrace when a known
      // song accounts for every word of it.
      relevance:
        artistRelevance(artistLeader) *
        (isKnownSong && trackLeader?.features.tokenCoverage === 1
          ? shareOfWords(words, artistLeader.item.name)
          : 1),
      prominence: artistLeader.prominence,
    });
  }
  const albumLeader = leaders.album;
  if (albumLeader) {
    topCandidates.push({
      type: 'album' as const,
      id: albumLeader.item.id,
      title: albumLeader.item.title,
      subtitle: albumLeader.item.artist?.name,
      score: albumLeader.baseScore,
      prominence: UNKNOWN_PROMINENCE,
    });
  }
  const playlistLeader = leaders.playlist;
  if (playlistLeader) {
    topCandidates.push({
      type: 'playlist' as const,
      id: playlistLeader.item.id,
      title: playlistLeader.item.name,
      subtitle: playlistLeader.item.owner?.name,
      score: playlistLeader.baseScore,
      prominence: UNKNOWN_PROMINENCE,
    });
  }
  return selectTopResult(topCandidates, intent);
}

type Slots<T> = Array<ProviderOutcome<T[]> | undefined>;

function received<T>(slots: Slots<T>): ProviderOutcome<T[]>[] {
  return slots.filter((outcome) => outcome !== undefined);
}

/**
 * Waits for every catalog, or for the decisive ones and then a moment longer.
 * The first decisive request is the one for the main category: when it failed
 * or found nothing, the others are the only hope and get all their time.
 */
async function enoughAnswers(
  everyone: Promise<unknown>,
  decisive: Array<Promise<ProviderOutcome<unknown[]>>>
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enough = Promise.all(decisive).then(async (outcomes) => {
    const isAnswered =
      (outcomes[0]?.data.length ?? 0) > 0 &&
      outcomes.every(({ status }) => isSuccessStatus(status));
    if (!isAnswered) return everyone;
    return new Promise((resolve) => {
      timer = setTimeout(resolve, LATE_CATALOG_MS);
    });
  });
  await Promise.race([everyone, enough]);
  clearTimeout(timer);
}

/** The answers of one round that came before the wait was over. */
async function inTime<T>(
  tasks: Array<Promise<ProviderOutcome<T[]>>>,
  decisive: typeof tasks
): Promise<ProviderOutcome<T[]>[]> {
  const slots: Slots<T> = [];
  let isOver = false;
  const everyone = Promise.all(
    tasks.map(async (task, index) => {
      const outcome = await task;
      if (!isOver) slots[index] = outcome;
    })
  );
  await enoughAnswers(everyone, decisive);
  isOver = true;
  return received(slots);
}

/** Deezer's rank from which a song counts as one people know, 0..1. */
const KNOWN_SONG_POPULARITY = 0.15;
/** About 25,000 fans: "drake songs" means Drake, "sad songs" no band "Sad". */
const KNOWN_ARTIST_POPULARITY = 0.6;

/** The first page of Deezer's songs, shared with every search for the name. */
function deezerSongs(
  name: string,
  signal?: AbortSignal,
  limit = MIN_FETCH_LIMIT
): Promise<ProviderOutcome<CanonicalTrack[]>> {
  return callList(
    'deezer',
    `tracks:${normalizeText(name)}:1:${limit}`,
    (queue) =>
      deezer.searchTracks(name, limit, { timeoutMs: PROVIDER_TIMEOUT_MS, offset: 0, queue }),
    signal
  );
}

const NAMED_BY_QUERY = /^(exact_|title_starts_with|compact_title|artist_prefix|artist_and_title)/;

/** A known song or singer accounts for every word. */
function isKnownAs(query: string, songs: CanonicalTrack[]): boolean {
  return rankTracks(songs, query)
    .slice(0, 5)
    .some(
      (row) =>
        row.hitLevel !== null &&
        row.popularity >= KNOWN_SONG_POPULARITY &&
        row.features.tokenCoverage === 1 &&
        (row.features.exactTitle ||
          row.features.exactArtist ||
          row.matchReasons.some((reason) => NAMED_BY_QUERY.test(reason)))
    );
}

/** Known, or one letter off a known name, which the search corrects by itself. */
function isNearlyKnownAs(query: string, songs: CanonicalTrack[]): boolean {
  return (
    isKnownAs(query, songs) ||
    rankTracks(songs, query).some(
      (row) =>
        row.hitLevel !== null &&
        row.popularity >= KNOWN_SONG_POPULARITY &&
        row.features.fuzzySimilarity >= 0.84
    )
  );
}

/**
 * The words to search for. Most searches say what they mean and cost nothing
 * here; the others are checked against Deezer, whose answers the search itself
 * then finds in the cache.
 */
async function wordsMeant(typed: string, type: SearchType, signal?: AbortSignal): Promise<string> {
  const reading = readQuery(typed);
  if (!reading) return typed;
  if (reading.sure) return wordsMeant(reading.query, type, signal);
  // "Best of ABBA" is an album, "drake songs" a playlist.
  if (type === 'albums' || type === 'playlists') return typed;
  const asTyped = deezerSongs(typed, signal);
  if (reading.wants === 'artist') {
    const [songs, artists] = await Promise.all([
      asTyped,
      callList(
        'deezer',
        `artists:${normalizeText(reading.query)}:1:${MIN_FETCH_LIMIT}`,
        (queue) =>
          deezer.searchArtists(reading.query, MIN_FETCH_LIMIT, {
            timeoutMs: PROVIDER_TIMEOUT_MS,
            offset: 0,
            queue,
          }),
        signal
      ),
    ]);
    const isArtist = rankArtistsForQuery(artists.data, reading.query)
      .slice(0, 3)
      .some(
        (row) =>
          row.baseScore >= 75 && worldwideArtistPopularity(row.item) >= KNOWN_ARTIST_POPULARITY
      );
    return isArtist && !isKnownAs(typed, songs.data) ? reading.query : typed;
  }
  const [songs, meant] = await Promise.all([asTyped, deezerSongs(reading.query, signal)]);
  return !isKnownAs(typed, songs.data) && isNearlyKnownAs(reading.query, meant.data)
    ? reading.query
    : typed;
}

export async function searchCatalog(
  query: string,
  type: SearchType = 'all',
  signal?: AbortSignal,
  options?: SearchEngineOptions
): Promise<SearchResults> {
  const typed = query.trim();
  if (!typed) return {};
  if (signal?.aborted) return {};
  const trimmed = await wordsMeant(typed, type, signal);
  if (signal?.aborted) return {};

  const page = Math.max(1, options?.page ?? 1);
  const limit = Math.max(1, options?.limit ?? DEFAULT_LIMIT);
  const fetchLimit = Math.max(limit, MIN_FETCH_LIMIT);
  const offset = (page - 1) * fetchLimit;
  const mode = options?.mode ?? 'full';
  const full = mode !== 'live';
  const nonLatin = isNonLatin(trimmed);
  const providerOptions = { timeoutMs: PROVIDER_TIMEOUT_MS, offset };

  // Library vocabulary is read only when the planner (or the correction pass)
  // actually iterates it.
  let vocabularyCache: Iterable<string> | null = null;
  const localVocabulary = (): Iterable<string> => {
    if (vocabularyCache === null) vocabularyCache = options?.vocabulary?.() ?? [];
    return vocabularyCache;
  };
  const lazyVocabulary: Iterable<string> = {
    *[Symbol.iterator]() {
      yield* localVocabulary();
    },
  };
  const plan = planSearch({ query: trimmed, category: type, mode, vocabulary: lazyVocabulary });
  const normalized = plan.normalized;
  const suffix = `${normalized}:${page}:${fetchLimit}`;
  const plannedQuery = (kind: string): string | null =>
    plan.queries.find((entry) => entry.kind === kind)?.query ?? null;

  const needTracks = type === 'all' || type === 'tracks';
  // While typing, the All tab asks for songs and artists, because a few letters
  // are as likely the start of a name as of a title. Albums are added only when
  // the songs point there. A specific tab always gets its category.
  const needArtists = type === 'artists' || type === 'all';
  let needAlbums = type === 'albums' || (full && type === 'all');
  const needPlaylists = type === 'playlists' || (full && type === 'all');

  // Deezer answers with popularity, so one extra list tells how big a song is.
  const songsNamed = (name: string, wanted = signal): Promise<ProviderOutcome<CanonicalTrack[]>> =>
    deezerSongs(name, wanted, fetchLimit);
  // Ends when the caller leaves, or when the first round has waited long enough.
  const firstRound = new AbortController();
  signal?.addEventListener('abort', () => firstRound.abort(), { once: true });
  /** Deezer's answers, the main category first. */
  const decisive: Array<Promise<ProviderOutcome<unknown[]>>> = [];
  const decides = <T>(task: Promise<ProviderOutcome<T[]>>): typeof task => {
    decisive.push(task);
    return task;
  };
  const trackTasks: Array<Promise<ProviderOutcome<CanonicalTrack[]>>> = [];
  const artistTasks: Array<Promise<ProviderOutcome<CanonicalArtist[]>>> = [];
  const albumTasks: Array<Promise<ProviderOutcome<CanonicalAlbum[]>>> = [];
  const playlistTasks: Array<Promise<ProviderOutcome<CanonicalPlaylist[]>>> = [];

  if (needTracks) {
    trackTasks.push(
      callList(
        'itunes',
        `tracks:${suffix}`,
        (queue) => itunes.searchTracks(trimmed, fetchLimit, { ...providerOptions, queue }),
        firstRound.signal
      ),
      decides(
        callList(
          'deezer',
          `tracks:${suffix}`,
          (queue) => deezer.searchTracks(trimmed, fetchLimit, { ...providerOptions, queue }),
          firstRound.signal
        )
      ),
      callList(
        'audius',
        `tracks:${suffix}`,
        (queue) => audius.searchTracks(trimmed, fetchLimit, { ...providerOptions, queue }),
        firstRound.signal
      )
    );
    // Asked for "savage remix", catalogs list songs with exactly that title and
    // leave out "Savage Remix (feat. Beyoncé)". Looking for the song itself
    // finds its versions, and shows which "Savage" is the famous one.
    const songOnly = page === 1 ? plannedQuery('version') : null;
    if (songOnly) trackTasks.push(decides(songsNamed(songOnly, firstRound.signal)));
  }

  if (needArtists) {
    // iTunes is limited to ~20 requests/minute; for the mixed "all" view it is
    // only asked for songs. The Artists tab still queries it explicitly.
    if (type === 'artists') {
      artistTasks.push(
        callList(
          'itunes',
          `artists:${suffix}`,
          (queue) => itunes.searchArtists(trimmed, fetchLimit, { ...providerOptions, queue }),
          firstRound.signal
        )
      );
    }
    artistTasks.push(
      decides(
        callList(
          'deezer',
          `artists:${suffix}`,
          (queue) => deezer.searchArtists(trimmed, fetchLimit, { ...providerOptions, queue }),
          firstRound.signal
        )
      )
    );
    if (full || type === 'artists') {
      artistTasks.push(
        callList(
          'audius',
          `artists:${suffix}`,
          (queue) => audius.searchArtists(trimmed, fetchLimit, { ...providerOptions, queue }),
          firstRound.signal
        )
      );
    }
  }

  if (needAlbums) {
    if (type === 'albums') {
      albumTasks.push(
        callList(
          'itunes',
          `albums:${suffix}`,
          (queue) => itunes.searchAlbums(trimmed, fetchLimit, { ...providerOptions, queue }),
          firstRound.signal
        )
      );
    }
    albumTasks.push(
      decides(
        callList(
          'deezer',
          `albums:${suffix}`,
          (queue) => deezer.searchAlbums(trimmed, fetchLimit, { ...providerOptions, queue }),
          firstRound.signal
        )
      )
    );
  }

  if (needPlaylists) {
    playlistTasks.push(
      callList(
        'deezer',
        `playlists:${suffix}`,
        (queue) => deezer.searchPlaylists(trimmed, fetchLimit, { ...providerOptions, queue }),
        signal
      ),
      callList(
        'audius',
        `playlists:${suffix}`,
        (queue) => audius.searchPlaylists(trimmed, fetchLimit, { ...providerOptions, queue }),
        signal
      )
    );
    // YouTube answers with everything it has at once: nothing is left for page 2.
    if (page === 1) {
      playlistTasks.push(youtubePlaylists(trimmed, normalized, 'listeners', !full, signal));
      if (full && type === 'playlists') {
        playlistTasks.push(youtubePlaylists(trimmed, normalized, 'official', false, signal));
      }
    }
  }

  const tasteOf = options?.taste?.of;
  const artistPoolFor = (found: CanonicalArtist[], songs: CanonicalTrack[]): CanonicalArtist[] =>
    deduplicateArtists(
      // Suggestions belong on the first page only, or paging repeats them.
      page === 1 ? artistCandidates(found, trimmed, songs, options?.taste?.artists ?? []) : found
    );

  // Progressive results: once Deezer has answered, every provider that settles
  // emits a ranked partial, so the UI can paint before the slowest one answers.
  let isRankable = false;
  const trackSlots: Slots<CanonicalTrack> = [];
  const artistSlots: Slots<CanonicalArtist> = [];
  const albumSlots: Slots<CanonicalAlbum> = [];
  const playlistSlots: Slots<CanonicalPlaylist> = [];

  /** `complete`: songs, artists and albums are in, only playlists are missing. */
  const rankPartial = (complete: boolean): SearchResults | null => {
    const partialTracks = received(trackSlots);
    const partialArtists = received(artistSlots);
    const partialAlbums = received(albumSlots);
    const partialPlaylists = received(playlistSlots);
    const settled = [...partialTracks, ...partialArtists, ...partialAlbums, ...partialPlaylists];
    const result: SearchResults = {
      providers: summarizeOutcomes(settled),
      partial: hasPartialFailure(settled),
      interim: true,
    };
    const leaders: Parameters<typeof pickTop>[3] = {};
    const rankings: Rankings = {};
    if (needTracks) {
      const ranking = pickRelevant(
        rankTracks(
          poolFromOutcomes(partialTracks, nonLatin),
          trimmed,
          undefined,
          options?.popularityWeight,
          undefined,
          trackProviderPositionOf(partialTracks),
          tasteOf
        ),
        RELEVANCE_FLOOR.tracks,
        hasTextMatch
      );
      rankings.tracks = ranking;
      const ranked = ranking.rows.slice(0, limit);
      leaders.track = ranking.rows[0];
      result.tracks = {
        data: ranked,
        meta: metaFor(page, limit, ranked.length, hasMoreFor(partialTracks, fetchLimit)),
      };
    }
    if (needArtists) {
      const songs = poolFromOutcomes(partialTracks, nonLatin);
      const pool = artistPoolFor(poolFromOutcomes(partialArtists, nonLatin), songs);
      const ranking = pickRelevant(
        rankArtistsForQuery(pool, trimmed, { songs, tasteOf }),
        RELEVANCE_FLOOR.artists
      );
      rankings.artists = ranking;
      const ranked = ranking.rows.map((entry) => entry.item).slice(0, limit);
      leaders.artist = ranking.rows[0];
      result.artists = {
        data: ranked,
        meta: metaFor(page, limit, ranked.length, hasMoreFor(partialArtists, fetchLimit)),
      };
    }
    if (needAlbums) {
      const pool = poolFromOutcomes(partialAlbums, nonLatin);
      const ranking = pickRelevant(
        rankNamedEntities(deduplicateAlbums(pool), trimmed, {
          namesOf: (album) => [album.title, album.artist?.name],
          positionOf: entityPositionOf(partialAlbums),
        }),
        RELEVANCE_FLOOR.albums
      );
      rankings.albums = ranking;
      const ranked = ranking.rows.map((entry) => entry.item).slice(0, limit);
      leaders.album = ranking.rows[0];
      result.albums = {
        data: ranked,
        meta: metaFor(page, limit, ranked.length, hasMoreFor(partialAlbums, fetchLimit)),
      };
    }
    if (needPlaylists) {
      const pool = poolFromOutcomes(partialPlaylists, nonLatin);
      const ranking = pickRelevant(
        rankPlaylists(uniqueById(pool), trimmed),
        RELEVANCE_FLOOR.playlists
      );
      rankings.playlists = ranking;
      const ranked = ranking.rows.map((entry) => entry.item).slice(0, limit);
      leaders.playlist = ranking.rows[0];
      result.playlists = {
        data: ranked,
        meta: metaFor(page, limit, ranked.length, hasMoreFor(partialPlaylists, fetchLimit)),
      };
    }
    const total =
      (result.tracks?.data.length ?? 0) +
      (result.artists?.data.length ?? 0) +
      (result.albums?.data.length ?? 0) +
      (result.playlists?.data.length ?? 0);
    if (total === 0) return null;
    settleGuesses(result, rankings);
    const top = pickTop(plan.tokens, plan.intent, tasteOf, leaders);
    if (top) result.topResult = top;
    if (complete) {
      // A doubtful answer may still be corrected; only a sure one is final.
      if (!top || result.lowConfidence) return null;
      delete result.interim;
    }
    return result;
  };

  const emitPartial = (complete = false): void => {
    // Before Deezer has answered, covers nobody knows would lead the list and
    // the real song would replace them a moment later.
    if (signal?.aborted || !isRankable) return;
    if (!complete && options?.onInterim) {
      options.onInterim(() => rankPartial(false));
      return;
    }
    const partial = options?.onPartial ? rankPartial(complete) : null;
    if (partial) options?.onPartial?.(partial);
  };

  /** Puts every answer in its own place, so arriving first is no advantage. */
  const collect = <T>(
    tasks: Array<Promise<ProviderOutcome<T[]>>>,
    slots: Slots<T>,
    round?: AbortSignal
  ): Promise<void>[] =>
    tasks.map(async (task, index) => {
      const outcome = await task;
      if (round?.aborted) return;
      slots[index] = outcome;
      emitPartial();
    });

  let playlistsPending = playlistTasks.length > 0;
  const playlistRound = Promise.all(collect(playlistTasks, playlistSlots)).then(() => {
    playlistsPending = false;
  });
  const everyCatalog = Promise.all([
    ...collect(trackTasks, trackSlots, firstRound.signal),
    ...collect(artistTasks, artistSlots, firstRound.signal),
    ...collect(albumTasks, albumSlots, firstRound.signal),
  ]);
  void Promise.all(decisive).then(() => {
    isRankable = true;
    emitPartial();
  });
  await enoughAnswers(everyCatalog, decisive);
  // Requests still in line are not sent; those on their way fill the cache.
  firstRound.abort();
  if (signal?.aborted) return {};

  const trackOutcomes = received(trackSlots);
  const artistOutcomes = received(artistSlots);
  const albumOutcomes = received(albumSlots);
  const isIncomplete =
    trackOutcomes.length + artistOutcomes.length + albumOutcomes.length <
    trackTasks.length + artistTasks.length + albumTasks.length;
  if (playlistsPending) emitPartial(true);
  await playlistRound;
  const playlistOutcomes = received(playlistSlots);
  if (signal?.aborted) return {};

  // A failed provider may have had the only results; each category decides
  // its own fallback so a playlist outage cannot suppress track recovery.
  const categoryFailed = (outcomes: ReadonlyArray<ProviderOutcome<unknown>>): boolean =>
    outcomes.some((outcome) => !isSuccessStatus(outcome.status));

  // "embrace it sexyy red": no catalog finds a song by its title and a guest.
  // When nothing covers every typed word, look for the first words as a title,
  // for the last one as a singer ("el bakht wegz", filed as "البخت") and for the
  // last two as one word ("acdc thunder struck").
  if (needTracks && page === 1 && plan.tokens.length >= 3 && !categoryFailed(trackOutcomes)) {
    const covered = rankTracks(poolFromOutcomes(trackOutcomes, nonLatin), trimmed).some(
      (row) =>
        row.baseScore > 0 &&
        row.features.tokenCoverage === 1 &&
        // A video title on Audius names everything and is not the song.
        row.track.providerIds['audius'] === undefined
    );
    if (!covered) {
      const titles = [1, 2]
        .map((guestWords) => plan.tokens.slice(0, -guestWords))
        .filter((words) => words.length >= 2)
        .concat([
          // Asked for as "ويجز", Deezer also returns what is filed in Arabic.
          [aliasQueryVariants(plan.tokens.at(-1) ?? '', 1)[0] ?? plan.tokens.at(-1) ?? ''],
          [...plan.tokens.slice(0, -2), plan.tokens.slice(-2).join('')],
        ])
        .map((words) => songsNamed(words.join(' ')));
      trackOutcomes.push(...(await Promise.all(titles)));
      if (signal?.aborted) return {};
    }
  }

  const trackPool = poolFromOutcomes(trackOutcomes, nonLatin);
  const artistPool = poolFromOutcomes(artistOutcomes, nonLatin);
  const albumPool = poolFromOutcomes(albumOutcomes, nonLatin);
  const playlistPool = poolFromOutcomes(playlistOutcomes, nonLatin);

  const trackPopularity = buildPopularityNormalizer(trackPool, trackPopularitySignals);
  const derivedTrackCorrection = needTracks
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
  // The pool-derived correction is the strongest evidence. When it has none
  // but local vocabulary supports one, the planner's variant is used so a
  // misleading literal hit cannot hide the intended song forever.
  const plannedCorrection = plannedQuery('corrected');
  const trackCorrection: QueryCorrection | null =
    derivedTrackCorrection ??
    (needTracks && plannedCorrection
      ? {
          corrected: plannedCorrection,
          confidence: 0.55,
          from: trimmed,
          to: plannedCorrection,
        }
      : null);

  // ---------------------------------------------------------------------
  // Stage 2: evaluate the literal round before spending anything else.
  // ---------------------------------------------------------------------
  const stage1ProviderPositionOf = trackProviderPositionOf(trackOutcomes);
  const literalTrackRanking = needTracks
    ? rankTracks(
        trackPool,
        trimmed,
        undefined,
        options?.popularityWeight,
        undefined,
        stage1ProviderPositionOf,
        tasteOf
      )
    : [];
  const trackExact = literalTrackRanking.filter(
    (row) => row.features.exactTitle || row.features.exactArtist
  ).length;
  const trackQuality = assessCandidateQuality({
    scores: literalTrackRanking.slice(0, 10).map((row) => row.baseScore),
    exactMatches: trackExact,
    correction: trackCorrection?.corrected ?? null,
    hasProviderFailure: categoryFailed(trackOutcomes),
  });

  // Live All tab: when the songs point at an album rather than a title, ask
  // one provider for albums instead of every provider for every keystroke.
  if (!full && type === 'all' && needTracks) {
    const leader = literalTrackRanking[0];
    const evidence = {
      artistScore: leader?.features.exactArtist
        ? 2
        : leader?.matchReasons.some((reason) => reason.startsWith('artist_'))
          ? 1
          : 0,
      titleScore: leader?.features.exactTitle ? 2 : leader?.features.partialTitle ? 1 : 0,
      albumScore: leader?.features.albumMatch ? 1 : 0,
    };
    const liveIntent = inferLiveEntityIntent(plan, evidence);
    if (liveIntent === 'album' && !needAlbums) {
      needAlbums = true;
      const extra = await callList(
        'deezer',
        `albums:${suffix}`,
        (queue) => deezer.searchAlbums(trimmed, fetchLimit, { ...providerOptions, queue }),
        signal
      );
      albumOutcomes.push(extra);
      albumSlots.push(extra);
      albumPool.push(...poolFromOutcomes([extra], nonLatin));
      emitPartial();
    }
    if (signal?.aborted) return {};
  }

  // Songs carry exactly the typed name, so it is not misspelled: "blinding
  // lights" must not become the artist "Blinding Light". One word proves
  // nothing: some unknown song is called "Arlena", and Arlene MC was meant.
  const spelledRight =
    plan.tokens.length >= 2 &&
    !trackCorrection &&
    literalTrackRanking.some((row) => row.features.exactTitle);

  const artistPopularity = buildPopularityNormalizer(
    deduplicateArtists(artistPool),
    artistPopularitySignals
  );
  const artistCorrection =
    needArtists && !spelledRight
      ? deriveQueryCorrection(
          trimmed,
          correctionCandidates(artistOutcomes, (entry) => [entry.name], artistPopularity),
          localVocabulary()
        )
      : null;
  const albumCorrection =
    needAlbums && !spelledRight
      ? deriveQueryCorrection(
          trimmed,
          correctionCandidates(albumOutcomes, (entry) => [entry.title, entry.artist?.name ?? '']),
          localVocabulary()
        )
      : null;
  const playlistCorrection =
    needPlaylists && !spelledRight
      ? deriveQueryCorrection(
          trimmed,
          correctionCandidates(playlistOutcomes, (entry) => [entry.name, entry.owner?.name ?? '']),
          localVocabulary()
        )
      : null;

  const dedupedArtistPool = artistPoolFor(artistPool, trackPool);
  const dedupedAlbumPool = deduplicateAlbums(albumPool);
  const dedupedPlaylistPool = uniqueById(playlistPool);

  const literalArtistRanking = needArtists
    ? rankArtistsForQuery(dedupedArtistPool, trimmed, { songs: trackPool, tasteOf })
    : [];
  const artistQuality = assessCandidateQuality({
    scores: literalArtistRanking.slice(0, 10).map((row) => row.baseScore),
    exactMatches: literalArtistRanking.filter((row) => row.baseScore >= 90).length,
    correction: artistCorrection?.corrected ?? null,
    hasProviderFailure: categoryFailed(artistOutcomes),
  });

  const literalAlbumRanking = needAlbums
    ? rankNamedEntities(dedupedAlbumPool, trimmed, {
        namesOf: (album) => [album.title, album.artist?.name],
        positionOf: entityPositionOf(albumOutcomes),
      })
    : [];
  const albumQuality = assessCandidateQuality({
    scores: literalAlbumRanking.slice(0, 10).map((row) => row.baseScore),
    exactMatches: literalAlbumRanking.filter((row) => row.baseScore >= 90).length,
    correction: albumCorrection?.corrected ?? null,
    hasProviderFailure: categoryFailed(albumOutcomes),
  });

  const literalPlaylistRanking = needPlaylists ? rankPlaylists(dedupedPlaylistPool, trimmed) : [];
  const playlistQuality = assessCandidateQuality({
    scores: literalPlaylistRanking.slice(0, 10).map((row) => row.baseScore),
    exactMatches: literalPlaylistRanking.filter((row) => row.baseScore >= 90).length,
    correction: playlistCorrection?.corrected ?? null,
    hasProviderFailure: categoryFailed(playlistOutcomes),
  });

  // ---------------------------------------------------------------------
  // Stage 3: at most one targeted fallback per category (page 1 only).
  //
  // Order of preference:
  // 1. a correction supported by the pool or local vocabulary;
  // 2. a verified alias variant when the literal round was weak;
  // 3. for an empty round only: incomplete-prefix, structured half, version
  //    stem, then the generic longest-token fallback.
  // ---------------------------------------------------------------------
  const fallbackFor = (
    quality: ReturnType<typeof assessCandidateQuality>,
    correction: QueryCorrection | null,
    texts: string[],
    outcomes: ReadonlyArray<ProviderOutcome<unknown[]>>,
    providerFailed: boolean
  ): string | null => {
    if (page !== 1) return null;
    if (correction && !matchesCorrection(correction, texts)) return correction.corrected;
    const empty = !providerFailed && respondedEmpty(outcomes);
    if (!empty && quality.quality !== 'weak') return null;
    const alias = plannedQuery('alias');
    if (alias) return alias;
    if (!empty) return null;
    return (
      plannedQuery('prefix') ??
      plannedQuery('structured') ??
      plannedQuery('version') ??
      plannedQuery('fallback')
    );
  };

  const usableFallback = (value: string | null): string | null =>
    value && normalizeText(value) !== normalized ? value.trim() : null;

  const fallbackTrackQuery = needTracks
    ? usableFallback(
        fallbackFor(
          trackQuality,
          trackCorrection,
          trackPool.flatMap((t) => [t.title, ...t.artists.map((a) => a.name)]),
          trackOutcomes,
          categoryFailed(trackOutcomes)
        )
      )
    : null;
  // While typing, "after dark" must not turn into a search for artists called
  // "After": only a supported spelling correction is worth a second request.
  const isTypingInAll = !full && type === 'all';
  const fallbackArtistQuery =
    needArtists && !(isTypingInAll && !artistCorrection)
      ? usableFallback(
          fallbackFor(
            artistQuality,
            artistCorrection,
            artistPool.map((a) => a.name),
            artistOutcomes,
            categoryFailed(artistOutcomes)
          )
        )
      : null;
  const fallbackAlbumQuery = needAlbums
    ? usableFallback(
        fallbackFor(
          albumQuality,
          albumCorrection,
          albumPool.map((a) => a.title),
          albumOutcomes,
          categoryFailed(albumOutcomes)
        )
      )
    : null;
  const fallbackPlaylistQuery = needPlaylists
    ? usableFallback(
        fallbackFor(
          playlistQuality,
          playlistCorrection,
          playlistPool.map((p) => p.name),
          playlistOutcomes,
          categoryFailed(playlistOutcomes)
        )
      )
    : null;

  if (fallbackTrackQuery || fallbackArtistQuery || fallbackAlbumQuery || fallbackPlaylistQuery) {
    const tasksFor = (fallbackQuery: string) =>
      `${normalizeText(fallbackQuery)}:${page}:${fetchLimit}:relaxed`;
    const fallbackTrackTasks = fallbackTrackQuery
      ? [
          callList(
            'itunes',
            `tracks:${tasksFor(fallbackTrackQuery)}`,
            (queue) =>
              itunes.searchTracks(fallbackTrackQuery, fetchLimit, { ...providerOptions, queue }),
            signal
          ),
          callList(
            'deezer',
            `tracks:${tasksFor(fallbackTrackQuery)}`,
            (queue) =>
              deezer.searchTracks(fallbackTrackQuery, fetchLimit, { ...providerOptions, queue }),
            signal
          ),
          callList(
            'audius',
            `tracks:${tasksFor(fallbackTrackQuery)}`,
            (queue) =>
              audius.searchTracks(fallbackTrackQuery, fetchLimit, { ...providerOptions, queue }),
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
                  (queue) =>
                    itunes.searchArtists(fallbackArtistQuery, fetchLimit, {
                      ...providerOptions,
                      queue,
                    }),
                  signal
                ),
              ]
            : []),
          callList(
            'deezer',
            `artists:${tasksFor(fallbackArtistQuery)}`,
            (queue) =>
              deezer.searchArtists(fallbackArtistQuery, fetchLimit, { ...providerOptions, queue }),
            signal
          ),
          ...(isTypingInAll
            ? []
            : [
                callList(
                  'audius',
                  `artists:${tasksFor(fallbackArtistQuery)}`,
                  (queue) =>
                    audius.searchArtists(fallbackArtistQuery, fetchLimit, {
                      ...providerOptions,
                      queue,
                    }),
                  signal
                ),
              ]),
        ]
      : [];
    const fallbackAlbumTasks = fallbackAlbumQuery
      ? [
          ...(type === 'albums'
            ? [
                callList(
                  'itunes',
                  `albums:${tasksFor(fallbackAlbumQuery)}`,
                  (queue) =>
                    itunes.searchAlbums(fallbackAlbumQuery, fetchLimit, {
                      ...providerOptions,
                      queue,
                    }),
                  signal
                ),
              ]
            : []),
          callList(
            'deezer',
            `albums:${tasksFor(fallbackAlbumQuery)}`,
            (queue) =>
              deezer.searchAlbums(fallbackAlbumQuery, fetchLimit, { ...providerOptions, queue }),
            signal
          ),
        ]
      : [];
    const fallbackPlaylistTasks = fallbackPlaylistQuery
      ? [
          callList(
            'deezer',
            `playlists:${tasksFor(fallbackPlaylistQuery)}`,
            (queue) =>
              deezer.searchPlaylists(fallbackPlaylistQuery, fetchLimit, {
                ...providerOptions,
                queue,
              }),
            signal
          ),
          callList(
            'audius',
            `playlists:${tasksFor(fallbackPlaylistQuery)}`,
            (queue) =>
              audius.searchPlaylists(fallbackPlaylistQuery, fetchLimit, {
                ...providerOptions,
                queue,
              }),
            signal
          ),
        ]
      : [];

    const [fallbackTracks, fallbackArtists, fallbackAlbums, fallbackPlaylists] = await Promise.all([
      inTime(fallbackTrackTasks, fallbackTrackTasks.slice(1, 2)),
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

  // ---------------------------------------------------------------------
  // Stage 4: merge, resolve identities and rank once.
  // ---------------------------------------------------------------------
  const providerPositionOf = trackProviderPositionOf(trackOutcomes);
  const trackRanking = pickRelevant(
    !fallbackTrackQuery && !trackCorrection
      ? literalTrackRanking
      : rankTracks(
          trackPool,
          trimmed,
          trackCorrection?.corrected,
          options?.popularityWeight,
          trackCorrection?.confidence,
          providerPositionOf,
          tasteOf
        ),
    RELEVANCE_FLOOR.tracks,
    hasTextMatch
  );
  const rankedTracks = needTracks ? trackRanking.rows.slice(0, limit) : [];

  const finalArtistPool = artistPoolFor(artistPool, trackPool);
  const artistRanking = pickRelevant(
    !fallbackArtistQuery && !artistCorrection
      ? literalArtistRanking
      : rankArtistsForQuery(finalArtistPool, trimmed, {
          correctedQuery: artistCorrection?.corrected,
          songs: trackPool,
          tasteOf,
        }),
    RELEVANCE_FLOOR.artists
  );
  const rankedArtists = needArtists
    ? artistRanking.rows.map((entry) => entry.item).slice(0, limit)
    : [];

  const finalAlbumPool = deduplicateAlbums(albumPool);
  const albumRanking = pickRelevant(
    !fallbackAlbumQuery && !albumCorrection
      ? literalAlbumRanking
      : rankNamedEntities(finalAlbumPool, trimmed, {
          namesOf: (album) => [album.title, album.artist?.name],
          correctedQuery: albumCorrection?.corrected,
          positionOf: entityPositionOf(albumOutcomes),
        }),
    RELEVANCE_FLOOR.albums
  );
  const rankedAlbums = needAlbums
    ? albumRanking.rows.map((entry) => entry.item).slice(0, limit)
    : [];

  const finalPlaylistPool = uniqueById(playlistPool);
  const playlistRanking = pickRelevant(
    !fallbackPlaylistQuery && !playlistCorrection
      ? literalPlaylistRanking
      : rankPlaylists(finalPlaylistPool, trimmed, playlistCorrection?.corrected),
    RELEVANCE_FLOOR.playlists
  );
  const rankedPlaylists = needPlaylists
    ? playlistRanking.rows.map((entry) => entry.item).slice(0, limit)
    : [];

  const results: SearchResults = {
    providers: summarizeOutcomes(allOutcomes),
    partial: hasPartialFailure(allOutcomes) || isIncomplete,
    allProvidersFailed: allProvidersFailed(allOutcomes),
    intent: plan.intent,
  };

  const appliedCorrection =
    trackCorrection ?? artistCorrection ?? albumCorrection ?? playlistCorrection;
  if (appliedCorrection) {
    results.correction = {
      original: typed,
      corrected: appliedCorrection.corrected,
    };
  }

  const topResult = pickTop(plan.tokens, plan.intent, tasteOf, {
    track: needTracks ? trackRanking.rows[0] : undefined,
    artist: needArtists ? artistRanking.rows[0] : undefined,
    album: needAlbums ? albumRanking.rows[0] : undefined,
    playlist: needPlaylists ? playlistRanking.rows[0] : undefined,
  });
  if (topResult) results.topResult = topResult;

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

  settleGuesses(results, {
    tracks: trackRanking,
    artists: artistRanking,
    albums: albumRanking,
    playlists: playlistRanking,
  });
  return results;
}

/** Clears the in-flight map; used by tests. */
export function resetSearchEngineState(): void {
  resetSearchProviderInFlight();
}
