import { describe, expect, it } from 'vitest';
import { parseArtistPage, parseArtistResults, parseSongPlays, videoAsTrack } from './ytmusicArtist';

const text = (value: string) => ({ runs: value.split('|').map((part) => ({ text: part })) });
const row = (columns: string[], browseId?: string) => ({
  musicResponsiveListItemRenderer: {
    ...(browseId ? { navigationEndpoint: { browseEndpoint: { browseId } } } : {}),
    flexColumns: columns.map((column) => ({
      musicResponsiveListItemFlexColumnRenderer: { text: text(column) },
    })),
  },
});
const card = (title: string, subtitle: string, videoId?: string, picture?: string) => ({
  musicTwoRowItemRenderer: {
    title: text(title),
    subtitle: text(subtitle),
    ...(videoId ? { navigationEndpoint: { watchEndpoint: { videoId } } } : {}),
    thumbnailRenderer: {
      thumbnails: picture
        ? [
            { url: `${picture}?small`, width: 400 },
            { url: picture, width: 800 },
          ]
        : [],
    },
  },
});
const shelf = (title: string, ...contents: object[]) => ({
  musicCarouselShelfRenderer: {
    header: { musicCarouselShelfBasicHeaderRenderer: { title: text(title) } },
    contents,
  },
});

const PAGE = {
  header: {
    musicImmersiveHeaderRenderer: {
      title: text('Marwan Pablo'),
      monthlyListenerCount: text('10.3M monthly audience'),
      subscriptionButton: { subscribeButtonRenderer: { subscriberCountText: text('1.76M') } },
    },
  },
  contents: [
    {
      musicShelfRenderer: {
        title: text('Top songs'),
        contents: [
          row(['Shoft Kalam', 'Marwan Pablo|, |Lege-Cy', '93M plays', 'Shoft Kalam']),
          row(['New One', 'Marwan Pablo', 'Album']),
        ],
        bottomEndpoint: { browseEndpoint: { browseId: 'VLall', params: 'p' } },
      },
    },
    shelf('Albums', card('آخر قطعة فنية', '2023')),
    shelf(
      'Videos',
      card(
        'Ghaba (Official Music Video)',
        'Marwan Pablo • 69M views',
        'CCRxEbi75iE',
        'https://i.ytimg.com/a.jpg'
      ),
      card('Not a video', 'Playlist')
    ),
    shelf('Live performances', card('Free (Live)', 'Marwan Pablo • 1,204 views', 'UH2G9XqQE3Q')),
    {
      musicDescriptionShelfRenderer: {
        subheader: text('499,099,986 views'),
        description: text(
          'An Egyptian rapper.\n\nFrom Wikipedia (https://en.wikipedia.org/wiki/Marwan_...) under Creative Commons'
        ),
      },
    },
  ],
};

describe('YouTube Music artists', () => {
  it('reads the audience, songs, videos and the story', () => {
    expect(parseArtistPage(PAGE, 'UC9')).toEqual({
      channelId: 'UC9',
      name: 'Marwan Pablo',
      url: 'https://music.youtube.com/channel/UC9',
      monthlyAudience: 10_300_000,
      subscribers: 1_760_000,
      views: 499_099_986,
      description: 'An Egyptian rapper.',
      descriptionSource: 'Wikipedia',
      topSongs: [{ title: 'Shoft Kalam', playCount: 93_000_000 }],
      allSongs: { browseId: 'VLall', params: 'p' },
      videos: [
        {
          videoId: 'CCRxEbi75iE',
          title: 'Ghaba',
          artists: 'Marwan Pablo',
          views: 69_000_000,
          thumbnailUrl: 'https://i.ytimg.com/a.jpg',
        },
      ],
      live: [
        {
          videoId: 'UH2G9XqQE3Q',
          title: 'Free (Live)',
          artists: 'Marwan Pablo',
          views: 1204,
          thumbnailUrl: 'https://i.ytimg.com/vi/UH2G9XqQE3Q/mqdefault.jpg',
        },
      ],
      titles: ['Shoft Kalam', 'New One', 'آخر قطعة فنية'],
    });
  });

  it('invents nothing for an empty page', () => {
    expect(parseArtistPage({}, 'UC9')).toBeNull();
    const header = { musicImmersiveHeaderRenderer: { title: text('Somebody') } };
    expect(parseArtistPage({ header }, 'UC9')).toMatchObject({
      monthlyAudience: undefined,
      subscribers: undefined,
      views: undefined,
      description: undefined,
      videos: [],
    });
  });

  it('lists artists only, and the plays of a whole song list', () => {
    expect(
      parseArtistResults([row(['Marwan Pablo', 'Artist'], 'UC9'), row(['A list'], 'VL1')])
    ).toEqual([{ channelId: 'UC9', name: 'Marwan Pablo' }]);
    expect(parseSongPlays([row(['Ghaba', 'x', '48M plays']), row(['No count', 'x', ''])])).toEqual([
      { title: 'Ghaba', playCount: 48_000_000 },
    ]);
  });

  it('turns a video into a song that plays that very video', () => {
    const [video] = parseArtistPage(PAGE, 'UC9')!.videos;
    expect(videoAsTrack(video, { id: 'deezer:1', name: 'Marwan Pablo' })).toMatchObject({
      id: 'ytmusic:CCRxEbi75iE',
      providerIds: { ytmusic: 'CCRxEbi75iE' },
      artists: [{ id: 'deezer:1', name: 'Marwan Pablo' }],
    });
  });
});
