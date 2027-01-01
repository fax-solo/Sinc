/**
 * Fast stream lookup: two small requests to YouTube Music instead of starting
 * the bundled yt-dlp tool, which takes several seconds. It only ever answers
 * with a recording it is sure about; anything else is a miss, and the caller
 * falls back to the tool.
 */
import type { CanonicalTrack } from '@sinc/shared';
import type { PlaybackSource } from '../../api/music';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  matchVariantIdentity,
  normalizeVariantText,
  parseVariantIdentity,
} from '../library/trackVariant';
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
/** The same for videos, where songs missing from the official list turn up. */
const VIDEOS_ONLY = 'EgWKAQIQAWoKEAkQChAFEAMQBA==';
const MAX_VIDEO_DURATION_DIFFERENCE_SECONDS = 2;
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
/**
 * Silent H.264 pictures, which every phone decodes, by the lines asked for. Some
 * videos have their 720 lines only with 60 pictures a second (298).
 */
const PICTURE_FORMATS: Record<number, number[]> = {
  1080: [137, 136, 298, 135, 134],
  720: [136, 298, 135, 134],
  480: [135, 134, 136, 298],
};
/**
 * Below this nothing moves, bits per second. Covers measured up to 137, 76 and
 * 43 thousand; the plainest real video had 90 and 62 in the last two.
 */
const STILL_BITRATE: Record<number, number> = { 136: 180_000, 135: 83_000, 134: 52_000 };
/** Longer uploads are films or compilations around the song. */
const MAX_VIDEO_SECONDS = 15 * 60;
const AUDIO_FORMATS = [140, 251, 250, 249, 139];
/** For downloads: the best sound whatever its format, or the smallest good file. */
const SOUND_FORMATS = {
  best: [251, 140, 250, 249, 139],
  small: [250, 249, 140, 251, 139],
};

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
  /** Marked as a music video. Covers and lessons get that mark as well. */
  official?: boolean;
}

interface TextRun {
  text?: string;
}

interface SongRow {
  playlistItemData?: { videoId?: string };
  flexColumns?: {
    musicResponsiveListItemFlexColumnRenderer?: { text?: { runs?: TextRun[] } };
  }[];
  overlay?: {
    musicItemThumbnailOverlayRenderer?: {
      content?: {
        musicPlayButtonRenderer?: {
          playNavigationEndpoint?: {
            watchEndpoint?: {
              watchEndpointMusicSupportedConfigs?: {
                watchEndpointMusicConfig?: { musicVideoType?: string };
              };
            };
          };
        };
      };
    };
  };
  badges?: { musicInlineBadgeRenderer?: { icon?: { iconType?: string } } }[];
}

interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: {
    lengthSeconds?: string;
    title?: string;
    author?: string;
    shortDescription?: string;
  };
  streamingData?: {
    adaptiveFormats?: {
      itag?: number;
      url?: string;
      mimeType?: string;
      averageBitrate?: number;
      contentLength?: string;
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
  answered.clear();
}

/** How long YouTube still has to be left alone, in milliseconds. */
export const refusalPause = (): number => Math.max(0, refusedUntil - Date.now());

/** Ties the player request to the search; YouTube refuses it without one. */
let visitorId: string | null = null;
/** True while visitorId comes from an earlier run and has not been confirmed. */
let visitorRestored = false;
const VISITOR_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REMEMBERED = 500;

interface RememberedMatches {
  visitor?: { id: string; at: number };
  /** Song id to video id, oldest first. */
  videos: [string, string][];
}

function readMatches(): RememberedMatches {
  const saved = storage.getObject<Partial<RememberedMatches>>(STORAGE_KEYS.YT_MATCHES);
  return { visitor: saved?.visitor, videos: Array.isArray(saved?.videos) ? saved.videos : [] };
}

function rememberMatch(trackId: string, videoId: string | null): void {
  const saved = readMatches();
  const videos = saved.videos.filter(([id]) => id !== trackId);
  if (videoId) videos.push([trackId, videoId]);
  storage.setObject(STORAGE_KEYS.YT_MATCHES, { ...saved, videos: videos.slice(-MAX_REMEMBERED) });
}

/** Searches for this song again next time, e.g. after its recording failed. */
export function forgetMatch(trackId: string): void {
  if (readMatches().videos.some(([id]) => id === trackId)) rememberMatch(trackId, null);
}

function setVisitor(id: string): void {
  visitorRestored = false;
  if (id === visitorId) return;
  visitorId = id;
  storage.setObject(STORAGE_KEYS.YT_MATCHES, { ...readMatches(), visitor: { id, at: Date.now() } });
}

function restoreVisitor(): void {
  if (visitorId) return;
  const saved = readMatches().visitor;
  if (!saved || Date.now() - saved.at > VISITOR_TTL_MS) return;
  visitorId = saved.id;
  visitorRestored = true;
}

/** Starts over as after a restart (tests). */
export function forgetVisitorInMemory(): void {
  visitorId = null;
  visitorRestored = false;
}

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
function isOfficialVideo(row: SongRow): boolean {
  const play =
    row.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint;
  return (
    play?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ===
    'MUSIC_VIDEO_TYPE_OMV'
  );
}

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
      ...(isOfficialVideo(row) ? { official: true } : {}),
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

export interface CatalogAnswer {
  responseContext?: { visitorData?: string };
}

/**
 * One request to YouTube Music's catalog, unless YouTube asked for a pause.
 * The next page of a list needs the visitor of the first one; without it
 * YouTube starts the list over.
 */
export async function askYouTubeMusic(
  endpoint: 'search' | 'browse',
  body: Record<string, unknown>,
  options: { signal?: AbortSignal; visitor?: string } = {}
): Promise<CatalogAnswer> {
  if (Date.now() < refusedUntil) throw new DirectRefusedError();
  const { signal, visitor } = options;
  const response = await post<CatalogAnswer>(
    `https://music.youtube.com/youtubei/v1/${endpoint}`,
    visitor ? { ...SEARCH_CLIENT, visitorData: visitor } : SEARCH_CLIENT,
    body,
    {
      Origin: 'https://music.youtube.com',
      'User-Agent': PLAYER_USER_AGENT,
      ...(visitor ? { 'X-Goog-Visitor-Id': visitor } : {}),
    },
    signal
  );
  const answered = response.responseContext?.visitorData;
  if (answered) setVisitor(answered);
  return response;
}

async function searchSongs(
  query: string,
  signal?: AbortSignal,
  params = SONGS_ONLY
): Promise<SongCandidate[]> {
  return parseSongs(await askYouTubeMusic('search', { query, params }, { signal }));
}

/** Reads "Artist - Song (Official Audio)" the way a song row would say it. */
export function videoAsSong(video: SongCandidate): SongCandidate {
  const title = video.title
    .replace(
      /\s*[([](?:official\s*)?(?:hd\s*|4k\s*)?(?:music\s*|lyrics?\s*)?(?:video|audio|visuali[sz]er|lyrics?)(?:\s*(?:hd|4k))?[)\]]/gi,
      ''
    )
    .trim();
  const named = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  return {
    ...video,
    title: named ? named[2] : title,
    artists: named ? named[1] : video.artists,
    // The middle column counts views; it names no album.
    album: '',
  };
}

function matchingVideos(track: CanonicalTrack, videos: SongCandidate[]): SongCandidate[] {
  if (track.durationMs <= 0) return [];
  // Uploaders write both "Artist - Song" and "Song - Artist".
  const readings = videos.map(videoAsSong).flatMap((song, index) => {
    const swapped = { ...song, title: song.artists, artists: song.title };
    return song.artists === videos[index]?.artists ? [song] : [song, swapped];
  });
  return matchingSongs(track, readings).filter(
    (video) =>
      Math.abs(video.durationSeconds - track.durationMs / 1000) <=
      MAX_VIDEO_DURATION_DIFFERENCE_SECONDS
  );
}

/** What YouTube says about one video, or null when it cannot be played. */
async function askPlayer(videoId: string, signal?: AbortSignal): Promise<PlayerResponse | null> {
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
  // "Sign in to confirm your age" is about this video, not about us.
  const ageLimit = /\bage\b/i.test(response.playabilityStatus?.reason ?? '');
  if (status === 'LOGIN_REQUIRED' && !ageLimit) {
    refusals += 1;
    if (refusals >= MAX_REFUSALS) refusedUntil = Date.now() + REFUSAL_PAUSE_MS;
    throw new DirectRefusedError();
  }
  refusals = 0;
  return status === 'OK' ? response : null;
}

/** "Song (Remastered 2011)", "Song - 2011 Remaster": the same pictures as "Song". */
const withoutRemaster = (title: string): string =>
  title.replace(
    /\s*(?:[([][^()[\]]*\bremaster(?:ed)?\b[^()[\]]*[)\]]|\s-\s[^-]*\bremaster(?:ed)?\b.*$)/i,
    ''
  );

/** The song without its version, which is what its videos are named after. */
const baseTitleOf = (title: string): string => {
  const plain = withoutFeatures(title);
  return parseVariantIdentity(plain).baseTitle || plain;
};

/** A video has its own intro and ending, so its length proves nothing here. */
export function officialVideosAmong(track: CanonicalTrack, videos: SongCandidate[]): string[] {
  const anyLength = { ...track, title: withoutRemaster(track.title), durationMs: 0 };
  const base = squash(baseTitleOf(track.title));
  const own = videos.filter(
    (video) =>
      video.official === true &&
      // The artist's own channel, not somebody's cover of the song.
      sameArtist(track.artists[0]?.name ?? '', video.artists) &&
      video.durationSeconds <= MAX_VIDEO_SECONDS &&
      !showsNoPicture(track, video.title)
  );
  // As long as the song, to the second, is often only its text or cover with
  // music. When there is another one, that is the filmed video.
  const asLongAsSong = (video: SongCandidate) =>
    Math.abs(video.durationSeconds - track.durationMs / 1000) <= STRICT_DURATION_DIFFERENCE_SECONDS;
  const exact = own
    .filter((video) => isSameRecording(anyLength, videoAsSong(video)))
    .sort((a, b) => Number(asLongAsSong(a)) - Number(asLongAsSong(b)));
  const wantsLive = LIVE.test(track.title);
  // A slowed song or a remix rarely has a video of its own: the song's will do.
  const sameSong = own.filter(
    (video) =>
      !exact.includes(video) &&
      (wantsLive || !LIVE.test(video.title)) &&
      base !== '' &&
      squash(baseTitleOf(videoAsSong(video).title)) === base
  );
  return [...exact, ...sameSong].map((video) => video.videoId);
}

/** On a stage or in a studio: not the pictures people know the song by. */
const LIVE =
  /\b(?:live|performance|sessions?|concert|tour|acoustic|unplugged|rehearsal|SNL|late (?:night|show)|tonight show|tiny desk|awards?)\b/i;

/** Those show text, a still picture, or something other than the song. */
const NO_PICTURE =
  /\b(?:lyrics?|lyrical|letras?|paroles|songtext|testo|tekst|lirik|subtitulad[ao]|subtitles?|audio|karaoke|instrumental|teaser|trailer|snippet|behind the scenes|making of|interview|reaction|commentary|track by track)\b|كلمات|مترجم|sözleri|текст|가사|歌詞|歌词/i;

/** Unless the song itself is called that. */
const showsNoPicture = (track: CanonicalTrack, title: string): boolean =>
  NO_PICTURE.test(title) && !NO_PICTURE.test(track.title);

export interface ChannelVideo {
  videoId: string;
  title: string;
  channel: string;
  /** YouTube's mark for the artist's own channel. */
  artistChannel: boolean;
  durationSeconds: number;
}

interface VideoRow {
  videoId?: string;
  title?: { runs?: TextRun[] };
  ownerText?: { runs?: TextRun[] };
  lengthText?: { simpleText?: string };
  ownerBadges?: { metadataBadgeRenderer?: { style?: string } }[];
}

function collectVideos(node: unknown, rows: VideoRow[]): void {
  if (Array.isArray(node)) {
    for (const child of node) collectVideos(child, rows);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [key, child] of Object.entries(node)) {
    if (key === 'videoRenderer') rows.push(child as VideoRow);
    else collectVideos(child, rows);
  }
}

export function parseChannelVideos(response: unknown): ChannelVideo[] {
  const rows: VideoRow[] = [];
  collectVideos(response, rows);
  const joined = (runs?: TextRun[]) => (runs ?? []).map((run) => run.text ?? '').join('');
  return rows.flatMap((row) => {
    const length = (row.lengthText?.simpleText ?? '').split(':').map(Number);
    if (!row.videoId || length.length < 2 || length.some(Number.isNaN)) return [];
    return [
      {
        videoId: row.videoId,
        title: joined(row.title?.runs),
        channel: joined(row.ownerText?.runs),
        artistChannel: (row.ownerBadges ?? []).some(
          (badge) => badge.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_VERIFIED_ARTIST'
        ),
        durationSeconds: length.reduce((total, part) => total * 60 + part, 0),
      },
    ];
  });
}

/** Videos of this song on the artist's own channel: the official one, then live ones. */
export function channelVideosAmong(track: CanonicalTrack, videos: ChannelVideo[]): string[] {
  const artist = track.artists[0]?.name ?? '';
  const base = normalizeVariantText(baseTitleOf(track.title));
  if (!base) return [];
  const rank = ({ title }: ChannelVideo): number => {
    if (/\b(?:official|music) .*video\b|\bM\/?V\b|\bvideo\s?clip\b|\bclip officiel\b/i.test(title))
      return 0;
    return LIVE.test(title) ? 2 : 1;
  };
  return videos
    .filter(
      (video) =>
        video.artistChannel &&
        // "Wegz - ويجز" is one name in two alphabets.
        video.channel.split(/\s+[-–|]\s+/).some((name) => sameArtist(artist, name)) &&
        ` ${normalizeVariantText(video.title)} `.includes(` ${base} `) &&
        video.durationSeconds <= MAX_VIDEO_SECONDS &&
        !showsNoPicture(track, video.title)
    )
    .map((video, index) => ({ video, order: rank(video) * 100 + index }))
    .sort((a, b) => a.order - b.order)
    .map(({ video }) => video.videoId);
}

/** What is known about a video before it is taken. */
export interface VideoFacts {
  title: string;
  /** Left out when only YouTube Music's list named it, which hides the uploader. */
  author?: string;
  seconds: number;
  /** Hardly more moves than on a cover with a waveform. */
  nearlyStill?: boolean;
  /** As much moves as in a film. */
  moving?: boolean;
  /** The text below the video, once the video itself was asked for. */
  about?: string;
}

const CLIP_LABEL =
  /\b(?:official|music) .*video\b|\bM\/?V\b|\bvideo\s?clip\b|\bclip officiel\b|\bv[ií]deo\s?clipe?\b|\b(?:v[ií]deo|clipe?) oficial\b|\boffizielles (?:musik)?video\b|كليب/i;
/** Marked as music videos by YouTube all the same. */
const NOT_A_CLIP = /\b(?:visuali[sz]er|8d|slowed|reverb|sped up|nightcore|cover art|legendado)\b/i;

/** Official channels name some lyric videos like the song, and say it only below. */
const ABOUT_LYRICS =
  /\b(?:lyrics?|letras?)[ -]*videos?\b|\bvideo[ -]*(?:lyrics?|(?:con )?letra)\b|\bvisuali[sz]er\b|فيديو كلمات/i;
/** What labels have YouTube write below everything they upload. */
const PERFORMING_LYRICS = /\bperforming\b.*\blyrics?\b/i;
/** Somebody was behind a camera. */
const ABOUT_FILM =
  /^\s*(?:official )?music video by\b|\b(?:directed by|video director)\b|^\s*director\b|إخراج|اخراج|مخرج/im;

function isBy(artist: string, author: string): boolean {
  if (/ - Topic$/.test(author)) return false;
  if (author.split(/\s+[-–|]\s+/).some((name) => sameArtist(artist, name))) return true;
  // "SZAVEVO", "CairokeeOfficial".
  const name = squash(artist);
  return name !== '' && squash(author).includes(name);
}

/** The filmed video of the song: no text, visualizer, stage or upload of a fan. */
export function isMusicClip(track: CanonicalTrack, video: VideoFacts): boolean {
  const { title, author, seconds, nearlyStill, moving, about } = video;
  for (const wrong of [NO_PICTURE, NOT_A_CLIP, LIVE]) {
    if (wrong.test(title) && !wrong.test(track.title)) return false;
  }
  if (author !== undefined && / - Topic$/.test(author)) return false;
  if (about && PERFORMING_LYRICS.test(about)) return false;
  if (CLIP_LABEL.test(title)) return true;
  const artist = track.artists[0]?.name ?? '';
  if (author !== undefined && !isBy(artist, author) && !differentScripts(artist, author)) {
    return false;
  }
  // Exactly the length of the song and next to no movement: its cover, drawn.
  const asLongAsSong =
    Math.abs(seconds - track.durationMs / 1000) <= STRICT_DURATION_DIFFERENCE_SECONDS;
  if (asLongAsSong && nearlyStill) return false;
  if (about === undefined) return true;
  // Nothing in the title says what this is, so something else has to.
  if (ABOUT_LYRICS.test(about)) return false;
  return ABOUT_FILM.test(about) || Boolean(moving && !asLongAsSong);
}

/** Official music videos of the song, best first. */
export function musicClipsAmong(
  track: CanonicalTrack,
  songs: SongCandidate[],
  uploads: ChannelVideo[]
): string[] {
  const anyLength = { ...track, title: withoutRemaster(track.title), durationMs: 0 };
  const base = squash(baseTitleOf(track.title));
  const ids = [...officialVideosAmong(track, songs), ...channelVideosAmong(track, uploads)];
  const ranked = [...new Set(ids)].flatMap((videoId, index) => {
    const song = songs.find((entry) => entry.videoId === videoId);
    // YouTube shows the real title, YouTube Music a tidied one.
    const upload = uploads.find((entry) => entry.videoId === videoId);
    const facts = {
      title: upload?.title ?? song?.title ?? '',
      author: upload?.channel,
      seconds: upload?.durationSeconds ?? song?.durationSeconds ?? 0,
    };
    if (!isMusicClip(track, facts)) return [];
    const readings = [
      ...(song ? [videoAsSong(song)] : []),
      ...facts.title.split(/\s*\|\s*/).map((title) =>
        videoAsSong({
          videoId,
          title,
          artists: song?.artists ?? track.artists[0]?.name ?? '',
          album: '',
          durationSeconds: facts.seconds,
          explicit: false,
        })
      ),
    ];
    const exact = readings.some((reading) => isSameRecording(anyLength, reading));
    // A slowed song has no video of its own: the song's will do.
    const sameSong = readings.some(({ title }) => squash(baseTitleOf(title)) === base);
    if (!exact && !sameSong) return [];
    const rank = (exact ? 0 : 2) + (CLIP_LABEL.test(facts.title) ? 0 : 1);
    return [{ videoId, order: rank * 100 + index }];
  });
  return ranked.sort((a, b) => a.order - b.order).map(({ videoId }) => videoId);
}

/**
 * The song's official music videos. Both searches are needed: YouTube Music
 * leaves out many official ones, and calls lyric videos of fans official.
 */
export async function findMusicClips(
  track: CanonicalTrack,
  signal?: AbortSignal
): Promise<string[]> {
  const artist = track.artists[0]?.name ?? '';
  const title = searchTitle(withoutRemaster(track.title));
  if (!artist) return [];
  const [music, everywhere] = await Promise.allSettled([
    searchSongs(`${artist} ${title}`, signal, VIDEOS_ONLY),
    searchYouTube(track, signal),
  ]);
  const uploads = everywhere.status === 'fulfilled' ? everywhere.value : [];
  const found = musicClipsAmong(track, music.status === 'fulfilled' ? music.value : [], uploads);
  if (found.length > 0) return found;
  for (const answer of [music, everywhere]) if (answer.status === 'rejected') throw answer.reason;
  // As with songs, swapping the words often finds what the first search left out.
  return musicClipsAmong(
    track,
    await searchSongs(`${title} ${artist}`, signal, VIDEOS_ONLY),
    uploads
  );
}

async function searchYouTube(track: CanonicalTrack, signal?: AbortSignal): Promise<ChannelVideo[]> {
  const artist = track.artists[0]?.name ?? '';
  if (Date.now() < refusedUntil) throw new DirectRefusedError();
  const response = await post<unknown>(
    'https://www.youtube.com/youtubei/v1/search',
    { clientName: 'WEB', clientVersion: '2.20260701.00.00', hl: 'en' },
    { query: `${artist} ${searchTitle(baseTitleOf(track.title))}`, params: 'EgIQAQ==' },
    { Origin: 'https://www.youtube.com', 'User-Agent': PLAYER_USER_AGENT },
    signal
  );
  return parseChannelVideos(response);
}

export interface VideoChoice {
  video: string;
  title: string;
  seconds: number;
  kind: 'official' | 'live' | 'other';
}

const MAX_CHOICES = 14;
/** Talk, text or another version: nobody wants that behind the lyrics. */
const NOT_THE_SONG =
  /\b(?:reactions?|reacts?|reacting|review|karaoke|tutorial|lesson|instrumental|acapella|a cappella|lyrics?|slowed|reverb|sped up|nightcore|8d)\b/i;

/**
 * Every video of the song a user may want to pick from, live ones and those of
 * other people included. Null when YouTube did not answer.
 */
export async function findVideoChoices(
  track: CanonicalTrack,
  signal?: AbortSignal
): Promise<VideoChoice[] | null> {
  const artist = track.artists[0]?.name ?? '';
  const base = normalizeVariantText(baseTitleOf(track.title));
  const [music, everywhere] = await Promise.allSettled([
    searchSongs(`${artist} ${searchTitle(withoutRemaster(track.title))}`, signal, VIDEOS_ONLY),
    searchYouTube(track, signal),
  ]);
  if (music.status === 'rejected' && everywhere.status === 'rejected') return null;
  const songs = music.status === 'fulfilled' ? music.value : [];
  const uploads = everywhere.status === 'fulfilled' ? everywhere.value : [];
  const official = new Set(musicClipsAmong(track, songs, uploads));
  const seen = new Set<string>();
  const longest = track.durationMs ? (track.durationMs / 1000) * 1.6 + 60 : MAX_VIDEO_SECONDS;
  return [
    ...songs,
    ...uploads.map(({ videoId, title, durationSeconds }) => ({ videoId, title, durationSeconds })),
  ]
    .filter(({ videoId, title, durationSeconds }) => {
      if (seen.has(videoId) || durationSeconds < MIN_FULL_LENGTH_SECONDS) return false;
      seen.add(videoId);
      if (NOT_THE_SONG.test(title) && !NOT_THE_SONG.test(track.title)) return false;
      // A film about the song, or a whole album.
      if (durationSeconds > longest) return false;
      return base === '' || ` ${normalizeVariantText(title)} `.includes(` ${base} `);
    })
    .map(({ videoId, title, durationSeconds }): VideoChoice => ({
      video: videoId,
      title,
      seconds: durationSeconds,
      kind: LIVE.test(title) ? 'live' : official.has(videoId) ? 'official' : 'other',
    }))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
    .slice(0, MAX_CHOICES);
}

const KINDS: VideoChoice['kind'][] = ['official', 'live', 'other'];

const MAX_ANSWERS = 30;
const ANSWER_TTL_MS = 20 * 60 * 1000;
/** Recent answers about videos, so that picking a prepared one is quick. */
const answered = new Map<string, { at: number; response: Promise<PlayerResponse | null> }>();

function playerAnswer(videoId: string, signal?: AbortSignal): Promise<PlayerResponse | null> {
  const known = answered.get(videoId);
  if (known && Date.now() - known.at < ANSWER_TTL_MS) return known.response;
  const ask = async () => {
    if (Date.now() < refusedUntil) throw new DirectRefusedError();
    restoreVisitor();
    // Only a search hands out a visitor, and YouTube refuses to play without one.
    if (!visitorId) await askYouTubeMusic('search', { query: videoId }, { signal });
    return askPlayer(videoId, signal);
  };
  const response = ask();
  answered.delete(videoId);
  answered.set(videoId, { at: Date.now(), response });
  const forget = () => {
    if (answered.get(videoId)?.response === response) answered.delete(videoId);
  };
  response.then((answer) => answer ?? forget(), forget);
  const oldest = answered.keys().next().value;
  if (answered.size > MAX_ANSWERS && oldest !== undefined) answered.delete(oldest);
  return response;
}

/** The address stopped working: the next one has to be a new one. */
export async function forgetPicture(url: string): Promise<void> {
  for (const [videoId, { response }] of [...answered]) {
    const formats = (await response.catch(() => null))?.streamingData?.adaptiveFormats ?? [];
    if (formats.some((format) => format.url === url)) answered.delete(videoId);
  }
}

/**
 * Looks at a video before anyone picks it. That tells what it really is, and
 * its server, which refuses some videos at first, gets a head start.
 */
export async function prepareVideo(
  track: CanonicalTrack,
  videoId: string
): Promise<{ usable: boolean; clip: boolean }> {
  const found = await addressOf(videoId, { lines: 480, any: true });
  if (!found) return { usable: false, clip: false };
  void answers(found.picture.url, undefined, found.middle);
  return { usable: true, clip: isMusicClip(track, found.facts) };
}

/** The name and length of a video somebody pasted, or null when it cannot be used. */
export async function videoDetails(
  videoId: string,
  signal?: AbortSignal
): Promise<{ title: string; seconds: number } | null> {
  const details = (await playerAnswer(videoId, signal))?.videoDetails;
  const seconds = Number(details?.lengthSeconds ?? 0);
  return seconds > 0 ? { title: details?.title ?? 'YouTube video', seconds } : null;
}

export interface VideoPicture {
  url: string;
  userAgent: string;
  durationSeconds: number;
  /** Made to repeat from beginning to end. */
  whole?: boolean;
}

export interface PictureOptions {
  /** `long` is for a video somebody asked for by name. */
  patience?: 'quick' | 'patient' | 'long';
  lines?: 480 | 720 | 1080;
  /** Only when it is the filmed video of this song. */
  clipOf?: CanonicalTrack;
  /** Also a short video, or one whose picture hardly moves. */
  any?: boolean;
}

/** The silent picture of one video, or null when there is none to show. */
export async function pictureOf(
  videoId: string,
  signal?: AbortSignal,
  options: PictureOptions = {}
): Promise<VideoPicture | null> {
  const found = await addressOf(videoId, options, signal);
  if (!found) return null;
  const checks = CHECKS_MS[options.patience ?? 'quick'];
  if (await becomesReady(found.picture.url, found.middle, checks, signal)) return found.picture;
  throw new PictureNotReadyError();
}

/**
 * Whether the server gives out this address within the time of the checks.
 * Asked for the middle: some addresses give the beginning and refuse the rest.
 */
async function becomesReady(
  url: string,
  middle: number,
  checks: number[],
  signal?: AbortSignal
): Promise<boolean> {
  for (const pause of checks) {
    if (pause > 0) await wait(pause, signal);
    if (await answers(url, signal, middle)) return true;
  }
  return false;
}

/** Ends early, with an error, when the song is skipped. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * For some videos the server refuses everybody for the first seconds, and then
 * the same address works. A new address does not help; waiting does.
 */
export class PictureNotReadyError extends Error {
  constructor() {
    super('The video server does not give out this video yet');
    this.name = 'PictureNotReadyError';
  }
}
const PATIENT_CHECKS_MS = [0, 800, 1200, 1700, 2300];
const CHECKS_MS = {
  quick: [0, 500],
  patient: PATIENT_CHECKS_MS,
  // Most of the refused ones are given out within a minute and a half.
  long: [...PATIENT_CHECKS_MS, 3000, 4000, ...Array<number>(15).fill(5000)],
};
/** Enough for one loop. */
const MIN_ANY_SECONDS = 5;
/** So many times a cover's bit rate is still not much of a film. */
const NEARLY_STILL = 2.2;
/** Official music videos measured 3.2 to 4.3, most lyric videos below 2.6. */
const FILM = 3;
/**
 * A refused song usually stays refused for about a minute, for every address.
 * So these only bridge a hiccup: another route is quicker than waiting.
 */
const AUDIO_CHECKS_MS = [0, 400, 800];
/** The browser has no other route to the full song: ask once more after this. */
const LAST_TRY_MS = 2_500;

async function addressOf(
  videoId: string,
  { lines = 720, clipOf, any }: PictureOptions,
  signal?: AbortSignal
): Promise<{ picture: VideoPicture; middle: number; facts: VideoFacts } | null> {
  const response = await playerAnswer(videoId, signal);
  const durationSeconds = Number(response?.videoDetails?.lengthSeconds ?? 0);
  if (durationSeconds < (any ? MIN_ANY_SECONDS : MIN_FULL_LENGTH_SECONDS)) return null;
  const formats = response?.streamingData?.adaptiveFormats ?? [];
  // Songs without a video are uploaded with their cover as the picture.
  const measured = [136, 135, 134]
    .map((itag) => formats.find((format) => format.itag === itag && format.url))
    .find((format) => format !== undefined);
  const movement = measured?.averageBitrate
    ? measured.averageBitrate / STILL_BITRATE[measured.itag ?? 0]
    : Infinity;
  if (!any && movement < 1) return null;
  const facts = {
    title: response?.videoDetails?.title ?? '',
    author: response?.videoDetails?.author,
    seconds: durationSeconds,
    nearlyStill: movement < NEARLY_STILL,
    moving: movement >= FILM,
    about: response?.videoDetails?.shortDescription ?? '',
  };
  if (clipOf && !isMusicClip(clipOf, facts)) return null;
  for (const itag of PICTURE_FORMATS[lines]) {
    const { url, contentLength } = formats.find((format) => format.itag === itag) ?? {};
    if (!url) continue;
    return {
      picture: { url, userAgent: PLAYER_USER_AGENT, durationSeconds },
      middle: Math.floor(Number(contentLength ?? 0) / 2),
      facts,
    };
  }
  return null;
}

/** The audio address of one video, or null when it cannot be played. */
async function audioOf(
  videoId: string,
  wanted: number[],
  signal?: AbortSignal
): Promise<{ source: PlaybackSource; middle: number } | null> {
  const response = await askPlayer(videoId, signal);
  if (!response) return null;
  if (Number(response.videoDetails?.lengthSeconds ?? 0) < MIN_FULL_LENGTH_SECONDS) return null;
  const formats = (response.streamingData?.adaptiveFormats ?? []).filter(
    (format) => format.url && !format.isDrc && format.audioTrack?.audioIsDefault !== false
  );
  for (const itag of wanted) {
    const format = formats.find((candidate) => candidate.itag === itag);
    if (!format?.url) continue;
    return {
      source: {
        uri: format.url,
        mimeType: format.mimeType?.split(';')[0] ?? 'audio/mp4',
        quality: 'high',
        provider: 'youtube-music',
        videoId,
      },
      middle: Math.floor(Number(format.contentLength ?? 0) / 2),
    };
  }
  return null;
}

/** False when the audio server refuses this address, which happens now and then. */
async function answers(uri: string, signal?: AbortSignal, from = 0): Promise<boolean> {
  try {
    await providerFetchText(
      uri,
      { headers: { Range: `bytes=${from}-${from + 1}` }, signal },
      CHECK_TIMEOUT_MS
    );
    return true;
  } catch (error) {
    // Only a clear refusal counts: a slow connection says nothing about it.
    return !(error instanceof ProviderError && error.status);
  }
}

/** Like audioOf, but only an address the server really gives out. */
async function workingAudioOf(
  videoId: string,
  signal?: AbortSignal,
  wanted = AUDIO_FORMATS
): Promise<PlaybackSource | null> {
  // Now and then only the address is dead: it gets one replacement.
  for (const checks of [AUDIO_CHECKS_MS, [0]]) {
    const found = await audioOf(videoId, wanted, signal);
    if (!found) return null;
    if (await becomesReady(found.source.uri, found.middle, checks, signal)) return found.source;
  }
  throw new AudioRefusedError();
}

/** The song is there, but the audio server does not give it out right now. */
export class AudioRefusedError extends ProviderError {
  constructor() {
    super('The audio server refused this song', 0, 'unavailable');
    this.name = 'AudioRefusedError';
  }
}

/**
 * Finds the full song behind a catalog track. Throws NoDirectMatchError when
 * nothing certain is playable, and another error when the network failed or
 * YouTube refused.
 */
export async function resolveDirect(
  track: CanonicalTrack,
  signal?: AbortSignal,
  options?: {
    /** Also look among videos, where no other tool can take over. */
    videos?: boolean;
    /** Left out, the sound that needs no converting. */
    sound?: keyof typeof SOUND_FORMATS;
  }
): Promise<PlaybackSource> {
  const wanted = options?.sound ? SOUND_FORMATS[options.sound] : AUDIO_FORMATS;
  if (Date.now() < refusedUntil) throw new DirectRefusedError();
  const artist = track.artists[0]?.name ?? '';
  const title = searchTitle(track.title);
  // Songs from a YouTube Music playlist already name their recording.
  // Songs found before are remembered.
  const known =
    track.providerIds.ytmusic ?? readMatches().videos.find(([id]) => id === track.id)?.[1];
  const refused: string[] = [];
  if (known) restoreVisitor();
  if (known && visitorId) {
    try {
      const source = await workingAudioOf(known, signal, wanted);
      if (source) return source;
      forgetMatch(track.id);
    } catch (error) {
      if (error instanceof AudioRefusedError && options?.videos) refused.push(known);
      // Only the old visitor was refused; the search below gets a new one.
      else if (!(error instanceof DirectRefusedError && visitorRestored)) throw error;
      else {
        if (Date.now() < refusedUntil) throw error;
        refusals = 0;
        visitorId = null;
        visitorRestored = false;
      }
    }
  }
  const needsKnown = Boolean(known) && !visitorId;
  let songs = matchingSongs(track, await searchSongs(`${artist} ${title}`.trim(), signal));
  // After a restart only the search above could open the door for it.
  if (needsKnown && known) {
    const source = await workingAudioOf(known, signal, wanted);
    if (source) return source;
  }
  // The same search does not always return the same songs; a second one with the
  // words swapped often finds what the first left out.
  if (songs.length === 0 && artist) {
    songs = matchingSongs(track, await searchSongs(`${title} ${artist}`, signal));
  }
  if (songs.length === 0 && options?.videos) {
    songs = matchingVideos(
      track,
      await searchSongs(`${artist} ${title}`.trim(), signal, VIDEOS_ONLY)
    );
  }
  const firstWorking = async (
    candidates: SongCandidate[],
    remembering = true
  ): Promise<PlaybackSource | null> => {
    for (const { videoId } of candidates.slice(0, MAX_ATTEMPTS)) {
      if (refused.includes(videoId)) continue;
      const source = await workingAudioOf(videoId, signal, wanted).catch((error: unknown) => {
        if (!(error instanceof AudioRefusedError)) throw error;
        refused.push(videoId);
        return null;
      });
      if (!source) continue;
      if (remembering) rememberMatch(track.id, videoId);
      return source;
    }
    return null;
  };
  const source = await firstWorking(songs);
  if (source) return source;
  const [first] = refused;
  if (first && options?.videos) {
    // The official video has the same music.
    const query = `${artist} ${title}`.trim();
    const video = await firstWorking(
      matchingVideos(track, await searchSongs(query, signal, VIDEOS_ONLY)),
      // Only standing in: the song itself is better next time.
      false
    );
    if (video) return video;
    await wait(LAST_TRY_MS, signal);
    const late = await workingAudioOf(first, signal, wanted);
    if (late) return late;
  }
  // Refused is not missing: the next play may well get it.
  if (first) throw new AudioRefusedError();
  throw new NoDirectMatchError();
}
