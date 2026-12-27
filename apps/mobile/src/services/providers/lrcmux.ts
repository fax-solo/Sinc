/**
 * lrcmux (https://lrcmux.dev), a free lyrics service that needs no key. It
 * returns the timing the big catalogs use, often for every single word. It asks
 * apps to name themselves and allows 60 requests a minute.
 */
import type { CanonicalTrack, LyricLine, TrackLyrics } from '@sinc/shared';
import { INSTRUMENTAL_TEXT } from '../lyrics/instrumentalPlaceholder';
import { scoreLyricsCandidate } from '../lyrics/matchLyricsCandidate';
import { ProviderError } from './http';
import { askPatiently, LYRICS_USER_AGENT } from './lyricsRequest';

const BASE_URL = 'https://api.lrcmux.dev';
const TIMEOUT_MS = 7_000;
const MIN_SCORE = 40;
/** Timing of a recording with another length does not fit. */
const MAX_LENGTH_GAP_MS = 3_000;

interface MuxTimed {
  text?: string;
  start?: number;
  end?: number;
}

interface MuxResponse {
  track?: { title?: string; artist?: string; album?: string; duration?: number };
  meta?: { level?: string; instrumental?: boolean; source?: { id?: string; name?: string } };
  lines?: Array<MuxTimed & { words?: MuxTimed[] | null }> | null;
}

function timed(item: MuxTimed): { timeMs: number; text: string; endMs?: number } | null {
  if (!item.text?.trim() || typeof item.start !== 'number') return null;
  return {
    timeMs: item.start,
    text: item.text,
    ...(typeof item.end === 'number' && item.end >= item.start ? { endMs: item.end } : {}),
  };
}

/** Null means it has no lyrics for this song. Throws when it could not answer. */
export async function fetchLrcmuxLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  const artist = track.artists[0]?.name;
  if (!artist || !track.title) return null;
  const query =
    `artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(track.title)}` +
    (track.album?.title ? `&album=${encodeURIComponent(track.album.title)}` : '') +
    (track.isrc ? `&isrc=${encodeURIComponent(track.isrc)}` : '');
  let found: MuxResponse;
  try {
    found = await askPatiently<MuxResponse>(
      `${BASE_URL}/get?${query}`,
      { headers: { Accept: 'application/json', 'User-Agent': LYRICS_USER_AGENT } },
      TIMEOUT_MS
    );
  } catch (error) {
    if (error instanceof ProviderError && error.status === 404) return null;
    throw error;
  }

  const lengthMs = (found.track?.duration ?? 0) * 1000;
  const score = scoreLyricsCandidate(track, {
    title: found.track?.title ?? '',
    artists: [found.track?.artist ?? ''],
    durationMs: lengthMs || undefined,
    albumTitle: found.track?.album,
  });
  if (score < MIN_SCORE) return null;

  const source = found.meta?.source;
  const base = {
    trackId: track.id,
    provider: 'lrcmux',
    attribution: {
      provider: 'lrcmux',
      sourceUrl: 'https://lrcmux.dev',
      ...(source?.name ? { sourceVia: source.name } : {}),
    },
  };
  const written = (found.lines ?? []).filter((line) => line.text?.trim());
  if (written.length === 0) {
    if (!found.meta?.instrumental) return null;
    return { ...base, synced: false, lines: [], plain: INSTRUMENTAL_TEXT };
  }
  const fits =
    track.durationMs <= 0 ||
    lengthMs <= 0 ||
    Math.abs(lengthMs - track.durationMs) <= MAX_LENGTH_GAP_MS;
  const lines = written.flatMap((line): LyricLine[] => {
    const shown = timed(line);
    if (!shown) return [];
    const words = (line.words ?? []).flatMap((word) => timed(word) ?? []);
    return [{ ...shown, ...(words.length > 0 ? { words } : {}) }];
  });
  if (!fits || lines.length === 0) {
    return {
      ...base,
      synced: false,
      lines: [],
      plain: written.map((line) => line.text?.trim()).join('\n'),
    };
  }
  return { ...base, synced: true, lines, confidence: source?.id === 'deezer' ? 0.95 : 0.6 };
}
