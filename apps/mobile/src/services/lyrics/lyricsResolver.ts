/**
 * Keyless-first lyrics resolution chain.
 *
 * Providers are independent modules with their own timeouts and failure
 * semantics. The policy is explicit:
 *
 * 1. Prefer genuine word timing over line timing, and line timing over plain.
 * 2. Try the dependable line/plain sources (LRCLIB) first so something is
 *    always held, then the word-capable community sources (AMLL, then Spicy).
 * 3. Stop as soon as word-synced lyrics are held. On this client Spicy cannot
 *    run at all (no supported credential for a native app), so AMLL word timing
 *    is the best result available and skipping Spicy is not skipping a
 *    configured provider.
 * 4. Never replace a better held result with a worse one.
 *
 * A total transport failure throws, so the store does not stamp a week-long
 * negative cache entry after a network blip.
 */
import { type CanonicalTrack, type LyricLine, type TrackLyrics } from '@sinc/shared';
import { lrclib, parseLrc } from '../providers/lrclib';
import { fetchAmllLyrics } from '../providers/amll';
import { fetchSpicyLyrics } from '../providers/spicyLyrics';
import { ProviderError, providerFetchJson } from '../providers/http';
import { useLyricsSources } from './lyricsSources';
import { pickBestLyricsCandidate } from './matchLyricsCandidate';
import { lyricsQualityRank } from './lyricSync';
import { INSTRUMENTAL_TEXT, isInstrumentalPlaceholder } from './instrumentalPlaceholder';

const NETEASE_TIMEOUT_MS = 5_000;
/** It searches for about 5.6 s before it answers that it has nothing. */
const OVH_TIMEOUT_MS = 8_000;
const NETEASE_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 13; Sinc)',
  Referer: 'https://music.163.com/',
};

interface NeteaseSong {
  id?: number;
  name?: string;
  duration?: number;
  artists?: Array<{ name?: string }>;
}

interface NeteaseSearchResponse {
  result?: { songs?: NeteaseSong[] };
}

interface NeteaseLyricResponse {
  lrc?: { lyric?: string };
}

interface ProviderAttempt {
  lyrics: TrackLyrics | null;
  /** True when the provider answered (even with "nothing"), false on transport errors. */
  answered: boolean;
}

interface LyricsProvider {
  readonly name: string;
  /** Providers that can produce word/syllable timing. */
  readonly wordCapable?: boolean;
  fetch(track: CanonicalTrack): Promise<ProviderAttempt>;
}

export function preferLyrics(
  current: TrackLyrics | null,
  candidate: TrackLyrics | null
): TrackLyrics | null {
  if (!candidate) return current;
  if (!current) return candidate;
  return lyricsQualityRank(candidate) > lyricsQualityRank(current) ? candidate : current;
}

const lrclibProvider: LyricsProvider = {
  name: 'lrclib',
  async fetch(track) {
    try {
      const lyrics = await lrclib.getLyrics(track.id, track);
      return { lyrics, answered: true };
    } catch {
      return { lyrics: null, answered: false };
    }
  },
};

const amllProvider: LyricsProvider = {
  name: 'amll-ttml-db',
  wordCapable: true,
  async fetch(track) {
    if (!useLyricsSources.getState().amllEnabled) return { lyrics: null, answered: false };
    const lyrics = await fetchAmllLyrics(track);
    return { lyrics, answered: lyrics != null };
  },
};

/**
 * Kept in the chain for a future server-backed deployment. On Android it is a
 * no-op: `fetchSpicyLyrics` never reads a credential and never requests.
 */
const spicyProvider: LyricsProvider = {
  name: 'spicy-lyrics',
  wordCapable: true,
  async fetch(track) {
    const lyrics = await fetchSpicyLyrics(track);
    return { lyrics, answered: lyrics != null };
  },
};

/** Finds the best NetEase track id for a canonical track, or null. */
async function findNeteaseId(track: CanonicalTrack): Promise<number | null> {
  const query = `${track.artists[0]?.name ?? ''} ${track.title}`.trim();
  if (!query) return null;
  const json = await providerFetchJson<NeteaseSearchResponse>(
    `https://music.163.com/api/search/get?s=${encodeURIComponent(query)}&type=1&limit=10`,
    { headers: NETEASE_HEADERS },
    NETEASE_TIMEOUT_MS
  );
  const best = pickBestLyricsCandidate(track, json.result?.songs ?? [], (song) => ({
    title: song.name ?? '',
    artists: (song.artists ?? []).map((artist) => artist.name ?? '').filter(Boolean),
    durationMs: typeof song.duration === 'number' ? song.duration : undefined,
  }));
  return best?.id ?? null;
}

