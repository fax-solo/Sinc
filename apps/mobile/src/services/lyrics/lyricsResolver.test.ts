import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack, TrackLyrics } from '@sinc/shared';
import type * as LrclibModule from '../providers/lrclib';
import { useLyricsSources } from './lyricsSources';
import { LYRICS_PROVIDER_ORDER, resolveLyrics } from './lyricsResolver';

const { lrclibGetLyrics } = vi.hoisted(() => ({ lrclibGetLyrics: vi.fn() }));

vi.mock('../providers/lrclib', async (importOriginal) => {
  const actual = await importOriginal<typeof LrclibModule>();
  return { ...actual, lrclib: { ...actual.lrclib, getLyrics: lrclibGetLyrics } };
});

const track: CanonicalTrack = {
  id: 'itunes:1',
  title: 'Yellow',
  artists: [{ id: 'a1', name: 'Coldplay', providerIds: {}, genres: [] }],
  durationMs: 266_000,
  providerIds: { itunes: '1' },
  explicit: false,
};

const synced: TrackLyrics = {
  trackId: track.id,
  provider: 'lrclib',
  synced: true,
  lines: [{ timeMs: 1000, text: 'Look at the stars' }],
};

const wordSynced: TrackLyrics = {
  trackId: track.id,
  provider: 'lrclib',
  synced: true,
  lines: [
    {
      timeMs: 1000,
      text: 'Look at',
      words: [
        { timeMs: 1000, endMs: 1300, text: 'Look ' },
        { timeMs: 1300, endMs: 1600, text: 'at' },
      ],
    },
  ],
};

const plain: TrackLyrics = {
  trackId: track.id,
  provider: 'lrclib',
  synced: false,
  lines: [],
  plain: 'Look at the stars',
};

function json(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function text(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(body),
    text: async () => body,
  };
}

