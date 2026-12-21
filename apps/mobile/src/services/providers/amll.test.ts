import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { amllLookupIds, amllUrl, durationPlausible, fetchAmllLyrics } from './amll';

function track(overrides: Partial<CanonicalTrack> = {}): CanonicalTrack {
  return {
    id: 'itunes:1',
    title: 'Neon Sky',
    artists: [{ id: 'a1', name: 'Luna', providerIds: {}, genres: [] }],
    durationMs: 240_000,
    providerIds: { itunes: '111' },
    explicit: false,
    ...overrides,
  };
}

function textResponse(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

const TTML = `<tt xml:lang="en"><body><div>
  <p begin="00:01.000" end="00:04.000"><span begin="00:01.000" end="00:02.000">Hello </span><span begin="00:02.000" end="00:03.000">world</span></p>
  <p begin="00:10.000" end="00:14.000"><span begin="00:10.000" end="00:11.000">Again</span></p>
  <p begin="03:30.000" end="03:40.000">End</p>
</div></body></tt>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('amll lookup ids', () => {
  it('prefers Spotify, then Apple Music, using exact platform ids', () => {
    expect(amllLookupIds(track({ providerIds: { itunes: '111', spotify: 'sp0t' } }))).toEqual([
      { folder: 'spotify-lyrics', id: 'sp0t' },
      { folder: 'am-lyrics', id: '111' },
    ]);
    expect(amllLookupIds(track({ providerIds: {} }))).toEqual([]);
    expect(amllLookupIds(track({ providerIds: { appleMusic: '222' } }))).toEqual([
      { folder: 'am-lyrics', id: '222' },
    ]);
  });

  it('builds the documented raw file url', () => {
    expect(amllUrl({ folder: 'am-lyrics', id: '111' })).toContain(
      '/amll-dev/amll-ttml-db/refs/heads/main/am-lyrics/111.ttml'
    );
  });
});

describe('fetchAmllLyrics', () => {
  it('returns word-level TTML with attribution', async () => {
    const fetchMock = vi.fn(async () => textResponse(TTML));
    vi.stubGlobal('fetch', fetchMock);

    const lyrics = await fetchAmllLyrics(track());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lyrics?.provider).toBe('amll-ttml-db');
    expect(lyrics?.synced).toBe(true);
    expect(lyrics?.lines[0]?.words?.map((word) => word.text)).toEqual(['Hello ', 'world']);
    expect(lyrics?.language).toBe('en');
    expect(lyrics?.attribution?.provider).toBe('AMLL TTML DB');
    expect(lyrics?.license).toContain('CC0');
  });

  it('tries the next platform id after a 404', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(textResponse('not found', 404))
      .mockResolvedValueOnce(textResponse(TTML));
    vi.stubGlobal('fetch', fetchMock);

    const lyrics = await fetchAmllLyrics(
      track({ providerIds: { itunes: '111', spotify: 'sp0t' } })
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/am-lyrics/111.ttml');
    expect(lyrics).not.toBeNull();
  });

  it('makes no request when the track has no usable platform id', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchAmllLyrics(track({ providerIds: {} }))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a malformed or empty document', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => textResponse('<tt><body>no lines</body></tt>'))
    );
    expect(await fetchAmllLyrics(track())).toBeNull();
  });

  it('rejects a file whose duration does not fit the track', async () => {
    const shortFile = '<p begin="1" end="10">Short</p><p begin="10" end="20">File</p>';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => textResponse(shortFile))
    );
    expect(await fetchAmllLyrics(track({ durationMs: 300_000 }))).toBeNull();
  });

  it('accepts a file that ends before the outro but covers the song', () => {
    expect(durationPlausible(track(), [{ timeMs: 0, endMs: 220_000, text: 'x' }])).toBe(true);
    expect(durationPlausible(track(), [{ timeMs: 0, endMs: 20_000, text: 'x' }])).toBe(false);
    expect(durationPlausible(track(), [{ timeMs: 0, endMs: 999_000, text: 'x' }])).toBe(false);
    expect(durationPlausible(track({ durationMs: 0 }), [{ timeMs: 0, text: 'x' }])).toBe(true);
  });
});
