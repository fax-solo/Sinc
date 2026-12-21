/**
 * Anonymous Spotify playlist import (no account, no API keys).
 *
 * Extracted from musicApi: playlist URL/URI parsing, the public embed/
 * pathfinder fetch and matching Spotify rows onto canonical catalog tracks.
 */
import { normalizeText, rankTracksForQuery, type CanonicalTrack } from '@sinc/shared';
import { providerFetchText } from '../providers/http';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export interface SpotifyImportPlaylist {
  id: string;
  name: string;
  owner: string;
  artworkUrl: string | null;
  totalCount: number;
  truncated: boolean;
  /** True when some pages could not be read; tracks already fetched were kept. */
  partial?: boolean;
}

export interface SpotifyImportResult {
  playlist: SpotifyImportPlaylist;
  tracks: CanonicalTrack[];
  counts: {
    fetched: number;
    matched: number;
    unresolved: number;
    duplicates: number;
  };
}

export interface SpotifyImportProgress {
  stage: 'playlist' | 'matching';
  /** Tracks processed so far (matching stage). */
  matched: number;
  total: number;
}

export interface SpotifyImportOptions {
  signal?: AbortSignal;
  onProgress?: (progress: SpotifyImportProgress) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Import cancelled');
  error.name = 'AbortError';
  throw error;
}

/** --- Spotify playlist import (anon; no keys, mirrors server lib/spotify.ts) --- */

const SPOTIFY_UA =
  'Mozilla/5.0 (Linux; Android 13; Sinc) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const BOOTSTRAP_TRACK_ID = '4uLU6hMCjMI75M1A2tKUQC';
/** Known persisted-query hashes, tried until one answers. */
const PATHFINDER_SHAS = [
  'a65e12194ed5fc443a1cdebed5fabe33ca5b07b987185d63c72483867ad13cb4',
] as const;
/** Last hash that worked, reused for the rest of the session. */
let workingPathfinderSha: string | null = null;
/** The anonymous token is reusable for a short while. */
const TOKEN_TTL_MS = 30 * 60 * 1000;
let cachedToken: { token: string; at: number } | null = null;
let tokenInFlight: Promise<string> | null = null;
const MAX_IMPORT_TRACKS = 1000;
const SPOTIFY_API_TIMEOUT_MS = 30_000;

/** Order-agnostic: `id` may appear before/after `type` on the script tag. */
const NEXT_DATA_SCRIPT_RE = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/;

export function extractNextDataScript(html: string): string | null {
  const match = html.match(NEXT_DATA_SCRIPT_RE);
  return match ? match[1] : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parsePlaylistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const uri = input.match(/^spotify:playlist:([A-Za-z0-9]{22})$/);
  if (uri) return uri[1];
  const url = input.match(/open\.spotify\.com\/(?:embed\/)?playlist\/([A-Za-z0-9]{22})/);
  return url?.[1] ?? null;
}

async function fetchAnonymousToken(signal?: AbortSignal): Promise<string> {
  const html = await providerFetchText(
    `https://open.spotify.com/embed/track/${BOOTSTRAP_TRACK_ID}`,
    { headers: { 'User-Agent': SPOTIFY_UA }, signal },
    SPOTIFY_API_TIMEOUT_MS
  );
  const body = extractNextDataScript(html);
  if (!body) throw new Error('Could not reach Spotify');
  const data: unknown = JSON.parse(body);
  const token = (
    data as {
      props?: { pageProps?: { state?: { settings?: { session?: { accessToken?: unknown } } } } };
    }
  )?.props?.pageProps?.state?.settings?.session?.accessToken;
  if (typeof token !== 'string' || !token) throw new Error('Could not authenticate with Spotify');
  return token;
}

/** Reuses a fresh token and dedupes concurrent bootstraps. */
async function bootstrapAnonymousToken(signal?: AbortSignal): Promise<string> {
  if (cachedToken && Date.now() - cachedToken.at < TOKEN_TTL_MS) return cachedToken.token;
  if (!tokenInFlight) {
    tokenInFlight = fetchAnonymousToken(signal)
      .then((token) => {
        cachedToken = { token, at: Date.now() };
        return token;
      })
      .finally(() => {
        tokenInFlight = null;
      });
  }
  return tokenInFlight;
}

interface SpotifyRawTrack {
  uri: string;
  title: string;
  artists: string[];
  durationMs: number;
}

interface SpotifyPlaylistPage {
  items: SpotifyRawTrack[];
  /** Exact fully-importable count when known (pathfinder); null on the embed fallback. */
  totalCount: number | null;
  name: string;
  owner: string;
  artworkUrl: string | null;
}

