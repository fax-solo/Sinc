/**
 * Fast stream lookup: two small requests to YouTube Music instead of starting
 * the bundled yt-dlp tool, which takes several seconds. It only ever answers
 * with a recording it is sure about; anything else is a miss, and the caller
 * falls back to the tool.
 */
import type { CanonicalTrack } from '@sinc/shared';
import type { PlaybackSource } from '../../api/music';
import { matchVariantIdentity, normalizeVariantText } from '../library/trackVariant';
import { searchTitle } from './download-source';
import { ProviderError, providerFetchJson, providerFetchText } from './http';

const TIMEOUT_MS = 8_000;
const MIN_FULL_LENGTH_SECONDS = 45;
/** Catalogs and YouTube Music round and trim lengths slightly differently. */
const MAX_DURATION_DIFFERENCE_SECONDS = 4;
/** Without a comparable title or artist, the length has to agree exactly. */
const STRICT_DURATION_DIFFERENCE_SECONDS = 1;
/** Playable matches tried before giving up. */
const MAX_ATTEMPTS = 2;
const CHECK_TIMEOUT_MS = 2_500;

/** Search results limited to official songs: no videos, covers or uploads. */
const SONGS_ONLY = 'EgWKAQIIAWoKEAkQBRAKEAMQBA==';
const SEARCH_CLIENT = { clientName: 'WEB_REMIX', clientVersion: '1.20260707.12.00', hl: 'en' };
const PLAYER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const PLAYER_CLIENT = {
  clientName: 'VISIONOS',
  clientVersion: '1.02',
  deviceMake: 'Apple',
  deviceModel: 'RealityDevice17,1',
  userAgent: PLAYER_USER_AGENT,
  osName: 'visionOS',
  osVersion: '26.5.23O471',
  hl: 'en',
};
/** Audio formats by preference: AAC plays everywhere, then Opus. */
const AUDIO_FORMATS = [140, 251, 250, 249, 139];

/** The lookup worked but found nothing it can vouch for. */
export class NoDirectMatchError extends Error {
  constructor(message = 'No certain match on YouTube Music') {
    super(message);
    this.name = 'NoDirectMatchError';
  }
}

/** YouTube declined to answer; says nothing about the song itself. */
export class DirectRefusedError extends Error {
  constructor() {
    super('YouTube refused the quick lookup');
    this.name = 'DirectRefusedError';
  }
}

export interface SongCandidate {
  videoId: string;
  title: string;
  /** Every credited artist as displayed, e.g. "Drake, WizKid & Kyla". */
  artists: string;
  album: string;
  durationSeconds: number;
  explicit: boolean;
}

interface TextRun {
  text?: string;
}

interface SongRow {
  playlistItemData?: { videoId?: string };
  flexColumns?: {
    musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: TextRun[] } };
  }[];
  badges?: { musicInlineBadgeRenderer?: { icon?: { iconType?: string } } }[];
}

interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: { lengthSeconds?: string };
  streamingData?: {
    adaptiveFormats?: {
      itag?: number;
      url?: string;
      mimeType?: string;
      isDrc?: boolean;
      audioTrack?: { audioIsDefault?: boolean };
    }[];
  };
}

/** Refusals in a row before the quick lookup pauses and leaves YouTube alone. */
const MAX_REFUSALS = 3;
const REFUSAL_PAUSE_MS = 15 * 60 * 1000;
let refusals = 0;
let refusedUntil = 0;

/** Forgets earlier refusals (tests). */
export function resetRefusals(): void {
  refusals = 0;
  refusedUntil = 0;
}

/** Ties the player request to the search; YouTube refuses it without one. */
let visitorId: string | null = null;

function collectRows(node: unknown, rows: SongRow[]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectRows(child, rows);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [key, child] of Object.entries(node)) {
    if (key === 'musicResponsiveListItemRenderer') rows.push(child as SongRow);
    else collectRows(child, rows);
  }
}

/** Reads "Artist • Album • 3:31" song rows out of a search response. */
export function parseSongs(response: unknown): SongCandidate[] {
  const rows: SongRow[] = [];
  collectRows(response, rows);
  const songs: SongCandidate[] = [];
  for (const row of rows) {
    const videoId = row.playlistItemData?.videoId;
    const [title, details] = (row.flexColumns ?? []).map((column) =>
      (column.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [])
        .map((run) => run.text ?? '')
        .join('')
    );
    const parts = (details ?? '').split(' • ');
    const length = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(parts[parts.length - 1]?.trim() ?? '');
    if (!videoId || !title || !length || parts.length < 2) continue;
    songs.push({
      videoId,
      title,
      artists: parts[0],
      album: parts.slice(1, -1).join(' • '),
      durationSeconds: Number(length[1] ?? 0) * 3600 + Number(length[2]) * 60 + Number(length[3]),
      explicit: (row.badges ?? []).some(
        (badge) => badge.musicInlineBadgeRenderer?.icon?.iconType === 'MUSIC_EXPLICIT_BADGE'
      ),
    });
  }
  return songs;
}

