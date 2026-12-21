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
import { normalizeText, type CanonicalTrack, type LyricLine, type TrackLyrics } from '@sinc/shared';
import { lrclib, parseLrc } from '../providers/lrclib';
import { providerFetchJson } from '../providers/http';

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
  const wantedTitle = normalizeText(track.title);
  const wantedArtist = normalizeText(track.artists[0]?.name ?? '');
  let best: { score: number; id: number } | null = null;
  for (const song of json.result?.songs ?? []) {
    if (typeof song.id !== 'number') continue;
    const title = normalizeText(song.name ?? '');
    const artists = (song.artists ?? []).map((artist) => normalizeText(artist.name ?? ''));
    let score = 0;
    if (title === wantedTitle) score += 3;
    else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 1;
    if (artists.some((name) => name === wantedArtist)) score += 3;
    else if (artists.some((name) => name.includes(wantedArtist) || wantedArtist.includes(name))) {
      score += 1;
    }
    if (typeof song.duration === 'number' && track.durationMs > 0) {
      const diffSec = Math.abs(song.duration - track.durationMs) / 1000;
      if (diffSec <= 5) score += 1;
      else if (diffSec > 20) score -= 2;
    }
    if (score >= 4 && (!best || score > best.score)) best = { score, id: song.id };
  }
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
