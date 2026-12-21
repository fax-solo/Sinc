/**
 * Spicy Lyrics provider - community word/syllable syncs through the official
 * API (https://developers.spicylyrics.org).
 *
 * Access is by application and the user's own key: Sinc ships no key, and the
 * provider stays completely silent until one is configured. Responses carry
 * required attribution (provider, uploader, maker) which is preserved on the
 * TrackLyrics for the lyrics screen to display.
 *
 * Times in the API are seconds; they are converted to milliseconds once here.
 */
import type {
  CanonicalTrack,
  LyricsAttribution,
  LyricLine,
  LyricWord,
  TrackLyrics,
} from '@sinc/shared';
import { ProviderError } from './http';
import { useLyricsSources } from '../lyrics/lyricsSources';

const BASE_URL = 'https://api.spicylyrics.org/v1/lyrics';
export const SPICY_TIMEOUT_MS = 7_000;
export const SPICY_SOURCE_URL = 'https://spicylyrics.org';

interface SpicyPerson {
  username?: string;
  url?: string;
}

interface SpicySyllable {
  Text?: string;
  StartTime?: number;
  EndTime?: number;
  IsPartOfWord?: boolean;
  TransliteratedText?: string;
}

interface SpicyVocal {
  Syllables?: SpicySyllable[];
  Text?: string;
  StartTime?: number;
  EndTime?: number;
  TranslatedText?: string;
  TransliteratedText?: string;
}

interface SpicyContent {
  Type?: string;
  OppositeAligned?: boolean;
  Lead?: SpicyVocal;
  Background?: SpicyVocal[];
}

interface SpicyBody {
  Type?: string;
  Content?: SpicyContent[];
  Lines?: Array<{ Text?: string; StartTime?: number; EndTime?: number }>;
  StartTime?: number;
  EndTime?: number;
  source?: string;
  UploadAttribution?: { Uploader?: SpicyPerson; Maker?: SpicyPerson };
}

interface SpicyResponse {
  Body?: SpicyBody;
  Status?: number;
}

/** Scripts written without spaces between words; never inject one there. */
const NO_SPACE_SCRIPT = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u0e00-\u0e7f]/;

function toMs(seconds: number | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}

/** True when a separator space is appropriate between two timed units. */
function needsSpace(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (/\s$/.test(left) || /^\s/.test(right)) return false;
  const boundary = left.slice(-1) + right.slice(0, 1);
  return !NO_SPACE_SCRIPT.test(boundary);
}

function syllablesToWords(syllables: SpicySyllable[] | undefined): LyricWord[] {
  if (!Array.isArray(syllables)) return [];
  const words: LyricWord[] = [];
  for (let index = 0; index < syllables.length; index += 1) {
    const syllable = syllables[index];
    if (!syllable) continue;
    const text = syllable.Text ?? '';
    if (!text) continue;
    const start = toMs(syllable.StartTime);
    if (start == null) continue;
    const end = toMs(syllable.EndTime);
    const next = syllables[index + 1];
    const nextText = next?.Text ?? '';
    const continuesWord = syllable.IsPartOfWord === true;
    const separator = !continuesWord && next && needsSpace(text, nextText) ? ' ' : '';
    words.push({
      timeMs: start,
      ...(end != null && end > start ? { endMs: end } : {}),
      text: text + separator,
      ...(syllable.TransliteratedText ? { romanization: syllable.TransliteratedText } : {}),
    });
  }
  return words;
}