function stubFetch(handler: (url: string) => unknown) {
  const fetchMock = vi.fn(async (url: string) => handler(url));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  lrclibGetLyrics.mockReset();
  useLyricsSources.setState({ amllEnabled: true, revision: 0 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveLyrics', () => {
  it('returns LRCLIB synced lyrics when no word-level source matches', async () => {
    lrclibGetLyrics.mockResolvedValue(synced);
    stubFetch(() => json({}));

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('lrclib');
    expect(result?.lines).toHaveLength(1);
  });

  it('prefers NetEase synced lyrics over LRCLIB plain text', async () => {
    lrclibGetLyrics.mockResolvedValue(plain);
    stubFetch((url) => {
      if (url.includes('music.163.com/api/search')) {
        return json({
          result: {
            songs: [{ id: 7, name: 'Yellow', artists: [{ name: 'Coldplay' }], duration: 266000 }],
          },
        });
      }
      if (url.includes('music.163.com/api/song/lyric')) {
        return json({
          lrc: {
            lyric:
              '[00:00.000]作词 : Chris Martin\n[00:10.000]Look at the stars\n[00:12.000]Look how they shine',
          },
        });
      }
      return json({}, 404);
    });

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('netease');
    expect(result?.synced).toBe(true);
    expect(result?.lines.map((line) => line.text)).toEqual([
      'Look at the stars',
      'Look how they shine',
    ]);
  });

  it('keeps LRCLIB plain text when NetEase has nothing', async () => {
    lrclibGetLyrics.mockResolvedValue(plain);
    const fetchMock = stubFetch((url) =>
      url.includes('music.163.com/api/search') ? json({ result: { songs: [] } }) : json({}, 404)
    );

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('lrclib');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('api.lyrics.ovh'))).toBe(
      false
    );
  });

  it('falls back to lyrics.ovh plain text when the others miss', async () => {
    lrclibGetLyrics.mockResolvedValue(null);
    stubFetch((url) => {
      if (url.includes('music.163.com/api/search')) return json({ result: { songs: [] } });
      if (url.includes('api.lyrics.ovh')) return json({ lyrics: 'Plain words from ovh' });
      return json({}, 404);
    });

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('lyrics.ovh');
    expect(result?.synced).toBe(false);
    expect(result?.plain).toBe('Plain words from ovh');
  });

  it('takes "not found" from lyrics.ovh as an answer, but not an outage', async () => {
    lrclibGetLyrics.mockRejectedValue(new Error('offline'));
    const only = (status: number) =>
      stubFetch((url) => {
        if (url.includes('api.lyrics.ovh')) return json({}, status);
        throw new Error('offline');
      });
    only(404);
    expect(await resolveLyrics(track)).toBeNull();
    only(503);
    await expect(resolveLyrics(track)).rejects.toThrow();
  });

  it('asks lyrics.ovh when LRCLIB answers with an empty result', async () => {
    const miss = { trackId: track.id, provider: 'none', synced: false, lines: [] };
    lrclibGetLyrics.mockResolvedValue(miss);
    stubFetch((url) => {
      if (url.includes('music.163.com/api/search')) return json({ result: { songs: [] } });
      if (url.includes('api.lyrics.ovh')) return json({ lyrics: 'Plain words from ovh' });
      return json({}, 404);
    });
    expect((await resolveLyrics(track))?.provider).toBe('lyrics.ovh');

    // With no source at all the miss itself is returned, so it can be cached.
    stubFetch(() => json({}, 404));
    expect(await resolveLyrics(track)).toEqual(miss);
  });

  it('reports an instrumental instead of the NetEase placeholder sentence', async () => {
    lrclibGetLyrics.mockResolvedValue(null);
    stubFetch((url) => {
      if (url.includes('music.163.com/api/search')) {
        return json({
          result: {
            songs: [{ id: 7, name: 'Yellow', artists: [{ name: 'Coldplay' }], duration: 266000 }],
          },
        });
      }
      if (url.includes('music.163.com/api/song/lyric')) {
        return json({ lrc: { lyric: '[00:00.000]作曲 : Someone\n[00:05.000]纯音乐，请欣赏' } });
      }
      return json({}, 404);
    });

    expect(await resolveLyrics(track)).toMatchObject({
      provider: 'netease',
      synced: false,
      lines: [],
      plain: 'Instrumental',
    });
  });

  it('throws when every provider is unreachable so no miss is cached', async () => {
    lrclibGetLyrics.mockRejectedValue(new Error('offline'));
    stubFetch(() => Promise.reject(new Error('offline')));

    await expect(resolveLyrics(track)).rejects.toThrow(/unreachable/i);
  });

  it('prefers genuine AMLL word timing over a line-synced LRCLIB hit', async () => {
    lrclibGetLyrics.mockResolvedValue(synced);
    const ttml =
      '<tt><body><div>' +
      '<p begin="100" end="104"><span begin="100" end="101">Hello </span><span begin="101" end="102">world</span></p>' +
      '<p begin="200" end="204"><span begin="200" end="201">Again</span><span begin="201" end="202">now</span></p>' +
      '</div></body></tt>';
    stubFetch((url) => {
      if (url.includes('raw.githubusercontent.com')) return text(ttml);
      return json({}, 404);
    });

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('amll-ttml-db');
    expect(result?.lines[0]?.words?.map((word) => word.text)).toEqual(['Hello ', 'world']);
    expect(result?.attribution?.provider).toBe('AMLL TTML DB');
  });

  it('keeps AMLL word timing and does not ask later providers', async () => {
    lrclibGetLyrics.mockResolvedValue(synced);
    const ttml =
      '<p begin="100" end="104"><span begin="100" end="101">Hello </span><span begin="101" end="102">world</span></p>' +
      '<p begin="200" end="204"><span begin="200" end="201">Again</span><span begin="201" end="202">now</span></p>';
    const fetchMock = stubFetch((url) => {
      if (url.includes('raw.githubusercontent.com')) return text(ttml);
      return json({}, 404);
    });

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('amll-ttml-db');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('music.163.com'))).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('api.lyrics.ovh'))).toBe(
      false
    );
  });

  it('keeps LRCLIB word timing and stops before AMLL', async () => {
    lrclibGetLyrics.mockResolvedValue(wordSynced);
    const fetchMock = stubFetch(() => json({}));

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('lrclib');
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('raw.githubusercontent.com'))
    ).toBe(false);
  });

  it('skips the AMLL lookup when the user disabled it', async () => {
    useLyricsSources.setState({ amllEnabled: false });
    lrclibGetLyrics.mockResolvedValue(synced);
    const fetchMock = stubFetch(() => json({}));

    await resolveLyrics(track);

    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('raw.githubusercontent.com'))
    ).toBe(false);
  });

  it('documents an explicit source priority with word-capable sources first after LRCLIB', () => {
    expect([...LYRICS_PROVIDER_ORDER]).toEqual([
      'lrclib',
      'amll-ttml-db',
      'spicy-lyrics',
      'netease',
      'lyrics.ovh',
    ]);
  });
});
