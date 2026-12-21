/**
 * Keyless-first lyrics resolution chain.
 *
 * Providers are independent modules with their own timeouts and failure
 * semantics. Word-level sources (AMLL TTML DB, Spicy Lyrics when the user has
 * configured a key) are preferred over line-synced ones, and LRCLIB remains the
 * dependable line-synced / plain fallback. A provider that has nothing never
 * prevents the remaining providers from being checked.
 *
 * A total transport failure throws, so the store does not stamp a week-long
 * negative cache entry after a network blip.
 */
import { type CanonicalTrack, type LyricLine, type TrackLyrics } from '@sinc/shared';
import { lrclib, parseLrc } from '../providers/lrclib';
import { fetchAmllLyrics } from '../providers/amll';
import { fetchSpicyLyrics } from '../providers/spicyLyrics';
import { providerFetchJson } from '../providers/http';
import { useLyricsSources } from './lyricsSources';
import { pickBestLyricsCandidate } from './matchLyricsCandidate';
import { synchronizationLevel } from './lyricSync';

const NETEASE_TIMEOUT_MS = 5_000;
const OVH_TIMEOUT_MS = 5_000;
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
  fetch(track: CanonicalTrack): Promise<ProviderAttempt>;
}

/** 0 = miss, 1 = plain, 2 = line-synced, 3 = word-synced. */
function lyricsRank(lyrics: TrackLyrics | null): number {
  if (!lyrics || lyrics.provider === 'none') return 0;
  const level = synchronizationLevel(lyrics);
  if (level === 'word') return 3;
  if (level === 'line') return 2;
  return lyrics.lines.length > 0 || lyrics.plain ? 1 : 0;
}

function prefer(current: TrackLyrics | null, candidate: TrackLyrics | null): TrackLyrics | null {
  if (!candidate) return current;
  if (!current) return candidate;
  return lyricsRank(candidate) > lyricsRank(current) ? candidate : current;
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
  async fetch(track) {
    if (!useLyricsSources.getState().amllEnabled) return { lyrics: null, answered: false };
    const lyrics = await fetchAmllLyrics(track);
    return { lyrics, answered: lyrics != null };
  },
};

const spicyProvider: LyricsProvider = {
  name: 'spicy-lyrics',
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
    } catch {
      return { lyrics: null, answered: false };
    }
  },
};

/** Resolution order. Word-capable providers are tried before line-only ones. */
const PROVIDERS: LyricsProvider[] = [
  lrclibProvider,
  amllProvider,
  spicyProvider,
  neteaseProvider,
  lyricsOvhProvider,
];

/**
 * Best available lyrics for a track, or null when nothing definitive is known.
 * Prefers genuine word timing, then synced lines, then plain text.
 */
export async function resolveLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  let best: TrackLyrics | null = null;
  let answered = false;

  for (const provider of PROVIDERS) {
    // Plain-text providers add nothing once any lyrics are held.
    if (provider === lyricsOvhProvider && best) break;
    const attempt = await provider.fetch(track);
    answered = answered || attempt.answered;
    if (!attempt.lyrics) continue;
    best = prefer(best, attempt.lyrics);
    // Genuine word timing wins outright; line/plain results keep the loop
    // going only when a later provider might do better.
    if (lyricsRank(best) >= 3) return best;
    if (lyricsRank(best) >= 2 && provider === lrclibProvider) {
      // A line-synced LRCLIB hit still allows the word-capable providers to
      // try; the fallback is already held in `best`.
      continue;
    }
    if (lyricsRank(best) >= 2 && provider !== amllProvider && provider !== spicyProvider) {
      return best;
    }
  }

  if (best) return best;

  // Nothing answered: a transport problem, not a proven miss. Throwing keeps
  // the store from silencing the track for a week.
  if (!answered) throw new Error('Lyrics providers are unreachable');
  return null;
}
