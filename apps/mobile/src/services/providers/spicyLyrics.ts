/**
 * Spicy Lyrics provider - parsing, attribution and track identification for
 * the official API (https://developers.spicylyrics.org).
 *
 * Credentials: the API is for approved applications only. A server app uses a
 * secret key (`sl_sk_...`) from a server you control; Website and Library apps
 * use a client key (`sl_pk_...`) through the browser client SDK. A native
 * Android app has no supported credential or authentication method, so Sinc
 * does not accept, store or send one. `fetchSpicyLyrics` is therefore disabled
 * on this client; the parsing and identification helpers below are kept (and
 * tested) for a future server-side integration that holds the secret in server
 * environment configuration.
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
import { safeExternalUrl } from '../../utils/externalUrl';

export const SPICY_API_BASE = 'https://api.spicylyrics.org';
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

export interface SpicyBody {
  Type?: string;
  Content?: SpicyContent[];
  Lines?: Array<{ Text?: string; StartTime?: number; EndTime?: number }>;
  StartTime?: number;
  EndTime?: number;
  /** Catalogue that answered: `spicy_lyrics`, `apple_music` or `unknown`. */
  source?: string;
  /** Intermediary source identifier when the API supplies one. */
  source_via?: string;
  UploadAttribution?: { Uploader?: SpicyPerson; Maker?: SpicyPerson };
}

export interface SpicySearchResult {
  id?: string;
  ids?: { spotify?: string; isrc?: string; apple_music?: string };
  title?: string;
  artists?: string[];
  album?: string;
  duration?: number;
  tier?: 'exact' | 'likely' | 'version' | 'other_artist' | 'related' | string;
  variants?: Array<{ id?: string; album?: string; duration?: number }>;
}

export interface SpicySearchQuery {
  title: string;
  artist?: string;
  album?: string;
  /** Duration in seconds, as the endpoint expects. */
  duration?: number;
  limit: number;
}

export type SpicyIdKind = 'spotify' | 'isrc' | 'apple_music';

/** The documented formats: 22 base62, 12-char ISRC, 1-20 digit Apple id. */
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const ISRC_ID = /^[A-Za-z]{2}[A-Za-z0-9]{3}[0-9]{7}$/;
const APPLE_MUSIC_ID = /^[0-9]{1,20}$/;

/** Which kind of `/v1/lyrics/{id}` identifier this is, or null if malformed. */
export function spicyIdKind(value: string | null | undefined): SpicyIdKind | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  if (!id) return null;
  if (SPOTIFY_ID.test(id)) return 'spotify';
  if (ISRC_ID.test(id)) return 'isrc';
  if (APPLE_MUSIC_ID.test(id)) return 'apple_music';
  return null;
}

