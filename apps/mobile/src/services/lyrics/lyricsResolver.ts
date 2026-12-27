/**
 * Finds the best lyrics among several free sources.
 *
 * 1. LRCLIB, AMLL and lrcmux are asked at the same time.
 * 2. Word timing wins over line timing, and line timing over plain text.
 * 3. When three of them have timing and one is off, that one is left out.
 * 4. NetEase is asked only when none of them has timing, and lyrics.ovh only
 *    when there are no lyrics at all.
 *
 * A total transport failure throws, so the store does not stamp a week-long
 * negative cache entry after a network blip.
 */
import { type CanonicalTrack, type LyricLine, type TrackLyrics } from '@sinc/shared';
import { lrclib, parseLrc } from '../providers/lrclib';
import { fetchAmllLyrics } from '../providers/amll';
import { fetchSpicyLyrics } from '../providers/spicyLyrics';
import { fetchLrcmuxLyrics } from '../providers/lrcmux';
import { ProviderError, providerFetchJson } from '../providers/http';
import { useLyricsSources } from './lyricsSources';
import { pickBestLyricsCandidate } from './matchLyricsCandidate';
import { lyricsQualityRank } from './lyricSync';
import { mostAgreed, NOTICEABLE_MS, shiftLines, timingShift } from './lyricsTiming';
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
  async fetch(track) {
    const lyrics = await fetchSpicyLyrics(track);
    return { lyrics, answered: lyrics != null };
  },
};

const lrcmuxProvider: LyricsProvider = {
  name: 'lrcmux',
  async fetch(track) {
    try {
      return { lyrics: await fetchLrcmuxLyrics(track), answered: true };
    } catch {
      return { lyrics: null, answered: false };
    }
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

/** Asked together. For equally good lyrics the earlier one wins. */
const TOGETHER: LyricsProvider[] = [amllProvider, lrcmuxProvider, lrclibProvider, spicyProvider];

/** The actual order, for documentation and tests (never a second list). */
export const LYRICS_PROVIDER_ORDER = [...TOGETHER, neteaseProvider, lyricsOvhProvider].map(
  (provider) => provider.name
);

/** With timed lyrics in hand, a slow source may hold them up only this long. */
const PATIENCE_MS = 3_000;
/** Below this, another source with the same lines corrects the timing. */
const TRUSTED = 0.9;

/** Everything the sources answer before the patience runs out. */
function askTogether(track: CanonicalTrack): Promise<ProviderAttempt[]> {
  return new Promise((resolve) => {
    const attempts: Array<ProviderAttempt | undefined> = TOGETHER.map(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (timer) clearTimeout(timer);
      resolve(attempts.map((attempt) => attempt ?? { lyrics: null, answered: false }));
    };
    TOGETHER.forEach((provider, index) => {
      void provider
        .fetch(track)
        .catch((): ProviderAttempt => ({ lyrics: null, answered: false }))
        .then((attempt) => {
          attempts[index] = attempt;
          if (attempts.every(Boolean)) finish();
          else if (!timer && attempt.lyrics?.synced) timer = setTimeout(finish, PATIENCE_MS);
        });
    });
  });
}

/** The best of what was found, without one whose timing the others contradict. */
export function chooseLyrics(found: TrackLyrics[]): TrackLyrics | null {
  const timed = found.filter((lyrics) => lyrics.synced);
  let kept = found;
  if (timed.length > 2) {
    const agreed = timed[mostAgreed(timed.map((lyrics) => lyrics.lines))];
    kept = timed.filter(
      (lyrics) =>
        lyrics === agreed ||
        Math.abs(timingShift(agreed?.lines ?? [], lyrics.lines) ?? 0) <= NOTICEABLE_MS
    );
  }
  const best = kept.reduce<TrackLyrics | null>(preferLyrics, null);
  if (best?.synced && best.confidence !== undefined && best.confidence < TRUSTED) {
    const other = kept.find((lyrics) => lyrics !== best && lyrics.synced);
    const shift = other ? timingShift(best.lines, other.lines) : null;
    if (shift && Math.abs(shift) > NOTICEABLE_MS) {
      return { ...best, lines: shiftLines(best.lines, shift) };
    }
  }
  return best;
}

/**
 * Best available lyrics for a track, or null when nothing definitive is known.
 * Prefers genuine word timing, then synced lines, then plain text.
 */
export async function resolveLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  const attempts = await askTogether(track);
  const found = attempts.flatMap((attempt) => attempt.lyrics ?? []);
  let best = chooseLyrics(found.filter((lyrics) => lyricsQualityRank(lyrics) > 0));
  let answered = attempts.some((attempt) => attempt.answered);

  if (lyricsQualityRank(best) < 2) {
    const attempt = await neteaseProvider.fetch(track);
    answered ||= attempt.answered;
    best = preferLyrics(best, attempt.lyrics);
  }
  if (!best) {
    const attempt = await lyricsOvhProvider.fetch(track);
    answered ||= attempt.answered;
    best = attempt.lyrics;
  }
  if (best) return best;

  // Nothing answered: a transport problem, not a proven miss. Throwing keeps
  // the store from silencing the track for a week.
  if (!answered) throw new Error('Lyrics providers are unreachable');
  // An empty result is a proven miss only when the big sources all answered.
  const proven = attempts[TOGETHER.indexOf(lrcmuxProvider)]?.answered;
  return (proven && found[0]) || null;
}