/** --- match cache ---------------------------------------------------------- */

interface CachedMatch {
  at: number;
  track: CanonicalTrack;
}

const MATCH_CACHE_MAX = 500;

function matchCacheKey(item: SpotifyRawTrack): string {
  return [
    normalizeText(item.title),
    item.artists.map((artist) => normalizeText(artist)).join('|'),
    Math.round(item.durationMs / 1000),
  ].join('::');
}

function readMatchCache(): Record<string, CachedMatch> {
  return storage.getObject<Record<string, CachedMatch>>(STORAGE_KEYS.SPOTIFY_MATCH_CACHE) ?? {};
}

function writeMatchCache(cache: Record<string, CachedMatch>): void {
  const keys = Object.keys(cache);
  if (keys.length > MATCH_CACHE_MAX) {
    const oldest = keys
      .map((key) => [key, cache[key]?.at ?? 0] as const)
      .sort((a, b) => a[1] - b[1])
      .slice(0, keys.length - MATCH_CACHE_MAX);
    for (const [key] of oldest) delete cache[key];
  }
  try {
    storage.setObject(STORAGE_KEYS.SPOTIFY_MATCH_CACHE, cache);
  } catch {
    // Caching is an optimisation; a full disk must never fail an import.
  }
}

/** Test isolation: caches survive between cases in one process. */
export function resetSpotifyImportState(): void {
  storage.remove(STORAGE_KEYS.SPOTIFY_MATCH_CACHE);
  cachedToken = null;
  tokenInFlight = null;
  workingPathfinderSha = null;
}

async function fetchPlaylistPage(
  playlistId: string,
  token: string,
  offset: number,
  sha: string,
  signal?: AbortSignal
): Promise<SpotifyPlaylistPage> {
  const url =
    `https://api-partner.spotify.com/pathfinder/v1/query?` +
    `operationName=fetchPlaylist&` +
    `variables=${encodeURIComponent(
      JSON.stringify({
        uri: `spotify:playlist:${playlistId}`,
        offset,
        limit: 100,
        enableWatchFeedEntrypoint: false,
      })
    )}&` +
    `extensions=${encodeURIComponent(
      JSON.stringify({ persistedQuery: { version: 1, sha256Hash: sha } })
    )}`;
  const text = await providerFetchText(
    url,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'app-platform': 'WebPlayer',
        Accept: 'application/json',
        'User-Agent': SPOTIFY_UA,
      },
      signal,
    },
    SPOTIFY_API_TIMEOUT_MS
  );
  const json = JSON.parse(text) as {
    errors?: unknown;
    data?: {
      playlistV2?: {
        name?: unknown;
        ownerV2?: { data?: { name?: unknown } };
        images?: { items?: unknown };
        content?: { totalCount?: unknown; items?: unknown };
      };
    };
  };
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    throw new Error('Spotify rejected the playlist query');
  }
  const data = json.data?.playlistV2;
  const content = data?.content;
  if (!data || !content || !Array.isArray(content.items)) {
    throw new Error('Spotify returned an unexpected playlist response');
  }
  const rawItems = content.items;
  const items: SpotifyRawTrack[] = [];
  for (const raw of rawItems) {
    const trackEl = (raw as { itemV2?: { data?: unknown } })?.itemV2?.data as
      | {
          __typename?: unknown;
          uri?: unknown;
          name?: unknown;
          trackDuration?: unknown;
          artists?: unknown;
        }
      | undefined;
    if (!trackEl || trackEl.__typename !== 'Track') continue;
    const title = typeof trackEl.name === 'string' ? trackEl.name.trim() : '';
    if (!title) continue;
    const duration = (trackEl.trackDuration ?? {}) as { totalMilliseconds?: unknown };
    const artistsNode = (trackEl.artists ?? {}) as { items?: unknown };
    const artistItems = Array.isArray(artistsNode.items) ? artistsNode.items : [];
    const artists = artistItems
      .map((a) => (a as { profile?: { name?: unknown } })?.profile?.name)
      .filter((n): n is string => typeof n === 'string' && n.length > 0);
    items.push({
      uri: typeof trackEl.uri === 'string' ? trackEl.uri : '',
      title,
      artists,
      durationMs: typeof duration.totalMilliseconds === 'number' ? duration.totalMilliseconds : 0,
    });
  }

  return {
    items,
    totalCount: typeof content.totalCount === 'number' ? content.totalCount : null,
    name: typeof data?.name === 'string' ? data.name : 'Spotify playlist',
    owner: typeof data?.ownerV2?.data?.name === 'string' ? data.ownerV2.data.name : '',
    artworkUrl: firstCoverUrl((data?.images ?? {})?.items),
  };
}

