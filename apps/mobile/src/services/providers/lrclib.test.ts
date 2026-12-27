import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { LyricsUnreachableError, lrclib } from './lrclib';
import { resetAllRateLimiters } from './rateLimit';

type FetchMock = ReturnType<typeof vi.fn>;

function respond(item: unknown) {
  return makeJson(item);
}

function makeJson(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (status >= 400) throw new Error(`HTTP ${status}`);
      return body;
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function track(): CanonicalTrack {
  return {
    id: 'itunes:1',
    title: 'Neon Sky (feat. Bird)',
    artists: [
      { id: 'a1', name: 'Luna', providerIds: {}, genres: [] },
      { id: 'a2', name: 'Kai', providerIds: {}, genres: [] },
    ],
    durationMs: 214_000,
    artworkUrl: undefined,
    providerIds: { itunes: '1' },
    explicit: false,
  };
}

describe('lrclib ladder', () => {
  let fetchMock: FetchMock;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    resetAllRateLimiters();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns a synced hit from the first search without extra steps', async () => {
    fetchMock.mockResolvedValueOnce(
      respond([
        {
          trackName: 'Neon Sky',
          artistName: 'Luna',
          duration: 214,
          syncedLyrics: '[01:00.00]hi',
          language: 'en',
        },
      ])
    );
    const lyrics = await lrclib.getLyrics('t1', track());
    expect(lyrics.synced).toBe(true);
    expect(lyrics.lines[0]?.text).toBe('hi');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('takes the timing that most versions of the same length share', async () => {
    const version = (start: number, duration = 214) => ({
      trackName: 'Neon Sky',
      artistName: 'Luna',
      duration,
      syncedLyrics: ['one', 'two', 'three', 'four']
        .map((text, index) => `[00:${String(start + index * 5).padStart(2, '0')}.00]${text}`)
        .join('\n'),
    });
    fetchMock.mockResolvedValueOnce(
      respond([version(13), version(10), version(10), version(20, 229), version(20, 229)])
    );
    const lyrics = await lrclib.getLyrics('t1', track());
    expect(lyrics.lines[0]?.timeMs).toBe(10_000);
  });

  it('searches without the qualifiers when the raw title misses', async () => {
    fetchMock.mockResolvedValueOnce(respond([])).mockResolvedValueOnce(
      respond([
        {
          trackName: 'Neon Sky',
          artistName: 'Luna, Kai',
          syncedLyrics: '[00:10.00]hi',
          duration: 214,
        },
      ])
    );
    const lyrics = await lrclib.getLyrics('t1', track());
    expect(lyrics.synced).toBe(true);
    const url = String(fetchMock.mock.calls[1]?.[0]);
    expect(url).toContain('track_name=Neon%20Sky&artist_name=Luna');
    expect(url).not.toContain('Kai');
  });

  it('uses the full-text search last', async () => {
    fetchMock
      .mockResolvedValueOnce(respond([]))
      .mockResolvedValueOnce(respond([]))
      .mockResolvedValueOnce(makeJson({ message: 'not found' }, 404))
      .mockResolvedValueOnce(
        respond([{ trackName: 'Neon Sky', artistName: 'Luna', plainLyrics: 'found it' }])
      );
    const lyrics = await lrclib.getLyrics('t1', track());
    expect(lyrics.plain).toBe('found it');
    expect(String(fetchMock.mock.calls[3]?.[0])).toContain('/api/search?q=');
  });

  it('keeps looking for timed lyrics when it only has the words', async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond([{ trackName: 'Neon Sky', artistName: 'Luna', plainLyrics: 'words' }])
      )
      .mockResolvedValueOnce(
        respond([
          {
            trackName: 'Neon Sky',
            artistName: 'Luna',
            duration: 214,
            syncedLyrics: '[00:10.00]hi',
          },
        ])
      );
    expect((await lrclib.getLyrics('t1', track())).synced).toBe(true);
  });

  it('gives up at once when the network is down', async () => {
    fetchMock.mockRejectedValue(new Error('timeout'));
    await expect(lrclib.getLyrics('t1', track())).rejects.toBeInstanceOf(LyricsUnreachableError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks again after a refusal', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(makeJson({}, 429)).mockResolvedValueOnce(
        respond([
          {
            trackName: 'Neon Sky',
            artistName: 'Luna',
            duration: 214,
            syncedLyrics: '[00:10.00]hi',
          },
        ])
      );
      const pending = lrclib.getLyrics('t1', track());
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await pending).synced).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a miss when every search came back empty', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/api/get') ? makeJson({}, 404) : respond([])
    );
    expect((await lrclib.getLyrics('t1', track())).provider).toBe('none');
  });

  it('accepts Arabic titles spelled with the opposite twin letters', async () => {
    // The catalog spells 'المرشدى' with alef maqsura; LRCLIB's entry spells
    // 'المرشدي' with yeh. They are the SAME song — before the fold this
    // scored under the bar and the ladder reported an authoritative miss.
    const arTrack: CanonicalTrack = {
      ...track(),
      title: 'الولا حمو جه',
      artists: [{ id: 'a1', name: 'حمو المرشدى', providerIds: {}, genres: [] }],
      durationMs: 203_000,
    };
    fetchMock.mockResolvedValue(
      respond([
        {
          trackName: 'الولا حمو جه',
          artistName: 'حمو المرشدي',
          plainLyrics: 'كلمات',
          duration: 203,
        },
      ])
    );
    const lyrics = await lrclib.getLyrics('t1', arTrack);
    expect(lyrics.provider).toBe('lrclib');
    expect(lyrics.plain).toBe('كلمات');
  });
});