function wordsText(words: LyricWord[]): string {
  return words
    .map((word) => word.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

function attributionFrom(body: SpicyBody): LyricsAttribution {
  const uploader = body.UploadAttribution?.Uploader;
  const maker = body.UploadAttribution?.Maker;
  return {
    provider: 'Spicy Lyrics',
    sourceUrl: SPICY_SOURCE_URL,
    ...(uploader?.username
      ? { uploader: { name: uploader.username, ...(uploader.url ? { url: uploader.url } : {}) } }
      : {}),
    ...(maker?.username
      ? { maker: { name: maker.username, ...(maker.url ? { url: maker.url } : {}) } }
      : {}),
  };
}

/** Converts the Syllable-sync payload into lines with word timings. */
export function parseSpicyBody(body: SpicyBody, trackId: string): TrackLyrics | null {
  const attribution = attributionFrom(body);
  const content = Array.isArray(body.Content) ? body.Content : [];

  if (body.Type === 'Static') {
    const text = [
      ...(body.Lines ?? []).map((line) => line.Text ?? ''),
      ...content.map((entry) => entry.Lead?.Text ?? ''),
    ]
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    if (!text) return null;
    return {
      trackId,
      provider: 'spicy-lyrics',
      synced: false,
      lines: [],
      plain: text,
      attribution,
    };
  }

  const lines: LyricLine[] = [];
  for (const entry of content) {
    const lead = entry.Lead;
    if (!lead) continue;
    const words = syllablesToWords(lead.Syllables);
    const text = (words.length > 0 ? wordsText(words) : (lead.Text ?? '')).trim();
    if (!text) continue;
    const start = words[0]?.timeMs ?? toMs(lead.StartTime) ?? 0;
    const end = toMs(lead.EndTime);
    const background = (entry.Background ?? []).flatMap((vocal) =>
      syllablesToWords(vocal.Syllables)
    );
    lines.push({
      timeMs: start,
      text,
      ...(end != null && end > start ? { endMs: end } : {}),
      ...(words.length > 0 ? { words } : {}),
      ...(background.length > 0 ? { background } : {}),
      ...(lead.TranslatedText ? { translation: lead.TranslatedText } : {}),
      ...(lead.TransliteratedText ? { romanization: lead.TransliteratedText } : {}),
      ...(entry.OppositeAligned ? { speaker: 'opposite' } : {}),
    });
  }
  if (lines.length === 0) return null;
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return { trackId, provider: 'spicy-lyrics', synced: true, lines, attribution, confidence: 1 };
}

/** One id the API accepts: Spotify, ISRC, or Apple Music (in that order). */
export function spicyTrackId(track: CanonicalTrack): string | null {
  const spotify = track.providerIds['spotify'];
  if (spotify) return spotify;
  if (track.isrc) return track.isrc;
  const apple =
    track.providerIds['itunes'] ??
    track.providerIds['appleMusic'] ??
    track.providerIds['apple_music'];
  return apple ?? null;
}

/** Rate-limit backoff shared by calls in this session. */
let cooldownUntil = 0;

/** Clears the rate-limit backoff (called when credentials change or in tests). */
export function resetSpicyRateLimit(): void {
  cooldownUntil = 0;
}

async function requestLyrics(id: string, key: string): Promise<SpicyResponse | null> {
  if (Date.now() < cooldownUntil) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SPICY_TIMEOUT_MS);
  try {
    const response = await fetch(`${BASE_URL}/${encodeURIComponent(id)}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
      signal: controller.signal,
    });
    if (response.status === 429) {
      cooldownUntil = Date.now() + 60_000;
      return null;
    }
    if (!response.ok) {
      throw new ProviderError(
        `Spicy Lyrics request failed (${response.status})`,
        response.status,
        response.status === 401 || response.status === 403
          ? 'auth_required'
          : response.status >= 500
            ? 'unavailable'
            : 'network'
      );
    }
    return (await response.json()) as SpicyResponse;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches lyrics when (and only when) the user configured a key. Returns null
 * on every failure: the remaining providers must still be tried.
 */
export async function fetchSpicyLyrics(track: CanonicalTrack): Promise<TrackLyrics | null> {
  const key = useLyricsSources.getState().spicyLyricsKey.trim();
  if (!key) return null;
  const id = spicyTrackId(track);
  if (!id) return null;
  try {
    const response = await requestLyrics(id, key);
    const body = response?.Body;
    if (!body) return null;
    return parseSpicyBody(body, track.id);
  } catch {
    return null;
  }
}
