import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { useLyricsSources } from '../lyrics/lyricsSources';
import { fetchSpicyLyrics, parseSpicyBody, resetSpicyRateLimit, spicyTrackId } from './spicyLyrics';

function track(overrides: Partial<CanonicalTrack> = {}): CanonicalTrack {
  return {
    id: 'itunes:1',
    title: 'Neon Sky',
    artists: [{ id: 'a1', name: 'Luna', providerIds: {}, genres: [] }],
    durationMs: 200_000,
    providerIds: { itunes: '111' },
    explicit: false,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const syllableBody = {
  Type: 'Syllable',
  source: 'spicy_lyrics',
  StartTime: 1,
  EndTime: 3,
  UploadAttribution: {
    Uploader: { username: 'spikerko', url: 'https://spicylyrics.org/uid/1' },
    Maker: { username: 'gc', url: 'https://spicylyrics.org/uid/2' },
  },
  Content: [
    {
      OppositeAligned: true,
      Lead: {
        StartTime: 1,
        EndTime: 3,
        TranslatedText: 'こんにちは世界',
        TransliteratedText: 'haro warudo',
        Syllables: [
          { Text: 'Hel', StartTime: 1, EndTime: 1.5, IsPartOfWord: true },
          { Text: 'lo', StartTime: 1.5, EndTime: 2, IsPartOfWord: false },
          { Text: 'world', StartTime: 2, EndTime: 2.5 },
        ],
      },
      Background: [
        {
          Syllables: [{ Text: '(ooh)', StartTime: 1.2, EndTime: 2.2 }],
        },
      ],
    },
  ],
};

beforeEach(() => {
  useLyricsSources.setState({ amllEnabled: true, spicyLyricsKey: '' });
  resetSpicyRateLimit();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseSpicyBody', () => {
  it('converts syllable syncs to millisecond word timing', () => {
    const lyrics = parseSpicyBody(syllableBody, 't1');
    expect(lyrics?.provider).toBe('spicy-lyrics');
    expect(lyrics?.synced).toBe(true);
    const line = lyrics?.lines[0];
    expect(line?.timeMs).toBe(1000);
    expect(line?.endMs).toBe(3000);
    expect(line?.text).toBe('Hello world');
    expect(line?.words).toEqual([
      { timeMs: 1000, endMs: 1500, text: 'Hel' },
      { timeMs: 1500, endMs: 2000, text: 'lo ' },
      { timeMs: 2000, endMs: 2500, text: 'world' },
    ]);
    expect(line?.translation).toBe('こんにちは世界');
    expect(line?.romanization).toBe('haro warudo');
    expect(line?.background?.[0]?.timeMs).toBe(1200);
    expect(line?.speaker).toBe('opposite');
  });

  it('preserves required attribution', () => {
    const lyrics = parseSpicyBody(syllableBody, 't1');
    expect(lyrics?.attribution).toEqual({
      provider: 'Spicy Lyrics',
      sourceUrl: 'https://spicylyrics.org',
      uploader: { name: 'spikerko', url: 'https://spicylyrics.org/uid/1' },
      maker: { name: 'gc', url: 'https://spicylyrics.org/uid/2' },
    });
  });

  it('does not insert spaces into Japanese syllable runs', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Syllable',
        Content: [
          {
            Lead: {
              Syllables: [
                { Text: 'こん', StartTime: 1, EndTime: 1.4, IsPartOfWord: false },
                { Text: 'にち', StartTime: 1.4, EndTime: 1.8, IsPartOfWord: false },
                { Text: 'は', StartTime: 1.8, EndTime: 2.2 },
              ],
            },
          },
        ],
      },
      't1'
    );
    expect(lyrics?.lines[0]?.text).toBe('こんにちは');
    expect(lyrics?.lines[0]?.words?.map((word) => word.text)).toEqual(['こん', 'にち', 'は']);
  });

  it('parses line-level payloads without pretending they are word-synced', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Line',
        Content: [{ Lead: { Text: 'A line', StartTime: 2, EndTime: 4 } }],
      },
      't1'
    );
    expect(lyrics?.synced).toBe(true);
    expect(lyrics?.lines[0]?.timeMs).toBe(2000);
    expect(lyrics?.lines[0]?.words).toBeUndefined();
  });

  it('parses static payloads as plain text', () => {
    const lyrics = parseSpicyBody(
      { Type: 'Static', Lines: [{ Text: 'one' }, { Text: 'two' }] },
      't1'
    );
    expect(lyrics?.synced).toBe(false);
    expect(lyrics?.lines).toEqual([]);
    expect(lyrics?.plain).toBe('one\ntwo');
  });

  it('returns null when there is nothing to show', () => {
    expect(parseSpicyBody({ Type: 'Syllable', Content: [] }, 't1')).toBeNull();
  });
});

describe('fetchSpicyLyrics', () => {
  it('is silent without a user key', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchSpicyLyrics(track())).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requests the exact track id with the bearer key and parses the body', async () => {
    useLyricsSources.setState({ spicyLyricsKey: 'sl_sk_test' });
    const fetchMock = vi.fn(async () => jsonResponse({ Body: syllableBody, Status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const lyrics = await fetchSpicyLyrics(track({ providerIds: { itunes: '111' } }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.spicylyrics.org/v1/lyrics/111');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sl_sk_test');
    expect(lyrics?.lines[0]?.words).toHaveLength(3);
  });

  it('fails quietly on auth errors, rate limits and network failures', async () => {
    useLyricsSources.setState({ spicyLyricsKey: 'sl_sk_test' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 401))
    );
    expect(await fetchSpicyLyrics(track())).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({}, 429))
    );
    expect(await fetchSpicyLyrics(track())).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline')))
    );
    expect(await fetchSpicyLyrics(track())).toBeNull();
  });
});

describe('spicyTrackId', () => {
  it('prefers Spotify, then ISRC, then Apple Music', () => {
    expect(
      spicyTrackId(track({ providerIds: { itunes: '111', spotify: 'sp0t' }, isrc: 'ISRC1' }))
    ).toBe('sp0t');
    expect(spicyTrackId(track({ providerIds: { itunes: '111' }, isrc: 'ISRC1' }))).toBe('ISRC1');
    expect(spicyTrackId(track({ providerIds: { itunes: '111' } }))).toBe('111');
    expect(spicyTrackId(track({ providerIds: {} }))).toBeNull();
  });
});
