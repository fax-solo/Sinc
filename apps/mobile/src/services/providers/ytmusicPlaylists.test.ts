import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ask } = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock('./ytmusic', () => ({ askYouTubeMusic: ask }));

import { parsePlaylists, parsePlaylistTracks, ytmusicPlaylists } from './ytmusicPlaylists';

type Run = string | { text: string; id: string };
const runs = (parts: Run[]) => ({
  runs: parts.map((part) =>
    typeof part === 'string'
      ? { text: part }
      : { text: part.text, navigationEndpoint: { browseEndpoint: { browseId: part.id } } }
  ),
});
const column = (parts: Run[]) => ({
  musicResponsiveListItemFlexColumnRenderer: { text: runs(parts) },
});
const pictures = {
  musicThumbnailRenderer: {
    thumbnail: {
      thumbnails: [
        { url: 'small', width: 192 },
        { url: 'medium', width: 576 },
        { url: 'large', width: 1200 },
      ],
    },
  },
};

function playlistRow(browseId: string, name: string, details: Run[]) {
  return {
    musicResponsiveListItemRenderer: {
      navigationEndpoint: { browseEndpoint: { browseId } },
      thumbnail: pictures,
      flexColumns: [column([name]), column(details)],
    },
  };
}

function songRow(
  videoId: string | null,
  title: string,
  artists: Run[],
  length: string,
  album = ''
) {
  return {
    musicResponsiveListItemRenderer: {
      ...(videoId ? { playlistItemData: { videoId } } : {}),
      thumbnail: pictures,
      flexColumns: [column([title]), column(artists), column(album ? [album] : [])],
      fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: runs([length]) } }],
    },
  };
}

const more = (token: string) => ({
  continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token } } },
});

describe('parsePlaylists', () => {
  it('reads owner, views, song count and picture', () => {
    const [popular, official] = parsePlaylists([
      playlistRow('VLPL1', 'RapCaviar', [
        { text: 'TopSongs: Spotify', id: 'UC1' },
        ' • ',
        '8.6M views',
      ]),
      playlistRow('VLRD2', 'Beast Mode Hip-Hop', ['YouTube Music', ' • ', '134 songs']),
    ]);
    expect(popular).toMatchObject({
      id: 'ytmusic:PL1',
      name: 'RapCaviar',
      artworkUrl: 'medium',
      owner: { name: 'TopSongs: Spotify' },
      trackCount: 0,
      viewCount: 8_600_000,
      providerIds: { ytmusic: 'PL1' },
    });
    expect(official).toMatchObject({ trackCount: 134, owner: { name: 'YouTube Music' } });
    expect(official).not.toHaveProperty('viewCount');
  });

  it('leaves out podcasts and albums', () => {
    expect(
      parsePlaylists([
        playlistRow('MPSPPL1', 'Rap Caviar Playlist', ['Jack Love']),
        playlistRow('MPREb_1', 'AM', ['Arctic Monkeys']),
      ])
    ).toEqual([]);
  });
});

describe('parsePlaylistTracks', () => {
  it('reads songs with every artist, length and recording', () => {
    const [song] = parsePlaylistTracks(
      songRow(
        'CanCZktm0TQ',
        'Tobey (Official Music Video)',
        [
          { text: 'Eminem', id: 'UC1' },
          ', ',
          { text: 'Big Sean', id: 'UC2' },
          ' & ',
          { text: 'BabyTron', id: 'UC3' },
        ],
        '1:05:13'
      )
    );
    expect(song).toMatchObject({
      id: 'ytmusic:CanCZktm0TQ',
      title: 'Tobey',
      durationMs: 3_913_000,
      providerIds: { ytmusic: 'CanCZktm0TQ' },
    });
    expect(song?.artists.map((artist) => artist.name)).toEqual(['Eminem', 'Big Sean', 'BabyTron']);
  });

  it('asks for a cover large enough for the player', () => {
    const row = songRow('a', 'A', ['X'], '3:00');
    row.musicResponsiveListItemRenderer.thumbnail = {
      musicThumbnailRenderer: {
        thumbnail: { thumbnails: [{ url: 'https://p/abc=w120-h120-l90-rj', width: 120 }] },
      },
    };
    expect(parsePlaylistTracks(row)[0]?.artworkUrl).toBe('https://p/abc=w544-h544-l90-rj');
  });

  it('keeps titles whose brackets matter, and skips removed videos', () => {
    const songs = parsePlaylistTracks([
      songRow('a', 'IDGAF (feat. Yeat)', ['Drake'], '4:21'),
      songRow('b', 'Think U The Shit (Fart) [Official Video]', ['Ice Spice'], '2:25'),
      songRow('c', 'Timeless (Live)', ['The Weeknd'], '4:17'),
      songRow(null, 'Deleted video', ['Someone'], '3:00'),
    ]);
    expect(songs.map((song) => song.title)).toEqual([
      'IDGAF (feat. Yeat)',
      'Think U The Shit (Fart)',
      'Timeless (Live)',
    ]);
  });
});

describe('lookup', () => {
  beforeEach(() => ask.mockReset());
  const header = {
    musicResponsiveHeaderRenderer: {
      title: runs(['phonk 2026']),
      facepile: { avatarStackViewModel: { text: { content: 'OFFRIP' } } },
      secondSubtitle: runs(['112K views', ' • ', '3 tracks']),
      thumbnail: pictures,
    },
  };

  it('follows long playlists to the end and drops repeated songs', async () => {
    ask
      .mockResolvedValueOnce({
        responseContext: { visitorData: 'me' },
        contents: [header, songRow('a', 'A', ['X'], '3:00'), more('next')],
      })
      .mockResolvedValueOnce([songRow('a', 'A', ['X'], '3:00'), songRow('b', 'B', ['X'], '3:00')]);
    const { playlist, tracks } = await ytmusicPlaylists.lookup('PL1');
    expect(tracks.map((song) => song.title)).toEqual(['A', 'B']);
    expect(playlist).toMatchObject({
      name: 'phonk 2026',
      owner: { name: 'OFFRIP' },
      trackCount: 2,
      viewCount: 112_000,
    });
    expect(ask.mock.calls).toEqual([
      ['browse', { browseId: 'VLPL1' }],
      ['browse', { continuation: 'next' }, { visitor: 'me' }],
    ]);
  });

  it('keeps the songs it has when a later page fails, and stops after five pages', async () => {
    ask.mockResolvedValueOnce([header, songRow('a', 'A', ['X'], '3:00'), more('next')]);
    ask.mockRejectedValueOnce(new Error('offline'));
    expect((await ytmusicPlaylists.lookup('PL1')).tracks).toHaveLength(1);

    ask.mockReset();
    ask.mockResolvedValue([header, more('again')]);
    await ytmusicPlaylists.lookup('PL1');
    expect(ask).toHaveBeenCalledTimes(5);
  });
});
