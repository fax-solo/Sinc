import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import type * as HttpModule from './http';

const { fetchJson, fetchText } = vi.hoisted(() => ({ fetchJson: vi.fn(), fetchText: vi.fn() }));
vi.mock('./http', async (original) => ({
  ...(await original<typeof HttpModule>()),
  providerFetchJson: fetchJson,
  providerFetchText: fetchText,
}));
vi.mock('../native', () => ({ nativeBridge: {} }));

import { ProviderError } from './http';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  DirectRefusedError,
  findVideoChoices,
  forgetMatch,
  forgetVisitorInMemory,
  isSameRecording,
  matchingSongs,
  NoDirectMatchError,
  channelVideosAmong,
  type ChannelVideo,
  isMusicClip,
  musicClipsAmong,
  officialVideosAmong,
  pictureOf,
  parseSongs,
  resetRefusals,
  resolveDirect,
  type SongCandidate,
  videoAsSong,
} from './ytmusic';

function track(artist: string, title: string, seconds: number, explicit = false): CanonicalTrack {
  return {
    id: 'deezer:1',
    title,
    artists: [{ id: 'a', name: artist, providerIds: {} }],
    durationMs: seconds * 1000,
    explicit,
    providerIds: {},
  } as unknown as CanonicalTrack;
}

function song(artists: string, title: string, seconds: number, extra = {}): SongCandidate {
  return {
    videoId: `${artists}-${title}`,
    artists,
    title,
    album: 'Album',
    durationSeconds: seconds,
    explicit: false,
    ...extra,
  };
}

function row(videoId: string, title: string, details: string[], explicit = false) {
  const column = (texts: string[]) => ({
    musicResponsiveListItemFlexColumnRenderer: { text: { runs: texts.map((text) => ({ text })) } },
  });
  return {
    musicResponsiveListItemRenderer: {
      playlistItemData: { videoId },
      flexColumns: [column([title]), column(details)],
      badges: explicit
        ? [{ musicInlineBadgeRenderer: { icon: { iconType: 'MUSIC_EXPLICIT_BADGE' } } }]
        : undefined,
    },
  };
}

const searchAnswer = (...rows: unknown[]) => ({
  responseContext: { visitorData: 'visitor' },
  contents: { deep: [{ list: rows }] },
});
const playable = (...formats: unknown[]) => ({
  playabilityStatus: { status: 'OK' },
  videoDetails: { lengthSeconds: '210' },
  streamingData: { adaptiveFormats: formats },
});

describe('parseSongs', () => {
  it('reads title, artists, album, length and explicitness', () => {
    const rows = [
      row('v1', 'One Dance', ['Drake', ', ', 'WizKid', ' • ', 'Views', ' • ', '2:54'], true),
      row('v2', 'Long Mix', ['Someone', ' • ', 'Set', ' • ', '1:02:03']),
      row('v3', 'No length', ['Someone', ' • ', 'Album']),
    ];
    expect(parseSongs(searchAnswer(...rows))).toEqual([
      {
        videoId: 'v1',
        title: 'One Dance',
        artists: 'Drake, WizKid',
        album: 'Views',
        durationSeconds: 174,
        explicit: true,
      },
      expect.objectContaining({ videoId: 'v2', durationSeconds: 3723 }),
    ]);
  });
});