const squash = (text: string): string => normalizeVariantText(text).replace(/ /g, '');
const withoutFeatures = (title: string): string =>
  title.replace(/\s+(?:feat\.?|ft\.?|featuring)\s.*$/i, '');
/** Catalogs disagree on the article: "The Smashing Pumpkins", "Smashing Pumpkins". */
const squashName = (name: string): string => squash(name.replace(/^\s*the\s+(?=\S)/i, ''));
const artistNames = (credit: string): string[] =>
  credit
    .split(/\s*(?:,|&|\+|\/|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\s[x×]\s)\s*/i)
    .map(squashName)
    .filter(Boolean);

const COPIES =
  /\b(karaoke|tribute|made famous|originally performed|in the style of|cover version)\b/;

/** Two names written in different alphabets cannot be compared by letters. */
function differentScripts(a: string, b: string): boolean {
  const isLatin = (text: string): boolean => /\p{Script=Latin}/u.test(text);
  const hasLetters = (text: string): boolean => /\p{L}/u.test(text);
  return hasLetters(a) && hasLetters(b) && isLatin(a) !== isLatin(b);
}

function sameArtist(wanted: string, credited: string): boolean {
  if (!squashName(wanted)) return false;
  if (squashName(wanted) === squashName(credited)) return true;
  const names = artistNames(credited);
  // The whole name first: "Earth, Wind & Fire" is one artist.
  return names.includes(squashName(wanted)) || names.includes(artistNames(wanted)[0] ?? '');
}

/** True only when the song is certainly the recording that was asked for. */
export function isSameRecording(track: CanonicalTrack, song: SongCandidate): boolean {
  if (song.durationSeconds < MIN_FULL_LENGTH_SECONDS) return false;
  const wantedArtist = track.artists[0]?.name ?? '';
  const wantedText = normalizeVariantText(`${track.title} ${wantedArtist}`);
  const songText = normalizeVariantText(`${song.title} ${song.artists} ${song.album}`);
  if (COPIES.test(songText) && !COPIES.test(wantedText)) return false;

  const difference =
    track.durationMs > 0 ? Math.abs(song.durationSeconds - track.durationMs / 1000) : null;
  if (difference !== null && difference > MAX_DURATION_DIFFERENCE_SECONDS) return false;

  const wantedTitle = withoutFeatures(track.title);
  const songTitle = withoutFeatures(song.title);
  const variant = matchVariantIdentity(wantedTitle, songTitle);
  // Catalogs disagree on whether the hit version is called "Radio Edit"; an
  // equal length settles that it is the same cut.
  const onlyEditLabelDiffers =
    variant.extra?.length === 1 &&
    variant.extra[0] === 'radio_edit' &&
    difference !== null &&
    difference <= STRICT_DURATION_DIFFERENCE_SECONDS;
  // A remaster is the same performance, and often not labelled as one.
  const onlyRemasterMissing =
    variant.missing?.length === 1 &&
    variant.missing[0] === 'remaster' &&
    [...variant.candidate.kinds].every((kind) => variant.requested.kinds.has(kind));
  if (variant.status === 'mismatch' && !onlyEditLabelDiffers && !onlyRemasterMissing) return false;
  const sameFullTitle = squash(wantedTitle) === squash(songTitle);
  // An unknown label such as "(Chapter 2)" may name another recording.
  if (variant.status === 'uncertain' && !sameFullTitle) return false;
  const titleMatches =
    sameFullTitle ||
    (variant.requested.baseTitle !== '' &&
      squash(variant.requested.baseTitle) === squash(variant.candidate.baseTitle));
  const artistMatches = sameArtist(wantedArtist, song.artists);
  if (titleMatches && artistMatches) return true;

  // Arabic, Japanese and similar names are often romanised in one catalog only.
  if (difference === null || difference > STRICT_DURATION_DIFFERENCE_SECONDS) return false;
  if (artistMatches) return differentScripts(wantedTitle, songTitle);
  return titleMatches && differentScripts(wantedArtist, song.artists);
}

/** Certain matches, best first: right explicitness, then YouTube's own order. */
export function matchingSongs(track: CanonicalTrack, songs: SongCandidate[]): SongCandidate[] {
  const matches = songs.filter((song) => isSameRecording(track, song));
  return [
    ...matches.filter((song) => song.explicit === track.explicit),
    ...matches.filter((song) => song.explicit !== track.explicit),
  ];
}

