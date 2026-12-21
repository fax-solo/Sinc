/**
 * Keyless lyrics resolution chain.
 *
 * 1. LRCLIB – the clean, purpose-built free provider (synced LRC + plain).
 * 2. NetEase Cloud Music – unofficial public endpoints, synced LRC fallback.
 * 3. lyrics.ovh – plain-text last resort.
 *
 * Results are attributed to their provider and cached by the lyrics store.
 * A total transport failure throws, so the store does not stamp a week-long
 * negative cache entry after a network blip.
 */
import { type CanonicalTrack, type LyricLine, type TrackLyrics } from '@sinc/shared';
import { lrclib, parseLrc } from '../providers/lrclib';
import { providerFetchJson } from '../providers/http';
import { pickBestLyricsCandidate } from './matchLyricsCandidate';

const PROVIDER_TIMEOUT_MS = 5000;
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

/** Finds the best NetEase track id for a canonical track, or null. */
async function findNeteaseId(track: CanonicalTrack): Promise<number | null> {
  const query = `${track.artists[0]?.name ?? ''} ${track.title}`.trim();
  if (!query) return null;
  const json = await providerFetchJson<NeteaseSearchResponse>(
    `https://music.163.com/api/search/get?s=${encodeURIComponent(query)}&type=1&limit=10`,
    { headers: NETEASE_HEADERS },
    PROVIDER_TIMEOUT_MS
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

async function tryNetease(track: CanonicalTrack): Promise<ProviderAttempt> {
  try {
    const id = await findNeteaseId(track);
    if (id == null) return { lyrics: null, answered: true };
    const json = await providerFetchJson<NeteaseLyricResponse>(
      `https://music.163.com/api/song/lyric?id=${id}&lv=-1&kv=-1&tv=-1`,
      { headers: NETEASE_HEADERS },
      PROVIDER_TIMEOUT_MS
    );
    const lines = stripNeteaseCredits(parseLrc(json.lrc?.lyric ?? ''));
    if (lines.length === 0) return { lyrics: null, answered: true };
    return {
      lyrics: { trackId: track.id, provider: 'netease', synced: true, lines },
      answered: true,
    };
  } catch {
    return { lyrics: null, answered: false };
  }
}

async function tryLyricsOvh(track: CanonicalTrack): Promise<ProviderAttempt> {
  const artist = track.artists[0]?.name ?? '';
  if (!artist || !track.title) return { lyrics: null, answered: true };
  try {
    const json = await providerFetchJson<{ lyrics?: string }>(
      `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(track.title)}`,
      undefined,
      PROVIDER_TIMEOUT_MS
    );
    const plain = (json.lyrics ?? '').trim();
    if (!plain) return { lyrics: null, answered: true };
    return {
      lyrics: { trackId: track.id, provider: 'lyrics.ovh', synced: false, lines: [], plain },
      answered: true,
    };
  } catch {
    return { lyrics: null, answered: false };
  }
}

/**
 * Best available lyrics for a track, or null when the providers definitively
 * have nothing. Prefers synced over plain text.
 */
export async function resolveLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  let primary: TrackLyrics | null = null;
  let answered = false;
  try {
    primary = await lrclib.getLyrics(track.id, track);
    answered = true;
  } catch {
    primary = null;
  }
  if (primary?.synced && primary.lines.length > 0) return primary;

  const netease = await tryNetease(track);
  answered = answered || netease.answered;
  if (netease.lyrics) return netease.lyrics;

  if (primary) return primary;

  const ovh = await tryLyricsOvh(track);
  answered = answered || ovh.answered;
  if (ovh.lyrics) return ovh.lyrics;

  // Nothing answered: a transport problem, not a proven miss. Throwing keeps
  // the store from silencing the track for a week.
  if (!answered) throw new Error('Lyrics providers are unreachable');
  return null;
}