describe('isSameRecording', () => {
  it.each([
    ['Kendrick Lamar', 'Not Like Us', 274, song('Kendrick Lamar', 'Not Like Us', 275)],
    ['Tyler, The Creator', 'See You Again', 180, song('Tyler, The Creator', 'See You Again', 181)],
    ['Bad Bunny', 'DtMF', 237, song('Bad Bunny', 'DTMF', 238)],
    ['Beyoncé', 'Halo', 261, song('Beyonce', 'Halo', 262)],
    [
      'Drake',
      'One Dance (feat. Wizkid & Kyla)',
      173,
      song('Drake, WizKid & Kyla', 'One Dance', 174),
    ],
    ['The Strokes', '50/50', 163, song('The Strokes', '50/50', 163)],
    ['Queen', 'Bohemian Rhapsody', 355, song('Queen', 'Bohemian Rhapsody (Remastered 2011)', 355)],
    ['عمرو دياب', 'Nour El Ain', 303, song('Amr Diab', 'Nour El Ain', 303)],
    ['Amr Diab', 'Nour El Ain', 303, song('Amr Diab', 'نور العين', 302)],
    ['Daft Punk', 'One More Time', 320, song('Daft Punk', 'One More Time (Radio Edit)', 321)],
    [
      'The Smashing Pumpkins',
      '1979 (Remastered 2012)',
      268,
      song('Smashing Pumpkins', '1979', 267),
    ],
  ])('accepts %s - %s', (artist, title, seconds, candidate) => {
    expect(isSameRecording(track(artist, title, seconds), candidate)).toBe(true);
  });

  it.each([
    ['a cover', 'Drake', 'One Dance', 173, song('Conor Maynard', 'One Dance', 173)],
    ['a karaoke', 'Drake', 'One Dance', 173, song('Drake Karaoke', 'One Dance', 173)],
    [
      'a karaoke album',
      'Drake',
      'One Dance',
      173,
      song('Drake', 'One Dance', 173, { album: 'Karaoke Hits' }),
    ],
    [
      'the music video cut',
      'Kendrick Lamar',
      'Not Like Us',
      274,
      song('Kendrick Lamar', 'Not Like Us', 354),
    ],
    ['a live version', 'Queen', 'Radio Ga Ga', 340, song('Queen', 'Radio Ga Ga (Live)', 341)],
    ['a sped up version', 'SZA', 'Kill Bill', 153, song('SZA', 'Kill Bill (Sped Up)', 153)],
    ['the original of a remix', 'SZA', 'Kill Bill (Remix)', 153, song('SZA', 'Kill Bill', 153)],
    [
      'a shorter radio edit',
      'Daft Punk',
      'One More Time',
      320,
      song('Daft Punk', 'One More Time (Radio Edit)', 317),
    ],
    [
      'a live take of a remaster',
      'Queen',
      'Radio Ga Ga (Remastered 2011)',
      340,
      song('Queen', 'Radio Ga Ga (Live)', 341),
    ],
    ['another song', 'SZA', 'Kill Bill', 153, song('SZA', 'Snooze', 153)],
    ['an unrelated romanised song', 'Amr Diab', 'Nour El Ain', 303, song('Amr Diab', 'حبيبي', 280)],
    ['another artist and title', 'Amr Diab', 'Nour El Ain', 303, song('شخص', 'نور', 303)],
    [
      'an artist only named in the title',
      'Drake',
      'One Dance',
      173,
      song('Hits', 'One Dance Drake', 173),
    ],
    ['a short clip', 'Drake', 'Intro', 30, song('Drake', 'Intro', 30)],
  ])('rejects %s', (_what, artist, title, seconds, candidate) => {
    expect(isSameRecording(track(artist, title, seconds), candidate)).toBe(false);
  });

  it('prefers the same explicitness, keeping the other as a second choice', () => {
    const clean = song('SZA', 'Kill Bill', 153);
    const explicit = song('SZA', 'Kill Bill', 153, { explicit: true });
    expect(matchingSongs(track('SZA', 'Kill Bill', 153, true), [clean, explicit])).toEqual([
      explicit,
      clean,
    ]);
  });
});

