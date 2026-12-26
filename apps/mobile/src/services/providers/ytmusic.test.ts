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
  forgetMatch,
  forgetVisitorInMemory,
  isSameRecording,
  matchingSongs,
  NoDirectMatchError,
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

  it('asks for a new address when the audio server refuses the first', async () => {
    fetchJson
      .mockResolvedValueOnce(searchAnswer(row('v1', 'BIRDS OF A FEATHER', details)))
      .mockResolvedValueOnce(playable({ itag: 140, url: 'https://a/dead', mimeType: 'audio/mp4' }))
      .mockResolvedValueOnce(playable({ itag: 140, url: 'https://a/new', mimeType: 'audio/mp4' }));
    fetchText.mockRejectedValueOnce(new ProviderError('refused', 403, 'auth_required'));
    await expect(resolveDirect(wanted)).resolves.toMatchObject({ uri: 'https://a/new' });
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