/** Drops the credit header lines NetEase prepends (often as "?? : Name"). */
function stripNeteaseCredits(lines: LyricLine[]): LyricLine[] {
  return lines.filter((line) => {
    const text = line.text.trim();
    if (!text) return false;
    if (line.timeMs < 10_000 && /^(?:\?\?|[^:：]{1,12})\s*[:：]\s*\S/.test(text)) return false;
    return true;
  });
}

const neteaseProvider: LyricsProvider = {
  name: 'netease',
  async fetch(track) {
    try {
      const id = await findNeteaseId(track);
      if (id == null) return { lyrics: null, answered: true };
      const json = await providerFetchJson<NeteaseLyricResponse>(
        `https://music.163.com/api/song/lyric?id=${id}&lv=-1&kv=-1&tv=-1`,
        { headers: NETEASE_HEADERS },
        NETEASE_TIMEOUT_MS
      );
      const lines = stripNeteaseCredits(parseLrc(json.lrc?.lyric ?? ''));
      if (lines.length === 0) return { lyrics: null, answered: true };
      if (isInstrumentalPlaceholder(lines)) {
        return {
          lyrics: {
            trackId: track.id,
            provider: 'netease',
            synced: false,
            lines: [],
            plain: INSTRUMENTAL_TEXT,
            attribution: { provider: 'NetEase Cloud Music' },
          },
          answered: true,
        };
      }
      return {
        lyrics: {
          trackId: track.id,
          provider: 'netease',
          synced: true,
          lines,
          attribution: { provider: 'NetEase Cloud Music' },
        },
        answered: true,
      };
    } catch {
      return { lyrics: null, answered: false };
    }
  },
};

const lyricsOvhProvider: LyricsProvider = {
  name: 'lyrics.ovh',
  async fetch(track) {
    const artist = track.artists[0]?.name ?? '';
    if (!artist || !track.title) return { lyrics: null, answered: true };
    try {
      const json = await providerFetchJson<{ lyrics?: string }>(
        `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(track.title)}`,
        undefined,
        OVH_TIMEOUT_MS
      );
      const plain = (json.lyrics ?? '').trim();
      if (!plain) return { lyrics: null, answered: true };
      return {
        lyrics: {
          trackId: track.id,
          provider: 'lyrics.ovh',
          synced: false,
          lines: [],
          plain,
          attribution: { provider: 'lyrics.ovh', sourceUrl: 'https://lyrics.ovh' },
        },
        answered: true,
      };
    } catch (error) {
      // "Not found" is an answer; anything else says nothing about the song.
      const answered = error instanceof ProviderError && error.status === 404;
      return { lyrics: null, answered };
    }
  },
};

/**
 * Resolution order. LRCLIB first for a dependable fallback, then the
 * word-capable community sources, then line/plain-only sources.
 */
const PROVIDERS: LyricsProvider[] = [
  lrclibProvider,
  amllProvider,
  spicyProvider,
  neteaseProvider,
  lyricsOvhProvider,
];

/** The actual order, for documentation and tests (never a second list). */
export const LYRICS_PROVIDER_ORDER = PROVIDERS.map((provider) => provider.name);

/**
 * Best available lyrics for a track, or null when nothing definitive is known.
 * Prefers genuine word timing, then synced lines, then plain text.
 */
export async function resolveLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  let best: TrackLyrics | null = null;
  // An empty result is a proven miss, not lyrics: later sources still get asked.
  let miss: TrackLyrics | null = null;
  let answered = false;

  for (const provider of PROVIDERS) {
    // Plain-text providers add nothing once any lyrics are held.
    if (provider === lyricsOvhProvider && best) break;
    const attempt = await provider.fetch(track);
    answered = answered || attempt.answered;
    if (!attempt.lyrics) continue;
    if (lyricsQualityRank(attempt.lyrics) === 0) {
      miss ??= attempt.lyrics;
      continue;
    }
    best = preferLyrics(best, attempt.lyrics);
    // Word timing is the best result any provider can return: stop.
    if (lyricsQualityRank(best) >= 3) return best;
    // A line-synced result keeps the loop going only while a later provider
    // could still return word timing.
    if (lyricsQualityRank(best) >= 2 && !provider.wordCapable) {
      const remainingWordCapable = PROVIDERS.slice(PROVIDERS.indexOf(provider) + 1).some(
        (next) => next.wordCapable
      );
      if (!remainingWordCapable) return best;
    }
  }

  if (best) return best;

  // Nothing answered: a transport problem, not a proven miss. Throwing keeps
  // the store from silencing the track for a week.
  if (!answered) throw new Error('Lyrics providers are unreachable');
  return miss;
}