async function post<T>(
  url: string,
  client: Record<string, string>,
  body: Record<string, unknown>,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<T> {
  try {
    return await providerFetchJson<T>(
      `${url}?prettyPrint=false`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ context: { client }, ...body }),
        signal,
      },
      TIMEOUT_MS
    );
  } catch (error) {
    // "Your network may be sending automated queries": asking again only makes
    // the block last longer.
    if (error instanceof ProviderError && (error.status === 403 || error.status === 429)) {
      refusedUntil = Date.now() + REFUSAL_PAUSE_MS;
      throw new DirectRefusedError();
    }
    throw error;
  }
}

async function searchSongs(query: string, signal?: AbortSignal): Promise<SongCandidate[]> {
  const response = await post<{ responseContext?: { visitorData?: string } }>(
    'https://music.youtube.com/youtubei/v1/search',
    SEARCH_CLIENT,
    { query, params: SONGS_ONLY },
    { Origin: 'https://music.youtube.com', 'User-Agent': PLAYER_USER_AGENT },
    signal
  );
  visitorId = response.responseContext?.visitorData ?? visitorId;
  return parseSongs(response);
}

/** The audio address of one video, or null when it cannot be played. */
async function audioOf(videoId: string, signal?: AbortSignal): Promise<PlaybackSource | null> {
  if (!visitorId) return null;
  const response = await post<PlayerResponse>(
    'https://www.youtube.com/youtubei/v1/player',
    { ...PLAYER_CLIENT, visitorData: visitorId },
    { videoId, contentCheckOk: true, racyCheckOk: true },
    {
      'User-Agent': PLAYER_USER_AGENT,
      'X-Goog-Visitor-Id': visitorId,
      'X-YouTube-Client-Name': '101',
      'X-YouTube-Client-Version': PLAYER_CLIENT.clientVersion,
    },
    signal
  );
  const status = response.playabilityStatus?.status;
  if (status === 'LOGIN_REQUIRED') {
    refusals += 1;
    if (refusals >= MAX_REFUSALS) refusedUntil = Date.now() + REFUSAL_PAUSE_MS;
    throw new DirectRefusedError();
  }
  refusals = 0;
  if (status !== 'OK') return null;
  if (Number(response.videoDetails?.lengthSeconds ?? 0) < MIN_FULL_LENGTH_SECONDS) return null;
  const formats = (response.streamingData?.adaptiveFormats ?? []).filter(
    (format) => format.url && !format.isDrc && format.audioTrack?.audioIsDefault !== false
  );
  for (const itag of AUDIO_FORMATS) {
    const format = formats.find((candidate) => candidate.itag === itag);
    if (!format?.url) continue;
    return {
      uri: format.url,
      mimeType: format.mimeType?.split(';')[0] ?? 'audio/mp4',
      quality: 'high',
      provider: 'youtube-music',
    };
  }
  return null;
}

/** False when the audio server refuses this address, which happens now and then. */
async function answers(uri: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await providerFetchText(uri, { headers: { Range: 'bytes=0-1' }, signal }, CHECK_TIMEOUT_MS);
    return true;
  } catch (error) {
    // Only a clear refusal counts: a slow connection says nothing about it.
    return !(error instanceof ProviderError && error.status);
  }
}

/** Like audioOf, asking for a second address when the first one is dead. */
async function workingAudioOf(
  videoId: string,
  signal?: AbortSignal
): Promise<PlaybackSource | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const source = await audioOf(videoId, signal);
    if (!source || (await answers(source.uri, signal))) return source;
  }
  throw new ProviderError('The audio server refused this song', 0, 'unavailable');
}

/**
 * Finds the full song behind a catalog track. Throws NoDirectMatchError when
 * nothing certain is playable, and another error when the network failed or
 * YouTube refused.
 */
export async function resolveDirect(
  track: CanonicalTrack,
  signal?: AbortSignal
): Promise<PlaybackSource> {
  if (Date.now() < refusedUntil) throw new DirectRefusedError();
  const artist = track.artists[0]?.name ?? '';
  const title = searchTitle(track.title);
  let songs = matchingSongs(track, await searchSongs(`${artist} ${title}`.trim(), signal));
  // The same search does not always return the same songs; a second one with the
  // words swapped often finds what the first left out.
  if (songs.length === 0 && artist) {
    songs = matchingSongs(track, await searchSongs(`${title} ${artist}`, signal));
  }
  for (const song of songs.slice(0, MAX_ATTEMPTS)) {
    const source = await workingAudioOf(song.videoId, signal);
    if (source) return source;
  }
  throw new NoDirectMatchError();
}