/** Scripts written without spaces between words; never inject one there. */
const NO_SPACE_SCRIPT =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u0e00-\u0e7f\u1000-\u109f]/;
const CLOSING_PUNCTUATION = /^[.,!?;:)\]}、。！？…」』】〉》]/;
const OPENING_PUNCTUATION = /[({[「『【〈《]$/;

function inNoSpaceScript(char: string | undefined): boolean {
  return !!char && NO_SPACE_SCRIPT.test(char);
}

/** True when a separator space is appropriate between two timed units. */
export function needsWordSpace(left: string, right: string): boolean {
  if (!left || !right) return false;
  if (/\s$/.test(left) || /^\s/.test(right)) return false;
  const leftChar = left.slice(-1);
  const rightChar = right.slice(0, 1);
  if (inNoSpaceScript(leftChar) && inNoSpaceScript(rightChar)) return false;
  if (CLOSING_PUNCTUATION.test(rightChar)) return false;
  if (OPENING_PUNCTUATION.test(leftChar)) return false;
  return true;
}

/** A finite, non-negative, sane millisecond timestamp, or null. */
function toMs(seconds: number | undefined): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return null;
  const ms = Math.round(seconds * 1000);
  return Number.isSafeInteger(ms) && ms <= 24 * 60 * 60 * 1000 ? ms : null;
}

function earliest(values: Array<number | null | undefined>): number | null {
  let best: number | null = null;
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
    if (best == null || value < best) best = value;
  }
  return best;
}

interface ParsedVocal {
  words: LyricWord[];
  /** Text the source gave without a usable timestamp. */
  untimedText: string;
}

/**
 * Converts syllables to timed units. A syllable without a valid start is never
 * given an invented timestamp: its text is folded into the next (or previous)
 * timed unit so no lyric text is lost.
 */
function parseVocal(vocal: SpicyVocal | undefined): ParsedVocal {
  if (!vocal) return { words: [], untimedText: '' };
  const syllables = Array.isArray(vocal.Syllables) ? vocal.Syllables : [];
  const words: LyricWord[] = [];
  let pending = '';

  for (let index = 0; index < syllables.length; index += 1) {
    const syllable = syllables[index];
    if (!syllable) continue;
    const text = typeof syllable.Text === 'string' ? syllable.Text : '';
    if (!text) continue;
    const start = toMs(syllable.StartTime);
    if (start == null) {
      // Text after a timed unit belongs to it (punctuation, an untimed tail);
      // text before the first one is buffered and joined to the next unit.
      const last = words[words.length - 1];
      if (last) {
        if (CLOSING_PUNCTUATION.test(text)) last.text = last.text.replace(/\s+$/, '');
        last.text += text;
      } else {
        pending += text;
      }
      continue;
    }
    let nextText = '';
    for (let next = index + 1; next < syllables.length; next += 1) {
      const candidate = syllables[next];
      if (!candidate) continue;
      const candidateText = typeof candidate.Text === 'string' ? candidate.Text : '';
      if (!candidateText || toMs(candidate.StartTime) == null) continue;
      nextText = candidateText;
      break;
    }
    const combined = pending + text;
    pending = '';
    const end = toMs(syllable.EndTime);
    const separator =
      syllable.IsPartOfWord !== true && nextText && needsWordSpace(combined, nextText) ? ' ' : '';
    words.push({
      timeMs: start,
      ...(end != null && end > start ? { endMs: end } : {}),
      text: combined + separator,
      ...(syllable.TransliteratedText ? { romanization: syllable.TransliteratedText } : {}),
    });
  }

  if (pending) {
    const last = words[words.length - 1];
    if (last) last.text += pending;
    else return { words, untimedText: pending };
  }
  // Overlapping vocals may arrive out of order; sorting keeps the highlight
  // monotonic (wordStateAt always picks the last started unit).
  words.sort((a, b) => a.timeMs - b.timeMs);
  return { words, untimedText: '' };
}

function wordsText(words: LyricWord[]): string {
  return words
    .map((word) => word.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Display label for the API's `source` field. Never assumes Spicy. */
export function spicySourceLabel(source?: string): string {
  switch (source) {
    case 'spicy_lyrics':
      return 'Spicy Lyrics';
    case 'apple_music':
      return 'Apple Music';
    case 'spotify':
      return 'Spotify';
    default:
      return 'Unknown source';
  }
}

function personAttribution(
  person: SpicyPerson | undefined
): { name: string; url?: string } | undefined {
  const name = typeof person?.username === 'string' ? person.username.trim() : '';
  if (!name) return undefined;
  const url = safeExternalUrl(person?.url);
  return { name, ...(url ? { url } : {}) };
}

/**
 * Attribution required by the API terms: always name the provider, and only
 * credit an uploader/maker for a community (`spicy_lyrics`) response.
 */
export function spicyAttribution(body: SpicyBody): LyricsAttribution {
  const source = typeof body.source === 'string' && body.source ? body.source : undefined;
  const sourceVia =
    typeof body.source_via === 'string' && body.source_via ? body.source_via : undefined;
  const community = source === 'spicy_lyrics';
  const uploader = community ? personAttribution(body.UploadAttribution?.Uploader) : undefined;
  const maker = community ? personAttribution(body.UploadAttribution?.Maker) : undefined;
  return {
    provider: spicySourceLabel(source),
    ...(community ? { sourceUrl: SPICY_SOURCE_URL } : {}),
    ...(source ? { source } : {}),
    ...(sourceVia ? { sourceVia } : {}),
    ...(uploader ? { uploader } : {}),
    ...(maker ? { maker } : {}),
  };
}

/**
 * Converts the API payload into lines with genuine timings only.
 *
 * - `Syllable` keeps real syllable timings; a line without any valid timing is
 *   not emitted at time zero.
 * - `Line` keeps line timing and never gains word timing.
 * - `Static`, or a payload where no line has a timing, becomes plain text.
 */
export function parseSpicyBody(body: SpicyBody, trackId: string): TrackLyrics | null {
  const attribution = spicyAttribution(body);
  const content = Array.isArray(body.Content) ? body.Content : [];

  if (body.Type === 'Static') {
    const lineTexts = (body.Lines ?? []).map((line) => line.Text ?? '');
    // Prefer Lines when present: some payloads carry both shapes and would
    // otherwise show every line twice.
    const text = (
      lineTexts.some((line) => line.trim())
        ? lineTexts
        : content.map((entry) => entry.Lead?.Text ?? '')
    )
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
  const untimed: string[] = [];
  for (const entry of content) {
    if (!entry) continue;
    const lead = entry.Lead;
    const lineEnd = toMs(lead?.EndTime);
    const wantsWords = body.Type !== 'Line';
    // Always parse for text (a Line payload may only carry syllables); only
    // attach the timings when the payload claims syllable precision.
    const leadParsed = parseVocal(lead);
    const backgrounds = (entry.Background ?? []).map((vocal) => parseVocal(vocal));
    const backgroundWords = backgrounds
      .flatMap((parsed) => parsed.words)
      .map((word) => ({ ...word, background: true }))
      .sort((a, b) => a.timeMs - b.timeMs);
    const backgroundUntimed = backgrounds
      .map((parsed) => parsed.untimedText)
      .filter(Boolean)
      .join(' ');

    let text =
      leadParsed.words.length > 0
        ? wordsText(leadParsed.words)
        : typeof lead?.Text === 'string'
          ? lead.Text.trim()
          : '';
    if (!text) text = leadParsed.untimedText.trim();
    if (backgroundUntimed) text = `${text} ${backgroundUntimed}`.trim();
    if (!text) continue;

    const start = earliest([
      toMs(lead?.StartTime),
      leadParsed.words[0]?.timeMs,
      backgroundWords[0]?.timeMs,
    ]);
    if (start == null) {
      untimed.push(text);
      continue;
    }
    const end = lineEnd != null && lineEnd > start ? lineEnd : undefined;
    lines.push({
      timeMs: start,
      text,
      ...(end != null ? { endMs: end } : {}),
      ...(wantsWords && leadParsed.words.length > 0 ? { words: leadParsed.words } : {}),
      ...(backgroundWords.length > 0 ? { background: backgroundWords } : {}),
      ...(typeof lead?.TranslatedText === 'string' && lead.TranslatedText.trim()
        ? { translation: lead.TranslatedText }
        : {}),
      ...(typeof lead?.TransliteratedText === 'string' && lead.TransliteratedText.trim()
        ? { romanization: lead.TransliteratedText }
        : {}),
      ...(entry.OppositeAligned ? { speaker: 'opposite' } : {}),
    });
  }

  if (lines.length === 0) {
    if (untimed.length === 0) return null;
    return {
      trackId,
      provider: 'spicy-lyrics',
      synced: false,
      lines: [],
      plain: untimed.join('\n'),
      attribution,
    };
  }

  lines.sort((a, b) => a.timeMs - b.timeMs);
  return {
    trackId,
    provider: 'spicy-lyrics',
    synced: true,
    lines,
    ...(untimed.length > 0 ? { plain: untimed.join('\n') } : {}),
    attribution,
  };
}

function providerId(track: CanonicalTrack, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = track.providerIds[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * The id to send to `/v1/lyrics/{id}`: a valid Spotify id first (release
 * specific, per the docs), then a valid ISRC, then a valid Apple Music id.
 * Malformed ids never reach the endpoint.
 */
export function spicyTrackId(track: CanonicalTrack): string | null {
  const spotify = providerId(track, ['spotify']);
  if (spotify && spicyIdKind(spotify) === 'spotify') return spotify;
  if (track.isrc && spicyIdKind(track.isrc) === 'isrc') return track.isrc.trim().toUpperCase();
  const apple = providerId(track, ['itunes', 'appleMusic', 'apple_music']);
  if (apple && spicyIdKind(apple) === 'apple_music') return apple;
  return null;
}

/** Fields for a `/v1/tracks/search` request, or null without a title. */
export function spicySearchQuery(track: CanonicalTrack, limit = 5): SpicySearchQuery | null {
  const title = track.title?.trim();
  if (!title) return null;
  const artist = track.artists
    .map((entry) => entry.name.trim())
    .filter(Boolean)
    .join(', ');
  const album = track.album?.title?.trim();
  const duration =
    Number.isFinite(track.durationMs) && track.durationMs > 0
      ? Math.round(track.durationMs / 100) / 10
      : undefined;
  return {
    title,
    ...(artist ? { artist } : {}),
    ...(album ? { album } : {}),
    ...(duration != null ? { duration } : {}),
    limit: Math.min(20, Math.max(1, Math.round(limit))),
  };
}

/** URL for the documented track search endpoint. */
export function spicySearchUrl(query: SpicySearchQuery): string {
  const params = [`title=${encodeURIComponent(query.title)}`];
  if (query.artist) params.push(`artist=${encodeURIComponent(query.artist)}`);
  if (query.album) params.push(`album=${encodeURIComponent(query.album)}`);
  if (query.duration != null) params.push(`duration=${encodeURIComponent(String(query.duration))}`);
  params.push(`limit=${query.limit}`);
  return `${SPICY_API_BASE}/v1/tracks/search?${params.join('&')}`;
}

/** Duration tolerance for accepting a search match, in milliseconds. */
export const SPICY_DURATION_TOLERANCE_MS = 4_000;

/**
 * Picks a search result only when it is safe to do so automatically: the first
 * result must be `exact`, its Spotify id must be valid, its duration must agree
 * with the track, and a second `exact` result must not describe a different cut.
 * Anything else returns null rather than risking wrong timings.
 */
export function pickSpicySearchResult(
  track: CanonicalTrack,
  results: ReadonlyArray<SpicySearchResult> | null | undefined
): string | null {
  if (!Array.isArray(results) || results.length === 0) return null;
  const first = results[0];
  if (!first || first.tier !== 'exact') return null;
  const id = first.ids?.spotify || first.id;
  if (!id || spicyIdKind(id) !== 'spotify') return null;
  if (track.durationMs > 0) {
    if (
      typeof first.duration !== 'number' ||
      !Number.isFinite(first.duration) ||
      first.duration <= 0
    ) {
      return null;
    }
    if (Math.abs(first.duration * 1000 - track.durationMs) > SPICY_DURATION_TOLERANCE_MS) {
      return null;
    }
  }
  const second = results[1];
  if (second && second.tier === 'exact') {
    const secondId = second.ids?.spotify || second.id;
    if (
      secondId &&
      secondId !== id &&
      typeof second.duration === 'number' &&
      typeof first.duration === 'number' &&
      Math.abs(second.duration - first.duration) > SPICY_DURATION_TOLERANCE_MS / 1000
    ) {
      return null;
    }
  }
  return id;
}

/** Resolved search ids are reused for six hours. */
export const SPICY_TRACK_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const resolvedTracks = new Map<string, { id: string | null; at: number }>();

/** Clears cached search resolutions (tests, or after a provider change). */
export function resetSpicyTrackCache(): void {
  resolvedTracks.clear();
}

function trackCacheKey(track: CanonicalTrack): string {
  return [
    track.id,
    track.title,
    track.artists.map((artist) => artist.name).join(','),
    track.album?.title ?? '',
    track.durationMs,
  ].join('|');
}

/**
 * Resolves the id to ask for lyrics with. A valid Spotify id is used
 * directly; otherwise it searches (title/artist/album/duration) and accepts
 * only an `exact`, duration-verified result. An ISRC or Apple Music id is a
 * documented fallback when search has nothing trustworthy.
 *
 * The injected transport owns HTTP and rate limiting, so this stays usable
 * from a server integration without the mobile client ever holding a
 * credential.
 */
export async function resolveSpicyTrackId(
  track: CanonicalTrack,
  search: (query: SpicySearchQuery) => Promise<SpicySearchResult[]>
): Promise<string | null> {
  const fallback = spicyTrackId(track);
  if (fallback && spicyIdKind(fallback) === 'spotify') return fallback;
  const query = spicySearchQuery(track);
  if (!query) return fallback;
  const key = trackCacheKey(track);
  const cached = resolvedTracks.get(key);
  if (cached && Date.now() - cached.at < SPICY_TRACK_CACHE_TTL_MS) return cached.id;
  let results: SpicySearchResult[];
  try {
    results = await search(query);
  } catch {
    // A transport failure is not a definitive miss: don't cache it, and keep
    // a documented direct id usable.
    return fallback;
  }
  const id = pickSpicySearchResult(track, results) ?? fallback;
  resolvedTracks.set(key, { id, at: Date.now() });
  return id;
}

/**
 * Spicy Lyrics is unavailable in the Android client: the API has no supported
 * credential or auth method for a native app (server secret keys belong on a
 * server, client keys only work through the browser SDK). This never reads a
 * stored key and never makes a request.
 */
export async function fetchSpicyLyrics(_track: CanonicalTrack): Promise<TrackLyrics | null> {
  return null;
}
