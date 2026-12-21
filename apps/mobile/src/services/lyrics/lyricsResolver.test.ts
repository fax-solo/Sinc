import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack, TrackLyrics } from '@sinc/shared';
import type * as LrclibModule from '../providers/lrclib';
import { resolveLyrics } from './lyricsResolver';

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

function stubFetch(handler: (url: string) => unknown) {
  const fetchMock = vi.fn(async (url: string) => handler(url));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  lrclibGetLyrics.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveLyrics', () => {
  it('returns LRCLIB synced lyrics without touching the network', async () => {
    lrclibGetLyrics.mockResolvedValue(synced);
    const fetchMock = stubFetch(() => json({}));

    const result = await resolveLyrics(track);

    expect(result?.provider).toBe('lrclib');
    expect(fetchMock).not.toHaveBeenCalled();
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

  it('throws when every provider is unreachable so no miss is cached', async () => {
    lrclibGetLyrics.mockRejectedValue(new Error('offline'));
    stubFetch(() => Promise.reject(new Error('offline')));

    await expect(resolveLyrics(track)).rejects.toThrow(/unreachable/i);
  });
});