/** Tries every known query hash until one returns a usable page. */
async function fetchFirstPage(
  playlistId: string,
  token: string,
  signal?: AbortSignal
): Promise<SpotifyPlaylistPage> {
  const ordered = workingPathfinderSha
    ? [workingPathfinderSha, ...PATHFINDER_SHAS.filter((sha) => sha !== workingPathfinderSha)]
    : [...PATHFINDER_SHAS];
  let lastError: unknown = null;
  for (const sha of ordered) {
    throwIfAborted(signal);
    try {
      const page = await fetchPlaylistPage(playlistId, token, 0, sha, signal);
      workingPathfinderSha = sha;
      return page;
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
      console.warn('Spotify pathfinder hash failed, trying the next one:', error);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Spotify playlist query failed');
}

/** One bounded retry so a single dropped page does not end the import. */
async function fetchPlaylistPageWithRetry(
  playlistId: string,
  token: string,
  offset: number,
  signal?: AbortSignal
): Promise<SpotifyPlaylistPage> {
  const sha = workingPathfinderSha ?? PATHFINDER_SHAS[0];
  try {
    return await fetchPlaylistPage(playlistId, token, offset, sha, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    await delay(350);
    throwIfAborted(signal);
    return fetchPlaylistPage(playlistId, token, offset, sha, signal);
  }
}

/** Fallback: parse the public embed page (capped at 100 tracks). */
async function fetchPlaylistFromEmbed(
  playlistId: string,
  signal?: AbortSignal
): Promise<SpotifyPlaylistPage> {
  const html = await providerFetchText(
    `https://open.spotify.com/embed/playlist/${playlistId}`,
    { headers: { 'User-Agent': SPOTIFY_UA }, signal },
    SPOTIFY_API_TIMEOUT_MS
  );
  const body = extractNextDataScript(html);
  if (!body) {
    throw new Error(
      'Spotify returned no tracks for this playlist (it may be private or Spotify restricted this link).'
    );
  }
  const json: unknown = JSON.parse(body);
  const entity = (
    json as {
      props?: { pageProps?: { state?: { data?: { entity?: unknown } } } };
    }
  )?.props?.pageProps?.state?.data?.entity as
    { name?: unknown; subtitle?: unknown; coverArt?: unknown; trackList?: unknown } | undefined;

  const trackList = Array.isArray(entity?.trackList) ? entity.trackList : [];
  const items: SpotifyRawTrack[] = [];
  for (const raw of trackList) {
    const item = raw as { uri?: unknown; title?: unknown; subtitle?: unknown; duration?: unknown };
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const artists =
      typeof item.subtitle === 'string'
        ? item.subtitle
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    items.push({
      uri: typeof item.uri === 'string' ? item.uri : '',
      title,
      artists,
      durationMs: typeof item.duration === 'number' ? item.duration : 0,
    });
  }

  return {
    items,
    totalCount: null,
    name: typeof entity?.name === 'string' ? entity.name : 'Spotify playlist',
    owner: typeof entity?.subtitle === 'string' ? entity.subtitle : '',
    artworkUrl: coverArtUrl(entity?.coverArt),
  };
}

function firstCoverUrl(items: unknown): string | null {
  if (!Array.isArray(items)) return null;
  const first = items[0] as { sources?: unknown } | undefined;
  if (!first) return null;
  if (Array.isArray(first.sources)) {
    const source = first.sources[0] as { url?: unknown } | undefined;
    if (source && typeof source.url === 'string') return source.url;
  }
  return null;
}

function coverArtUrl(coverArt: unknown): string | null {
  if (!coverArt || typeof coverArt !== 'object') return null;
  const art = coverArt as { sources?: unknown[]; uri?: unknown };
  if (Array.isArray(art.sources)) {
    const first = art.sources[0] as { url?: unknown } | undefined;
    if (first && typeof first.url === 'string') return first.url;
  }
  return typeof art.uri === 'string' ? art.uri : null;
}

async function matchOneSpotifyTrack(
  item: SpotifyRawTrack,
  cache: Record<string, CachedMatch>,
  signal?: AbortSignal
): Promise<CanonicalTrack> {
  const key = matchCacheKey(item);
  const cached = cache[key]?.track;
  if (cached) return cached;

  const query = `${item.title} ${item.artists.join(' ')}`.trim();
  const tryProvider = async (
    search: () => Promise<CanonicalTrack[]>
  ): Promise<CanonicalTrack | null> => {
    try {
      return pickBestMatch(item, await search());
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  };

  // Deezer first: it allows 50 requests / 5 s. iTunes is the scarce provider
  // (20 / min), so it only sees the misses.
  let matched = await tryProvider(() => deezer.searchTracks(query, 25, { signal }));
  if (!matched) {
    matched = await tryProvider(() => itunes.searchTracks(query, 25, { signal }));
  }
  if (matched) {
    cache[key] = { at: Date.now(), track: matched };
    return matched;
  }

  const id = item.uri.split(':').pop() ?? '';
  return {
    id: `spotify:${id}`,
    title: item.title,
    artists: item.artists.map((name) => ({
      id: `spotify:${name}`,
      name,
      providerIds: {},
      genres: [],
    })),
    durationMs: item.durationMs,
    providerIds: { spotify: id },
    explicit: false,
  };
}

/**
 * Matches import tracks against the catalog with bounded concurrency. Order is
 * preserved so playlist positions survive.
 */
const SPOTIFY_MATCH_CONCURRENCY = 8;

async function matchSpotifyTracks(
  items: SpotifyRawTrack[],
  cache: Record<string, CachedMatch>,
  options: SpotifyImportOptions = {}
): Promise<CanonicalTrack[]> {
  const out: CanonicalTrack[] = new Array(items.length);
  let next = 0;
  let done = 0;
  const report = () => {
    // Batch UI updates: one per five tracks (and the final one).
    if (done === items.length || done % 5 === 0) {
      options.onProgress?.({ stage: 'matching', matched: done, total: items.length });
    }
  };
  const lanes = Math.min(SPOTIFY_MATCH_CONCURRENCY, items.length);
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      while (next < items.length) {
        throwIfAborted(options.signal);
        const index = next;
        next += 1;
        out[index] = await matchOneSpotifyTrack(items[index], cache, options.signal);
        done += 1;
        report();
      }
    })
  );
  return out;
}

/** True when a requested artist appears in (or contains) a candidate credit. */
function artistsOverlap(requested: string[], candidate: CanonicalTrack): boolean {
  if (requested.length === 0) return true;
  const names = candidate.artists.map((artist) => normalizeText(artist.name));
  return requested.some((name) => {
    const wanted = normalizeText(name);
    if (!wanted) return false;
    return names.some(
      (candidateName) =>
        candidateName === wanted || candidateName.includes(wanted) || wanted.includes(candidateName)
    );
  });
}

/**
 * Picks the best catalog row with the shared relevance engine (version-aware,
 * token/fuzzy matching, Arabic normalization) plus a duration guard.
 */
function pickBestMatch(item: SpotifyRawTrack, candidates: CanonicalTrack[]): CanonicalTrack | null {
  if (candidates.length === 0) return null;
  const query = `${item.title} ${item.artists.join(' ')}`.trim();
  const ranked = rankTracksForQuery(candidates, query);
  for (const row of ranked.slice(0, 10)) {
    if (!artistsOverlap(item.artists, row.track)) continue;
    const knownDuration = item.durationMs > 0 && row.track.durationMs > 0;
    const durationDiffSec = knownDuration
      ? Math.abs(row.track.durationMs - item.durationMs) / 1000
      : 0;
    if (knownDuration && durationDiffSec > 15) continue;
    if (row.score >= 80 || (row.features.exactTitle && durationDiffSec <= 3)) {
      return row.track;
    }
  }
  return null;
}

export async function importSpotifyPlaylist(
  url: string,
  options: SpotifyImportOptions = {}
): Promise<SpotifyImportResult> {
  throwIfAborted(options.signal);
  const playlistId = parsePlaylistId(url);
  if (!playlistId) throw new Error('Not a valid Spotify playlist link');

  const items: SpotifyRawTrack[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  const feedItems = (raw: SpotifyRawTrack[]): number => {
    let skipped = 0;
    for (const item of raw) {
      const key = `${normalizeText(item.title)}|${normalizeText(item.artists[0] ?? '')}`;
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      items.push(item);
    }
    return skipped;
  };

  const metadata: {
    name: string;
    owner: string;
    artworkUrl: string | null;
    totalCount: number | null;
  } = { name: '', owner: '', artworkUrl: null, totalCount: null };
  let embedFallback = false;
  let partial = false;

  try {
    const token = await bootstrapAnonymousToken(options.signal);
    throwIfAborted(options.signal);
    options.onProgress?.({ stage: 'playlist', matched: 0, total: 0 });
    const first = await fetchFirstPage(playlistId, token, options.signal);
    throwIfAborted(options.signal);
    metadata.name = first.name;
    metadata.owner = first.owner;
    metadata.artworkUrl = first.artworkUrl;
    metadata.totalCount = first.totalCount;
    duplicates += feedItems(first.items);

    // Overlap page fetches in a small window while still feeding them in
    // playlist order (each page is independent on Spotify's side).
    const PAGE_WINDOW = 3;
    const pendingPages = new Map<number, Promise<SpotifyPlaylistPage | null>>();
    let nextOffset = 100;
    const startPage = (offset: number): void => {
      pendingPages.set(
        offset,
        fetchPlaylistPageWithRetry(playlistId, token, offset, options.signal).catch(() => null)
      );
    };
    for (let index = 0; index < PAGE_WINDOW && nextOffset < MAX_IMPORT_TRACKS; index += 1) {
      startPage(nextOffset);
      nextOffset += 100;
    }
    for (let offset = 100; offset < MAX_IMPORT_TRACKS; offset += 100) {
      if (metadata.totalCount !== null && items.length >= metadata.totalCount) break;
      throwIfAborted(options.signal);
      const page = await pendingPages.get(offset);
      pendingPages.delete(offset);
      if (!page) {
        // Keep everything fetched so far instead of discarding it for the
        // 100-track embed fallback.
        console.warn('Spotify page fetch stopped early; keeping fetched tracks');
        partial = true;
        break;
      }
      if (page.totalCount !== null) metadata.totalCount = page.totalCount;
      metadata.name = page.name || metadata.name;
      metadata.owner = page.owner || metadata.owner;
      metadata.artworkUrl = page.artworkUrl || metadata.artworkUrl;
      duplicates += feedItems(page.items);
      // A short page can be caused by unavailable entries, not the end.
      if (page.items.length === 0) break;
      if (nextOffset < MAX_IMPORT_TRACKS) {
        startPage(nextOffset);
        nextOffset += 100;
      }
    }
  } catch (e) {
    if (options.signal?.aborted) throw e;
    console.warn('Spotify pathfinder failed, trying the embed fallback:', e);
  }

  // Fill from the public embed when pathfinder failed or returned fewer than
  // its 100-track window. Already-fetched tracks are never discarded.
  if (items.length === 0 || partial) {
    try {
      const fromEmbed = await fetchPlaylistFromEmbed(playlistId, options.signal);
      throwIfAborted(options.signal);
      const before = items.length;
      duplicates += feedItems(fromEmbed.items);
      if (before === 0) {
        metadata.name = fromEmbed.name;
        metadata.owner = fromEmbed.owner;
        metadata.artworkUrl = fromEmbed.artworkUrl;
        metadata.totalCount = fromEmbed.totalCount;
      } else {
        metadata.name = metadata.name || fromEmbed.name;
        metadata.owner = metadata.owner || fromEmbed.owner;
        metadata.artworkUrl = metadata.artworkUrl ?? fromEmbed.artworkUrl;
      }
      embedFallback = true;
    } catch (embedError) {
      if (options.signal?.aborted) throw embedError;
      // Partial pathfinder results are still worth keeping.
      if (items.length === 0) throw embedError;
      console.warn('Spotify embed fallback failed; keeping partial import:', embedError);
      partial = true;
    }
  }

  if (items.length === 0) {
    throw new Error(
      'Spotify returned no tracks for this playlist (it may be private or Spotify restricted this link).'
    );
  }

  throwIfAborted(options.signal);
  options.onProgress?.({ stage: 'matching', matched: 0, total: items.length });
  const matchCache = readMatchCache();
  const tracks = await matchSpotifyTracks(items, matchCache, options);
  writeMatchCache(matchCache);
  return {
    playlist: {
      id: `spotify:playlist:${playlistId}`,
      name: metadata.name || 'Imported from Spotify',
      owner: metadata.owner || 'Spotify',
      artworkUrl: metadata.artworkUrl,
      totalCount: metadata.totalCount ?? items.length,
      truncated:
        partial || items.length >= MAX_IMPORT_TRACKS || (embedFallback && items.length >= 100),
      ...(partial ? { partial: true } : {}),
    },
    tracks,
    counts: {
      fetched: items.length,
      matched: tracks.filter((t) => !t.id.startsWith('spotify:')).length,
      unresolved: tracks.filter((t) => t.id.startsWith('spotify:')).length,
      duplicates,
    },
  };
}
