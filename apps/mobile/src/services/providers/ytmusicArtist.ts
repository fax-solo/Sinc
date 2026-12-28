/**
 * An artist's page on YouTube Music: audience, subscribers, all-time views,
 * play counts, music videos and live performances. Shares the request guard
 * with the stream lookup, so a refusal pauses both.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { countIn, type PlayedSong } from './spotifyArtist';
import { askYouTubeMusic } from './ytmusic';
import { songTitle, textOf, valuesOf, type TextRun } from './ytmusicPlaylists';

/** Search results limited to artists. */
const ARTISTS_ONLY = 'EgWKAQIgAWoKEAkQChAFEAMQBA==';
const MAX_VIDEOS = 12;

export interface SongsPage {
  browseId: string;
  params?: string;
}

export interface ArtistVideo {
  videoId: string;
  title: string;
  /** Who is credited, as YouTube writes it. */
  artists: string;
  views?: number;
  thumbnailUrl: string;
}

export interface YouTubeArtist {
  channelId: string;
  name: string;
  url: string;
  monthlyAudience?: number;
  subscribers?: number;
  views?: number;
  description?: string;
  /** Where the description comes from when it is not the artist's own. */
  descriptionSource?: 'Wikipedia';
  topSongs: PlayedSong[];
  /** Where the rest of the songs are listed, up to a hundred. */
  allSongs?: SongsPage;
  videos: ArtistVideo[];
  live: ArtistVideo[];
  /** Titles of songs and releases, to tell artists of the same name apart. */
  titles: string[];
}

interface Text {
  runs?: TextRun[];
}

const read = (text: Text | undefined): string => textOf(text?.runs).trim();

interface Row {
  navigationEndpoint?: { browseEndpoint?: { browseId?: string } };
  flexColumns?: { musicResponsiveListItemFlexColumnRenderer?: { text?: Text } }[];
}

interface Card {
  thumbnailRenderer?: unknown;
  title?: Text;
  subtitle?: Text;
  navigationEndpoint?: { watchEndpoint?: { videoId?: string } };
}

const columnsOf = (row: Row): string[] =>
  (row.flexColumns ?? []).map((column) =>
    read(column.musicResponsiveListItemFlexColumnRenderer?.text)
  );

export function parseArtistResults(response: unknown): { channelId: string; name: string }[] {
  return valuesOf<Row>(response, 'musicResponsiveListItemRenderer').flatMap((row) => {
    const channelId = row.navigationEndpoint?.browseEndpoint?.browseId ?? '';
    const name = columnsOf(row)[0];
    return channelId.startsWith('UC') && name ? [{ channelId, name }] : [];
  });
}

const WIKIPEDIA_NOTE = /\s*From Wikipedia\s*\(https?:[^)]*\)[\s\S]*$/;

function videosOf(cards: Card[]): ArtistVideo[] {
  return cards.flatMap((card) => {
    const videoId = card.navigationEndpoint?.watchEndpoint?.videoId;
    const title = songTitle(read(card.title));
    if (!videoId || !/^[\w-]{11}$/.test(videoId) || !title) return [];
    const details = read(card.subtitle).split(' • ');
    const wide = valuesOf<{ url?: string; width?: number }[]>(card.thumbnailRenderer, 'thumbnails')
      .flat()
      .sort((a, b) => (b.width ?? 0) - (a.width ?? 0))
      .find((picture) => picture.url?.startsWith('https://'))?.url;
    const views = details.find((part) => /\bviews?$/.test(part));
    return [
      {
        videoId,
        title,
        artists: details.find((part) => part !== views) ?? '',
        views: countIn(views),
        // The small standard picture has black bars; this one is always wide.
        thumbnailUrl: wide ?? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
      },
    ];
  });
}

