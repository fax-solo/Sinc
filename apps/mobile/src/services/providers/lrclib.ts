/**
 * On-device lyrics via LRCLIB. A search returns every version people uploaded
 * for a song; the one whose length fits and whose timing most others share wins.
 * No API key, LibreCopyright.
 *
 * Failure semantics of the ladder matter downstream: the lyrics store
 * negative-caches a `provider: 'none'` miss for a week, so a miss must only
 * be reported when LRCLIB actually answered. A track whose lookup failed at
 * the transport layer (timeout, 5xx, weak network) throws
 * `LyricsUnreachableError` instead — the store then retries on the next
 * open/download rather than silencing the track for 7 days.
 */
import type { CanonicalTrack, LyricLine, TrackLyrics } from '@sinc/shared';
import { ProviderError } from './http';
import { askPatiently, LYRICS_USER_AGENT } from './lyricsRequest';
import { createRateLimiter } from './rateLimit';
import {
  pickBestLyricsCandidate,
  scoreLyricsCandidate,
  splitArtistCredit,
  type LyricsCandidate,
} from '../lyrics/matchLyricsCandidate';
import { mostAgreed } from '../lyrics/lyricsTiming';
import { hasWordStamps, parseEnhancedLrc, parsePlainLrc } from '../lyrics/importLyrics';

const BASE_URL = 'https://lrclib.net';
/** Several songs looked up at once are otherwise refused. */
const limiter = createRateLimiter({ minIntervalMs: 250 });
/** Versions this close to the song's length are of the same recording. */
const SAME_LENGTH_MS = 2_500;
/** Versions further below the best match are of another recording. */
const SCORE_MARGIN = 15;
const MIN_SCORE = 40;
const MAX_COMPARED = 8;
const DEDUP_WINDOW_MS = 6000;
/**
 * Per-request cap. Phone-only deployments ride weak Wi-Fi; the default 10 s
 * turns a full miss into 30 s of dead time. 6 s per step keeps a miss
 * bounded (~18 s absolute worst case) while still beating slow responses.
 */
export const LRCLIB_STEP_TIMEOUT_MS = 6_000;

/** All ladder steps failed at transport level — nothing is known for sure. */
export class LyricsUnreachableError extends Error {
  constructor(message = 'Lyrics provider unreachable') {
    super(message);
    this.name = 'LyricsUnreachableError';
  }
}

interface LrclibItem {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  language?: string | null;
  instrumental?: boolean;
}

function normalize(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      // Arabic visual twin letters fold to their canonical glyph: the same
      // song is spelled alternately with ة/ه and ى/ي across LRCLIB and the
      // catalogs, and exact equality/containment silently failed before.
      .replace(/[\u0629\u06C0\u06C2]/g, '\u0647')
      .replace(/[\u0649\u06CC\u06C1\u06D2]/g, '\u064A')
      .replace(/\u0640/g, '')
      .replace(/\s+/g, ' ')
  );
}

/**
 * Strips consumer suffixes like "(feat. X)", "[Live at …]", "(Deluxe Edition
 * Remix)" — the parenthesized tails that break exact matches against LRCLIB's
 * canonical titles. Only bracket groups containing a variant keyword are
 * dropped; anything else (artist names, subtitles) is preserved, and matching
 * falls back to substring logic so an over-stripped title still scores.
 */
function stripQualifiers(title: string): string {
  const variant =
    /(feat|ft|featuring|with|live|remix|remaster|radio|edit|version|mix|cover|acoustic|acapella|instrumental|perf|deluxe|extended|sped|slowed|reverb)/i;
  let out = title;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(/[([{][^)\]}]*[)\]}]/g, (group) =>
      variant.test(group) ? ' ' : group
    );
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function candidateOf(item: LrclibItem): LyricsCandidate {
  return {
    title: item.trackName ?? '',
    artists: splitArtistCredit(item.artistName ?? ''),
    durationMs: item.duration ? item.duration * 1000 : undefined,
    albumTitle: item.albumName,
  };
}

/** The best timed version, or null when none fits this recording. */
function pickSynced(trackId: string, track: CanonicalTrack, items: LrclibItem[]) {
  const matching = items
    .filter((item) => item.syncedLyrics)
    .map((item) => ({ item, score: scoreLyricsCandidate(track, candidateOf(item)) }))
    .filter(({ score }) => score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score);
  const alike = matching.filter(({ score }) => score >= (matching[0]?.score ?? 0) - SCORE_MARGIN);
  const sameLength = alike.filter(
    ({ item }) =>
      track.durationMs > 0 &&
      Math.abs((item.duration ?? 0) * 1000 - track.durationMs) <= SAME_LENGTH_MS
  );
  const versions = (sameLength.length > 0 ? sameLength : alike.slice(0, 1))
    .slice(0, MAX_COMPARED)
    .map(({ item }) => buildLyrics(trackId, item))
    .filter((lyrics) => lyrics.synced);
  return versions[mostAgreed(versions.map((version) => version.lines))] ?? null;
}