describe('resolveDirect', () => {
  beforeEach(() => {
    resetRefusals();
    storage.remove(STORAGE_KEYS.YT_MATCHES);
    fetchJson.mockReset();
    fetchText.mockReset().mockResolvedValue('');
  });
  const wanted = track('Billie Eilish', 'BIRDS OF A FEATHER', 210);
  const details = ['Billie Eilish', ' • ', 'HIT ME HARD AND SOFT', ' • ', '3:31'];

  it('answers with the plain AAC audio of the matching song', async () => {
    fetchJson
      .mockResolvedValueOnce(searchAnswer(row('v1', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(
        playable(
          { itag: 251, url: 'https://a/251', mimeType: 'audio/webm; codecs="opus"' },
          { itag: 140, url: 'https://a/drc', isDrc: true, mimeType: 'audio/mp4' },
          { itag: 140, url: 'https://a/dub', audioTrack: { audioIsDefault: false } },
          { itag: 140, url: 'https://a/140', mimeType: 'audio/mp4; codecs="mp4a.40.2"' }
        )
      );
    await expect(resolveDirect(wanted)).resolves.toMatchObject({
      uri: 'https://a/140',
      mimeType: 'audio/mp4',
    });
    const [, request] = fetchJson.mock.calls[1];
    expect(request.headers['X-Goog-Visitor-Id']).toBe('visitor');
    expect(JSON.parse(request.body)).toMatchObject({ videoId: 'v1' });
  });

  it('plays the exact recording of a playlist song without searching', async () => {
    const listed = { ...wanted, providerIds: { ytmusic: 'known' } };
    fetchJson.mockResolvedValueOnce(
      playable({ itag: 140, url: 'https://a/known', mimeType: 'audio/mp4' })
    );
    await expect(resolveDirect(listed)).resolves.toMatchObject({ uri: 'https://a/known' });
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchJson.mock.calls[0][1].body)).toMatchObject({ videoId: 'known' });
  });

  const found = () => searchAnswer(row('v1', 'BIRDS OF A FEATHER', details));
  const audio = (url: string) => playable({ itag: 140, url, mimeType: 'audio/mp4' });
  const bodies = () => fetchJson.mock.calls.map(([, request]) => JSON.parse(request.body));

  it('remembers the recording of a song, also after a restart', async () => {
    forgetVisitorInMemory();
    fetchJson.mockResolvedValueOnce(found()).mockResolvedValueOnce(audio('https://a/1'));
    await resolveDirect(wanted);
    forgetVisitorInMemory();
    fetchJson.mockReset().mockResolvedValueOnce(audio('https://a/2'));
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/2' });
    expect(bodies()).toEqual([expect.objectContaining({ videoId: 'v1' })]);

    forgetMatch(wanted.id);
    fetchJson
      .mockReset()
      .mockResolvedValueOnce(found())
      .mockResolvedValueOnce(audio('https://a/3'));
    await resolveDirect(wanted);
    expect(bodies()[0]).toHaveProperty('query');
  });

  it('searches again when the remembered recording is gone', async () => {
    fetchJson.mockResolvedValueOnce(found()).mockResolvedValueOnce(audio('https://a/1'));
    await resolveDirect(wanted);
    fetchJson
      .mockResolvedValueOnce({ playabilityStatus: { status: 'UNPLAYABLE' } })
      .mockResolvedValueOnce(searchAnswer(row('v2', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(audio('https://a/2'));
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/2' });
    expect(bodies().at(-1)).toMatchObject({ videoId: 'v2' });
  });

  it('gets a new visitor when the one from the last run is refused', async () => {
    forgetVisitorInMemory();
    fetchJson.mockResolvedValueOnce(found()).mockResolvedValueOnce(audio('https://a/1'));
    await resolveDirect(wanted);
    forgetVisitorInMemory();
    fetchJson
      .mockResolvedValueOnce({ playabilityStatus: { status: 'LOGIN_REQUIRED' } })
      .mockResolvedValueOnce(found())
      .mockResolvedValueOnce(audio('https://a/2'));
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/2' });
  });

  it('looks among videos only when asked, and only takes the same song', async () => {
    const video = (id: string, title: string, by: string, length: string) =>
      row(id, title, [by, ' • ', '12M views', ' • ', length]);
    const answers = () =>
      fetchJson
        .mockReset()
        .mockResolvedValueOnce(searchAnswer())
        .mockResolvedValueOnce(searchAnswer())
        .mockResolvedValueOnce(
          searchAnswer(
            video('live', 'Billie Eilish - BIRDS OF A FEATHER (Live)', 'Fan', '3:30'),
            video('long', 'Billie Eilish - BIRDS OF A FEATHER (Official Video)', 'VEVO', '3:52'),
            video('yes', 'Billie Eilish - BIRDS OF A FEATHER (Official Audio)', 'VEVO', '3:31')
          )
        )
        .mockResolvedValueOnce(audio('https://a/video'));
    answers();
    await expect(resolveDirect(wanted)).rejects.toBeInstanceOf(NoDirectMatchError);
    answers();
    await expect(resolveDirect(wanted, undefined, { videos: true })).resolves.toMatchObject({
      uri: 'https://a/video',
    });
    expect(bodies().at(-1)).toMatchObject({ videoId: 'yes' });
  });

  it('understands a video named song first, artist second', async () => {
    const swapped = row('v9', 'BIRDS OF A FEATHER - Billie Eilish (Lyrics)', [
      'Fan',
      ' • ',
      '9K views',
      ' • ',
      '3:30',
    ]);
    fetchJson
      .mockResolvedValueOnce(searchAnswer())
      .mockResolvedValueOnce(searchAnswer())
      .mockResolvedValueOnce(searchAnswer(swapped))
      .mockResolvedValueOnce(audio('https://a/video'));
    await expect(resolveDirect(wanted, undefined, { videos: true })).resolves.toMatchObject({
      uri: 'https://a/video',
    });
  });

  it('reads the song out of a video title', () => {
    expect(
      videoAsSong(song('VEVO', 'Drake - One Dance (Official Music Video)', 174))
    ).toMatchObject({ artists: 'Drake', title: 'One Dance', album: '' });
    expect(videoAsSong(song('Drake', 'One Dance [Lyrics]', 174))).toMatchObject({
      artists: 'Drake',
      title: 'One Dance',
    });
  });

  const refused = () => new ProviderError('refused', 403, 'auth_required');

  it('waits for a song the audio server refuses at first', async () => {
    vi.useFakeTimers();
    fetchJson
      .mockResolvedValueOnce(searchAnswer(row('v1', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(
        playable({ itag: 140, url: 'https://a/1', mimeType: 'audio/mp4', contentLength: '1000' })
      );
    for (let index = 0; index < 2; index += 1) fetchText.mockRejectedValueOnce(refused());
    const found = resolveDirect(wanted);
    await vi.advanceTimersByTimeAsync(1300);
    await expect(found).resolves.toMatchObject({ uri: 'https://a/1' });
    expect(fetchText.mock.calls[0]?.[1]).toMatchObject({ headers: { Range: 'bytes=500-501' } });
    vi.useRealTimers();
  });

  it('asks for a new address when waiting does not help', async () => {
    vi.useFakeTimers();
    fetchJson
      .mockResolvedValueOnce(searchAnswer(row('v1', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(playable({ itag: 140, url: 'https://a/dead', mimeType: 'audio/mp4' }))
      .mockResolvedValueOnce(playable({ itag: 140, url: 'https://a/new', mimeType: 'audio/mp4' }));
    for (let index = 0; index < 3; index += 1) fetchText.mockRejectedValueOnce(refused());
    const found = resolveDirect(wanted);
    await vi.runAllTimersAsync();
    await expect(found).resolves.toMatchObject({ uri: 'https://a/new' });
    vi.useRealTimers();
  });

  it('gives a refused song to the tool on the phone, quickly', async () => {
    vi.useFakeTimers();
    fetchText.mockRejectedValue(refused());
    fetchJson.mockImplementation(async (url: string) =>
      url.includes('/player')
        ? playable({ itag: 140, url: 'https://a/1', mimeType: 'audio/mp4' })
        : searchAnswer(row('v1', 'BIRDS OF A FEATHER', details))
    );
    const found = expect(resolveDirect(wanted)).rejects.toThrow('refused');
    await vi.advanceTimersByTimeAsync(2000);
    await found;
    vi.useRealTimers();
  });

  it('plays the official video instead in the browser', async () => {
    vi.useFakeTimers();
    fetchText.mockImplementation(async (url: string) => {
      if (url === 'https://a/song') throw refused();
      return '';
    });
    fetchJson.mockImplementation(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { videoId?: string; params?: string };
      if (url.includes('/player')) {
        const kind = body.videoId === 'video' ? 'video' : 'song';
        return playable({ itag: 140, url: `https://a/${kind}`, mimeType: 'audio/mp4' });
      }
      const id = body.params === 'EgWKAQIQAWoKEAkQChAFEAMQBA==' ? 'video' : 'song';
      return searchAnswer(row(id, 'BIRDS OF A FEATHER', details));
    });
    const found = resolveDirect(wanted, undefined, { videos: true });
    await vi.runAllTimersAsync();
    await expect(found).resolves.toMatchObject({ uri: 'https://a/video' });
    vi.useRealTimers();
  });

  it('stops waiting as soon as the song is skipped', async () => {
    fetchJson
      .mockResolvedValueOnce(searchAnswer(row('v1', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(playable({ itag: 140, url: 'https://a/1', mimeType: 'audio/mp4' }));
    fetchText.mockRejectedValue(refused());
    const skip = new AbortController();
    const found = expect(resolveDirect(wanted, skip.signal)).rejects.toBeDefined();
    await vi.waitFor(() => expect(fetchText).toHaveBeenCalled());
    skip.abort();
    await found;
    expect(fetchText.mock.calls.length).toBeLessThan(3);
  });

  it('keeps an address whose check merely timed out', async () => {
    fetchJson
      .mockResolvedValueOnce(searchAnswer(row('v1', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(playable({ itag: 140, url: 'https://a/1', mimeType: 'audio/mp4' }));
    fetchText.mockRejectedValueOnce(new ProviderError('slow', 0, 'network'));
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/1' });
  });

  it('tries the next match when the first cannot be played', async () => {
    fetchJson
      .mockResolvedValueOnce(
        searchAnswer(
          row('v1', 'BIRDS OF A FEATHER', details),
          row('v2', 'BIRDS OF A FEATHER', details)
        )
      )
      .mockResolvedValueOnce({ playabilityStatus: { status: 'UNPLAYABLE' } })
      .mockResolvedValueOnce(playable({ itag: 251, url: 'https://a/2', mimeType: 'audio/webm' }));
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/2' });
  });

  it('searches once more with the words swapped, then reports a miss instead of guessing', async () => {
    fetchJson.mockResolvedValue(
      searchAnswer(row('v1', 'BIRDS OF A FEATHER', ['Cover Band', ' • ', 'Hits', ' • ', '3:30']))
    );
    await expect(resolveDirect(wanted)).rejects.toBeInstanceOf(NoDirectMatchError);
    const queries = fetchJson.mock.calls.map(([, request]) => JSON.parse(request.body).query);
    expect(queries).toEqual([
      'Billie Eilish BIRDS OF A FEATHER',
      'BIRDS OF A FEATHER Billie Eilish',
    ]);
  });

  it('stops asking at once when YouTube blocks the network', async () => {
    vi.useFakeTimers();
    fetchJson.mockRejectedValue(new ProviderError('blocked', 403, 'auth_required'));
    await expect(resolveDirect(wanted)).rejects.toBeInstanceOf(DirectRefusedError);
    await expect(resolveDirect(wanted)).rejects.toBeInstanceOf(DirectRefusedError);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15 * 60 * 1000 + 1);
    await expect(resolveDirect(wanted)).rejects.toBeInstanceOf(DirectRefusedError);
    expect(fetchJson).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('leaves YouTube alone for a while after repeated refusals', async () => {
    vi.useFakeTimers();
    fetchJson.mockImplementation(async (url: string) =>
      url.includes('/player')
        ? { playabilityStatus: { status: 'LOGIN_REQUIRED' } }
        : searchAnswer(row('v1', 'BIRDS OF A FEATHER', details))
    );
    for (let i = 0; i < 4; i += 1) {
      await expect(resolveDirect(wanted)).rejects.toBeInstanceOf(DirectRefusedError);
    }
    expect(fetchJson).toHaveBeenCalledTimes(6);
    vi.advanceTimersByTime(15 * 60 * 1000 + 1);
    fetchJson.mockImplementation(async (url: string) =>
      url.includes('/player')
        ? playable({ itag: 140, url: 'https://a/140', mimeType: 'audio/mp4' })
        : searchAnswer(row('v1', 'BIRDS OF A FEATHER', details))
    );
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/140' });
    vi.useRealTimers();
  });
});

describe('officialVideosAmong', () => {
  it('puts the filmed video before one that is exactly as long as the song', () => {
    const song = { ...levitating, durationMs: 201_000 };
    const text = { ...video('Dua Lipa', 'Levitating'), videoId: 'text', durationSeconds: 202 };
    const film = { ...text, videoId: 'film', durationSeconds: 281 };
    expect(officialVideosAmong(song, [text, film])).toEqual(['film', 'text']);
    expect(officialVideosAmong(song, [text])).toEqual(['text']);
  });

  const video = (artists: string, title: string, seconds = 231, extra = {}) =>
    song(artists, title, seconds, { official: true, album: '1.1B views', ...extra });
  const levitating = track('Dua Lipa', 'Levitating', 203);

  it('takes the official video, whatever its length', () => {
    const videos = [
      video('Dua Lipa', 'New Rules'),
      video('Dua Lipa', 'Levitating (feat. DaBaby)', 290),
    ];
    expect(officialVideosAmong(levitating, videos)).toEqual(['Dua Lipa-Levitating (feat. DaBaby)']);
  });

  it('uses the same video for a remaster', () => {
    const videos = [video('Queen', 'Bohemian Rhapsody', 360)];
    for (const label of [' (Remastered 2011)', ' - 2011 Remaster', ' - Remastered 2011']) {
      const song = track('Queen', `Bohemian Rhapsody${label}`, 354);
      expect(officialVideosAmong(song, videos)).toEqual(['Queen-Bohemian Rhapsody']);
    }
  });

  it('reads titles that name the artist and the kind of video', () => {
    const title = 'Dua Lipa - Levitating (Official Music Video)';
    expect(officialVideosAmong(levitating, [video('Dua Lipa', title)])).toEqual([
      `Dua Lipa-${title}`,
    ]);
  });

  it('takes no upload by others, other song, lyric video or film', () => {
    const videos = [
      video('Dua Lipa', 'Levitating', 231, { official: undefined }),
      video('The Moonies', 'Levitating'),
      video('IMY2', 'Dua Lipa - Levitating'),
      video('Dua Lipa', 'Levitating (Lyric Video)'),
      video('Dua Lipa', 'Levitating (Official Audio)'),
      video('Dua Lipa', 'Levitating', 3600),
    ];
    for (const entry of videos) expect(officialVideosAmong(levitating, [entry])).toEqual([]);
  });

  it("prefers the exact recording, and uses the song's video for its other versions", () => {
    const videos = [video('Dua Lipa', 'Levitating (Remix)'), video('Dua Lipa', 'Levitating')];
    const slowed = track('Dua Lipa', 'Levitating - Slowed', 240);
    expect(officialVideosAmong(levitating, videos)[0]).toBe('Dua Lipa-Levitating');
    expect(officialVideosAmong(slowed, videos)).toHaveLength(2);
  });

  it('knows an official video by the mark YouTube gives it', () => {
    const marked = (type: string) => {
      const plain = row('id', 'Levitating', ['Dua Lipa', ' • ', '1.1B views', ' • ', '3:51']);
      const watchEndpoint = {
        watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: type } },
      };
      const musicPlayButtonRenderer = { playNavigationEndpoint: { watchEndpoint } };
      Object.assign(plain.musicResponsiveListItemRenderer, {
        overlay: { musicItemThumbnailOverlayRenderer: { content: { musicPlayButtonRenderer } } },
      });
      return parseSongs(searchAnswer(plain))[0]?.official;
    };
    expect(marked('MUSIC_VIDEO_TYPE_OMV')).toBe(true);
    expect(marked('MUSIC_VIDEO_TYPE_UGC')).toBeUndefined();
  });
});

describe('channelVideosAmong', () => {
  const upload = (title: string, channel: string, artistChannel = true): ChannelVideo => ({
    videoId: title,
    title,
    channel,
    artistChannel,
    durationSeconds: 240,
  });

  it("takes the official video first, then live ones, from the artist's channel only", () => {
    const luther = track('Kendrick Lamar', 'luther', 178);
    const videos = [
      upload('Kendrick Lamar - luther (Official Audio)', 'Kendrick Lamar'),
      upload('Kendrick Lamar, SZA - luther (Live)', 'Kendrick Lamar'),
      upload('Kendrick Lamar - luther (Official Music Video)', 'raazuh', false),
      upload('Kendrick Lamar - Not Like Us', 'Kendrick Lamar'),
      upload('Kendrick Lamar, SZA - luther (Official Video)', 'Kendrick Lamar'),
    ];
    expect(channelVideosAmong(luther, videos)).toEqual([
      'Kendrick Lamar, SZA - luther (Official Video)',
      'Kendrick Lamar, SZA - luther (Live)',
    ]);
  });

  it('reads a channel named in two alphabets', () => {
    const wanted = track('Wegz', 'ElBakht', 207);
    expect(channelVideosAmong(wanted, [upload('Wegz - ElBakht', 'Wegz - ويجز')])).toHaveLength(1);
  });
});

describe('music clips', () => {
  // As YouTube really has them; YouTube Music marks all of these as official.
  const killBill = track('SZA', 'Kill Bill', 153);
  const goosebumps = track('Travis Scott', 'goosebumps', 243);
  const levitating = track('Dua Lipa', 'Levitating (feat. DaBaby)', 203);

  it.each([
    [killBill, 'SZA - Kill Bill (Lyrics) ft. Doja Cat', '7clouds Rock', 176],
    [killBill, 'SZA - Kill Bill (Behind The Scenes)', 'SZA', 199],
    [killBill, 'SZA - Kill Bill', 'Unique Sound', 156],
    [goosebumps, 'Travis Scott - Goosebumps ft. Kendrick Lamar (8D AUDIO)', '8D TUNES', 246],
    [goosebumps, 'Goosebumps (Remix - Official Visualizer)', 'TravisScottVEVO', 163],
    [goosebumps, 'Goosebumps', 'Travis Scott - Topic', 244],
    [levitating, 'Dua Lipa - ‘Levitating’ on SNL', 'Dua Lipa', 222],
  ])('turns away %#: %s', (song, title, author, seconds) => {
    expect(isMusicClip(song, { title, author, seconds })).toBe(false);
  });

  it.each([
    [killBill, 'SZA - Kill Bill (Official Video)', 'SZAVEVO', 276],
    [
      track('Lewis Capaldi', 'Someone You Loved', 182),
      'Someone You Loved',
      'LewisCapaldiVEVO',
      185,
    ],
    [track('Cairokee', 'Kan Lak Maaya', 250), 'Cairokee - Kan Lak Ma’aya', 'CairokeeOfficial', 225],
    [
      track('Amr Diab', 'Tamally Maak', 270),
      '@AmrDiab - Tamally Maak | Official Music Video - HD Version | عمرو دياب',
      'Mazzika - مزيكا',
      260,
    ],
  ])('takes %#: %s', (song, title, author, seconds) => {
    expect(isMusicClip(song, { title, author, seconds })).toBe(true);
  });

  it('knows a drawn cover by its length and its stillness', () => {
    const facts = { title: 'Drake - NOKIA', author: 'Drake', seconds: 241 };
    const nokia = track('Drake', 'NOKIA', 241);
    expect(isMusicClip(nokia, { ...facts, nearlyStill: true })).toBe(false);
    expect(isMusicClip(nokia, { ...facts, nearlyStill: false })).toBe(true);
    expect(isMusicClip(nokia, { ...facts, seconds: 265, nearlyStill: true })).toBe(true);
  });

  it('believes the text below a video whose title says nothing', () => {
    const song = track('Sherine', 'Hobbo Ganna', 290);
    const facts = { title: 'Sherine - Hobbo Ganna', author: 'Sherine', seconds: 304 };
    const takes = (about: string, more = {}) => isMusicClip(song, { ...facts, about, ...more });
    expect(takes('The official "Hobbo Ganna" lyric video is now out.', { moving: true })).toBe(
      false
    );
    expect(takes('Music video by Sherine performing Hobbo Ganna.')).toBe(true);
    expect(takes('Lyrics: somebody\nDirected by somebody')).toBe(true);
    expect(takes('كلمات: فلان\nإخراج: فلان')).toBe(true);
    // Nothing says what it is: only a film of its own length counts.
    expect(takes('Listen everywhere')).toBe(false);
    expect(takes('Listen everywhere', { moving: true })).toBe(true);
    expect(takes('Listen everywhere', { moving: true, seconds: 290 })).toBe(false);
    const labelled = { title: 'Sherine - Hobbo Ganna (Official Video)' };
    expect(takes('Watch the lyric video too', labelled)).toBe(true);
    expect(takes('Music video by Sherine performing it (Lyric Video).', labelled)).toBe(false);
  });

  it.each(['شيرين - حبه جنة (كلمات)', 'Hobbo Ganna مترجمة', 'Hobbo Ganna (Lyrical Video)'])(
    'takes no video with its text in it: %s',
    (title) => {
      const song = track('Sherine', 'Hobbo Ganna', 290);
      expect(isMusicClip(song, { title, author: 'Sherine', seconds: 304 })).toBe(false);
    }
  );

  it('puts the labelled video of this very song first', () => {
    const upload = (videoId: string, title: string): ChannelVideo => ({
      videoId,
      title,
      channel: 'Dua Lipa',
      artistChannel: true,
      durationSeconds: 230,
    });
    const snl = song('Dua Lipa', 'Levitating', 222, { videoId: 'snl', official: true });
    const uploads = [
      upload('snl', 'Dua Lipa - ‘Levitating’ on SNL'),
      upload('remix', 'Dua Lipa - Levitating [The Blessed Madonna Remix] (Official Video)'),
      upload('mv', 'Dua Lipa - Levitating Featuring DaBaby (Official Music Video)'),
    ];
    const found = musicClipsAmong(levitating, [snl], uploads);
    expect(found[0]).toBe('mv');
    expect(found).not.toContain('snl');
    const symphony = { ...upload('duet', 'Ed Sheeran - Perfect Symphony (Official Music Video)') };
    expect(
      musicClipsAmong(
        track('Ed Sheeran', 'Perfect', 263),
        [],
        [{ ...symphony, channel: 'Ed Sheeran' }]
      )
    ).toEqual([]);
  });
});

describe('findVideoChoices', () => {
  const upload = (videoId: string, title: string, length: string, official = false) => ({
    videoRenderer: {
      videoId,
      title: { runs: [{ text: title }] },
      ownerText: { runs: [{ text: official ? 'Kendrick Lamar' : 'Fan' }] },
      ownerBadges: official
        ? [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' } }]
        : [],
      lengthText: { simpleText: length },
    },
  });
  const wanted = track('Kendrick Lamar', 'luther', 178);

  it('offers the official one first, live ones too, and no talk or text', async () => {
    resetRefusals();
    const uploads = [
      upload('fan', 'Kendrick Lamar - luther', '3:00'),
      upload('talk', 'luther REACTION', '3:00'),
      upload('text', 'Kendrick Lamar - luther (Lyrics)', '3:00'),
      upload('film', 'The making of luther', '50:00'),
      upload('else', 'Kendrick Lamar - Not Like Us', '4:00'),
      upload('live', 'Kendrick Lamar - luther (Live)', '3:10', true),
      upload('mv', 'Kendrick Lamar - luther (Official Video)', '3:10', true),
    ];
    fetchJson.mockResolvedValue({ contents: uploads });
    const found = await findVideoChoices(wanted);
    expect(found?.map(({ video, kind }) => [video, kind])).toEqual([
      ['mv', 'official'],
      ['live', 'live'],
      ['fan', 'other'],
    ]);
  });

  it('says so when nobody answers', async () => {
    resetRefusals();
    fetchJson.mockRejectedValue(new Error('offline'));
    expect(await findVideoChoices(wanted)).toBeNull();
  });
});

describe('pictureOf', () => {
  const answer = (averageBitrate: number) => {
    resetRefusals();
    fetchJson.mockImplementation(async (url: string) =>
      url.includes('/player')
        ? playable({ itag: 136, url: 'https://v/136', averageBitrate })
        : searchAnswer()
    );
  };

  it('shows no upload whose picture never moves', async () => {
    answer(30_000);
    expect(await pictureOf('still')).toBeNull();
    answer(900_000);
    expect((await pictureOf('moving'))?.url).toBe('https://v/136');
  });

  it('gives the lines asked for, or the nearest there are', async () => {
    resetRefusals();
    const response = playable({ itag: 136, url: 'https://v/136', averageBitrate: 900_000 });
    response.streamingData.adaptiveFormats.push(
      { itag: 137, url: 'https://v/137', averageBitrate: 2_000_000 },
      { itag: 135, url: 'https://v/135', averageBitrate: 400_000 }
    );
    fetchJson.mockImplementation(async (url: string) =>
      url.includes('/player') ? response : searchAnswer()
    );
    const url = async (lines: 480 | 720 | 1080) =>
      (await pictureOf('moving', undefined, { lines }))?.url;
    expect(await url(1080)).toBe('https://v/137');
    expect(await url(720)).toBe('https://v/136');
    expect(await url(480)).toBe('https://v/135');
    response.streamingData.adaptiveFormats.splice(1, 1);
    expect(await url(1080)).not.toBe('https://v/137');
  });

  it('waits for a video that is not ready, with the same address', async () => {
    vi.useFakeTimers();
    answer(900_000);
    const refused = new ProviderError('refused', 403, 'auth_required');
    fetchText.mockReset().mockRejectedValue(refused);
    const quick = expect(pictureOf('cold')).rejects.toThrow('yet');
    await vi.runAllTimersAsync();
    await quick;
    expect(fetchText).toHaveBeenCalledTimes(2);
    fetchJson.mockClear();
    fetchText.mockReset().mockResolvedValue('');
    for (let index = 0; index < 4; index += 1) fetchText.mockRejectedValueOnce(refused);
    const patient = pictureOf('cold', undefined, { patience: 'patient' });
    await vi.runAllTimersAsync();
    expect(await patient).not.toBeNull();
    expect(fetchText).toHaveBeenCalledTimes(5);
    // Known from a moment ago: nobody has to be asked again.
    expect(fetchJson).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('shows a still or short video to somebody who asked for that one', async () => {
    answer(30_000);
    expect(await pictureOf('still', undefined, { any: true })).not.toBeNull();
  });

  it('does not take an age limit for a refusal', async () => {
    answer(900_000);
    const usual = fetchJson.getMockImplementation();
    fetchJson.mockImplementation(async (url: string) =>
      url.includes('/player')
        ? { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' } }
        : searchAnswer()
    );
    for (let index = 0; index < 4; index += 1) expect(await pictureOf('adult')).toBeNull();
    if (usual) fetchJson.mockImplementation(usual);
    expect(await pictureOf('moving')).not.toBeNull();
  });
});