/** Songs in reading order, with a count of 0 where YouTube shows none. */
function songsOf(node: unknown): PlayedSong[] {
  return valuesOf<Row>(node, 'musicResponsiveListItemRenderer').flatMap((row) => {
    const [title, , plays = ''] = columnsOf(row);
    return title ? [{ title, playCount: (/\bplays?$/.test(plays) && countIn(plays)) || 0 }] : [];
  });
}

const counted = (songs: PlayedSong[]): PlayedSong[] => songs.filter((song) => song.playCount > 0);

export const parseSongPlays = (response: unknown): PlayedSong[] => counted(songsOf(response));

export function parseArtistPage(response: unknown, channelId: string): YouTubeArtist | null {
  const header = valuesOf<{
    title?: Text;
    monthlyListenerCount?: Text;
    subscriptionButton?: { subscribeButtonRenderer?: { subscriberCountText?: Text } };
  }>(response, 'musicImmersiveHeaderRenderer')[0];
  const name = read(header?.title);
  if (!header || !name) return null;

  const songShelf = valuesOf<{ bottomEndpoint?: { browseEndpoint?: SongsPage } }>(
    response,
    'musicShelfRenderer'
  )[0];
  const songs = songsOf(songShelf);
  const { browseId, params } = songShelf?.bottomEndpoint?.browseEndpoint ?? {};

  const shelves = new Map(
    valuesOf<{ header?: unknown; contents?: { musicTwoRowItemRenderer?: Card }[] }>(
      response,
      'musicCarouselShelfRenderer'
    ).map((shelf) => [
      read(valuesOf<Text>(shelf.header, 'title')[0]),
      (shelf.contents ?? []).flatMap(({ musicTwoRowItemRenderer: card }) => (card ? [card] : [])),
    ])
  );
  const about = valuesOf<{ subheader?: Text; description?: Text }>(
    response,
    'musicDescriptionShelfRenderer'
  )[0];
  const description = read(about?.description);
  const words = description.replace(WIKIPEDIA_NOTE, '').trim();

  return {
    channelId,
    name,
    url: `https://music.youtube.com/channel/${channelId}`,
    monthlyAudience: countIn(read(header.monthlyListenerCount)),
    subscribers: countIn(
      read(header.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText)
    ),
    views: countIn(read(about?.subheader)),
    description: words || undefined,
    descriptionSource: words && words !== description ? 'Wikipedia' : undefined,
    topSongs: counted(songs),
    allSongs: browseId ? { browseId, params } : undefined,
    videos: videosOf(shelves.get('Videos') ?? []).slice(0, MAX_VIDEOS),
    live: videosOf(shelves.get('Live performances') ?? []).slice(0, MAX_VIDEOS),
    titles: [
      ...songs.map((song) => song.title),
      ...['Albums', 'Singles & EPs', 'Singles'].flatMap((shelf) =>
        (shelves.get(shelf) ?? []).map((card) => read(card.title))
      ),
    ].filter(Boolean),
  };
}

export const youtubeArtists = {
  async search(name: string): Promise<{ channelId: string; name: string }[]> {
    return parseArtistResults(
      await askYouTubeMusic('search', { query: name, params: ARTISTS_ONLY })
    );
  },
  async lookup(channelId: string): Promise<YouTubeArtist | null> {
    return parseArtistPage(await askYouTubeMusic('browse', { browseId: channelId }), channelId);
  },
  async songPlays({ browseId, params }: SongsPage): Promise<PlayedSong[]> {
    return parseSongPlays(await askYouTubeMusic('browse', { browseId, params }));
  },
};

/** A video as a song: Sinc plays its sound. */
export function videoAsTrack(video: ArtistVideo, artist: { id: string; name: string }) {
  const track: CanonicalTrack = {
    id: `ytmusic:${video.videoId}`,
    title: video.title,
    artists: [{ ...artist, providerIds: {}, genres: [] }],
    artworkUrl: video.thumbnailUrl,
    durationMs: 0,
    explicit: false,
    providerIds: { ytmusic: video.videoId },
  };
  return track;
}