function pickPlain(trackId: string, track: CanonicalTrack, items: LrclibItem[]) {
  const best = pickBestLyricsCandidate(
    track,
    items.filter((item) => item.plainLyrics),
    candidateOf
  );
  return best ? buildLyrics(trackId, { plainLyrics: best.plainLyrics }) : null;
}

/**
 * Parses an LRC string into timed lines. Enhanced LRC keeps its inline word
 * timestamps; plain LRC stays line-only. Identical consecutive frames are
 * collapsed.
 */
export function parseLrc(lrc: string): LyricLine[] {
  const parsed = hasWordStamps(lrc) ? parseEnhancedLrc(lrc) : parsePlainLrc(lrc);
  const lines = [...parsed].sort((a, b) => a.timeMs - b.timeMs);
  const deduped: LyricLine[] = [];
  let last: LyricLine | null = null;
  for (const line of lines) {
    if (last && line.text === last.text && line.timeMs - last.timeMs < DEDUP_WINDOW_MS) {
      last = line;
      continue;
    }
    deduped.push(line);
    last = line;
  }
  return deduped;
}

/** One ladder probe with outcome semantics. */
interface ProbeResult {
  /** Item payload for `get` endpoints (null when absent). */
  item?: LrclibItem | null;
  /** List payload for `search` endpoints (null when absent). */
  list?: LrclibItem[] | null;
  /** Provider answered with a definitive "no such track" (404 / empty list). */
  absent: boolean;
  /** Request died without an answer (timeout / network / 5xx). */
  failed: boolean;
}

async function probe(url: string): Promise<ProbeResult> {
  try {
    const body = await limiter.schedule(() =>
      askPatiently<LrclibItem | LrclibItem[]>(
        url,
        { headers: { Accept: 'application/json', 'User-Agent': LYRICS_USER_AGENT } },
        LRCLIB_STEP_TIMEOUT_MS
      )
    );
    if (Array.isArray(body)) {
      return { list: body, absent: body.length === 0, failed: false };
    }
    return { item: body, absent: false, failed: false };
  } catch (err) {
    // 404 is LRCLIB's explicit "no such track" — authoritative miss evidence.
    const notFound = err instanceof ProviderError && err.status === 404;
    return { absent: notFound, failed: !notFound };
  }
}

export const lrclib = {
  async getLyrics(trackId: string, track: CanonicalTrack): Promise<TrackLyrics> {
    const artist = track.artists[0]?.name ?? '';
    const byArtist = artist ? `&artist_name=${encodeURIComponent(artist)}` : '';
    const stripped = stripQualifiers(track.title);
    const searchFor = (title: string) =>
      `${BASE_URL}/api/search?track_name=${encodeURIComponent(title)}${byArtist}`;
    const durationSec = Math.round(track.durationMs / 1000);
    const steps = [
      searchFor(track.title),
      // "(feat. X)" and "(remix)" are the most common reasons for a miss.
      ...(stripped && normalize(stripped) !== normalize(track.title) ? [searchFor(stripped)] : []),
      `${BASE_URL}/api/get?` +
        `track_name=${encodeURIComponent(track.title)}` +
        `&artist_name=${encodeURIComponent(track.artists.map((a) => a.name).join(', '))}` +
        (track.album?.title ? `&album_name=${encodeURIComponent(track.album.title)}` : '') +
        (durationSec > 0 ? `&duration=${durationSec}` : ''),
      // The full-text index finds other spellings the fields refuse.
      `${BASE_URL}/api/search?q=` +
        encodeURIComponent([stripped || track.title, artist].filter(Boolean).join(' ')),
    ];

    let plain: TrackLyrics | null = null;
    let answered = false;
    for (const url of steps) {
      const found = await probe(url);
      // One dead request means the next ones would only cost time as well.
      if (found.failed) {
        if (answered) continue;
        break;
      }
      answered = true;
      const items = found.list ?? (found.item ? [found.item] : []);
      const synced = pickSynced(trackId, track, items);
      if (synced) return synced;
      plain ??= pickPlain(trackId, track, items);
    }
    if (plain) return plain;
    // A miss is only trustworthy when LRCLIB actually answered.
    if (!answered) throw new LyricsUnreachableError();
    return {
      trackId,
      provider: 'none',
      synced: false,
      lines: [],
      plain: undefined,
      language: null,
    };
  },
};

function buildLyrics(trackId: string, hit: LrclibItem): TrackLyrics {
  const base = { trackId, provider: 'lrclib', language: hit.language ?? null };
  const lines = hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : [];
  if (lines.length > 0) return { ...base, synced: true, lines };
  return { ...base, synced: false, lines: [], plain: hit.plainLyrics || undefined };
}
