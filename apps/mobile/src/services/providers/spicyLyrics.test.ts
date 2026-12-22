import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  fetchSpicyLyrics,
  needsWordSpace,
  parseSpicyBody,
  pickSpicySearchResult,
  resetSpicyTrackCache,
  resolveSpicyTrackId,
  spicyAttribution,
  spicyIdKind,
  spicySearchQuery,
  spicySearchUrl,
  spicyTrackId,
  type SpicyBody,
  type SpicySearchResult,
} from './spicyLyrics';

function track(overrides: Partial<CanonicalTrack> = {}): CanonicalTrack {
  return {
    id: 'itunes:1',
    title: 'Neon Sky',
    artists: [{ id: 'a1', name: 'Luna', providerIds: {}, genres: [] }],
    album: {
      id: 'al1',
      title: 'Night Drive',
      artist: { id: 'a1', name: 'Luna', providerIds: {}, genres: [] },
      trackCount: 10,
      providerIds: {},
      type: 'album',
    },
    durationMs: 200_000,
    providerIds: { itunes: '111' },
    explicit: false,
    ...overrides,
  };
}

const syllableBody: SpicyBody = {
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
  storage.remove(STORAGE_KEYS.LYRICS_SOURCES);
  resetSpicyTrackCache();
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
    expect(line?.background?.[0]?.background).toBe(true);
    expect(line?.speaker).toBe('opposite');
  });

  it('preserves the source and required community attribution', () => {
    expect(spicyAttribution(syllableBody)).toEqual({
      provider: 'Spicy Lyrics',
      sourceUrl: 'https://spicylyrics.org',
      source: 'spicy_lyrics',
      uploader: { name: 'spikerko', url: 'https://spicylyrics.org/uid/1' },
      maker: { name: 'gc', url: 'https://spicylyrics.org/uid/2' },
    });
  });

  it('shows only the provider for an Apple Music response', () => {
    const attribution = spicyAttribution({
      source: 'apple_music',
      // Defensive: a commercial response must never borrow community credit,
      // even if a malformed payload carries UploadAttribution.
      UploadAttribution: { Uploader: { username: 'someone', url: 'https://example.test' } },
    });
    expect(attribution).toEqual({ provider: 'Apple Music', source: 'apple_music' });
  });

  it('maps a Spotify source without inventing community credit', () => {
    expect(spicyAttribution({ source: 'spotify' })).toEqual({
      provider: 'Spotify',
      source: 'spotify',
    });
  });

  it('says the source is unknown instead of assuming Spicy', () => {
    expect(spicyAttribution({}).provider).toBe('Unknown source');
    expect(spicyAttribution({ source: 'unknown' }).provider).toBe('Unknown source');
  });

  it('does not attach community credit to parsed commercial responses', () => {
    const apple = parseSpicyBody(
      {
        Type: 'Line',
        source: 'apple_music',
        UploadAttribution: { Uploader: { username: 'nope' } },
        Content: [{ Lead: { Text: 'line', StartTime: 1, EndTime: 2 } }],
      },
      't1'
    );
    expect(apple?.attribution).toEqual({ provider: 'Apple Music', source: 'apple_music' });

    const spotify = parseSpicyBody(
      { Type: 'Static', source: 'spotify', Lines: [{ Text: 'words' }] },
      't1'
    );
    expect(spotify?.attribution).toEqual({ provider: 'Spotify', source: 'spotify' });
  });

  it('preserves source_via and drops unsafe contributor URLs', () => {
    const attribution = spicyAttribution({
      source: 'spicy_lyrics',
      source_via: 'community-mirror',
      UploadAttribution: {
        Uploader: { username: 'u', url: 'javascript:alert(1)' },
        Maker: { username: 'm', url: 'https://spicylyrics.org/uid/2' },
      },
    });
    expect(attribution.sourceVia).toBe('community-mirror');
    expect(attribution.uploader).toEqual({ name: 'u' });
    expect(attribution.maker).toEqual({ name: 'm', url: 'https://spicylyrics.org/uid/2' });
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

  it('keeps spaces between spaced scripts and drops them before punctuation', () => {
    expect(needsWordSpace('مرحبا', 'بالعالم')).toBe(true);
    expect(needsWordSpace('Hello', 'world')).toBe(true);
    expect(needsWordSpace('こん', 'にち')).toBe(false);
    expect(needsWordSpace('こん', 'Hello')).toBe(true);
    expect(needsWordSpace('Hello', '!')).toBe(false);
    expect(needsWordSpace('(', 'world')).toBe(false);
  });

  it('parses line-level payloads without pretending they are word-synced', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Line',
        Content: [
          {
            Lead: {
              Text: 'A line',
              StartTime: 2,
              EndTime: 4,
              Syllables: [{ Text: 'A line', StartTime: 2, EndTime: 4 }],
            },
          },
        ],
      },
      't1'
    );
    expect(lyrics?.synced).toBe(true);
    expect(lyrics?.lines[0]?.timeMs).toBe(2000);
    expect(lyrics?.lines[0]?.words).toBeUndefined();
  });

  it('keeps syllable text on a line-level payload without attaching word timing', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Line',
        Content: [
          {
            Lead: {
              StartTime: 2,
              EndTime: 4,
              Syllables: [{ Text: 'A ' }, { Text: 'line' }],
            },
          },
        ],
      },
      't1'
    );
    expect(lyrics?.lines[0]?.text).toBe('A line');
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

  it('never invents time zero for a line without a timestamp', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Syllable',
        Content: [
          {
            Lead: {
              Text: 'Untimed words',
              Syllables: [{ Text: 'Untimed words' }],
            },
          },
        ],
      },
      't1'
    );
    expect(lyrics?.synced).toBe(false);
    expect(lyrics?.lines).toEqual([]);
    expect(lyrics?.plain).toBe('Untimed words');
  });

  it('drops invalid timestamps and zero-length intervals', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Syllable',
        Content: [
          {
            Lead: {
              Syllables: [
                { Text: 'bad ', StartTime: -1, EndTime: 2 },
                { Text: 'nan ', StartTime: Number.NaN },
                { Text: 'inf ', StartTime: Number.POSITIVE_INFINITY },
                { Text: 'good', StartTime: 3, EndTime: 3 },
              ],
            },
          },
        ],
      },
      't1'
    );
    const line = lyrics?.lines[0];
    expect(line?.timeMs).toBe(3000);
    expect(line?.words).toEqual([
      // Untimed text is folded into the nearest timed unit, never given a time.
      { timeMs: 3000, text: 'bad nan inf good' },
    ]);
    expect(line?.endMs).toBeUndefined();
    expect(line?.words?.[0]?.endMs).toBeUndefined();
  });

  it('keeps overlapping vocals ordered so the active word never moves backwards', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Syllable',
        Content: [
          {
            Lead: {
              StartTime: 1,
              EndTime: 5,
              Syllables: [
                { Text: 'second', StartTime: 2, EndTime: 3 },
                { Text: 'first', StartTime: 1, EndTime: 2.5 },
                { Text: 'third', StartTime: 2.5, EndTime: 4 },
              ],
            },
          },
        ],
      },
      't1'
    );
    expect(lyrics?.lines[0]?.words?.map((word) => word.timeMs)).toEqual([1000, 2000, 2500]);
  });

  it('keeps background vocals separate from the lead text', () => {
    const lyrics = parseSpicyBody(syllableBody, 't1');
    expect(lyrics?.lines[0]?.text).not.toContain('(ooh)');
    expect(lyrics?.lines[0]?.background?.[0]?.text).toBe('(ooh)');
  });

  it('returns null for malformed or empty payloads', () => {
    expect(parseSpicyBody({ Type: 'Syllable', Content: [] }, 't1')).toBeNull();
    expect(parseSpicyBody({ Type: 'Syllable', Content: 'nope' as never }, 't1')).toBeNull();
    expect(parseSpicyBody({ Type: 'Syllable', Content: [{ Lead: {} }] }, 't1')).toBeNull();
  });

  it('keeps a valid line start when syllables have no timing', () => {
    const lyrics = parseSpicyBody(
      {
        Type: 'Syllable',
        Content: [
          {
            Lead: {
              Text: 'Line only',
              StartTime: 5,
              EndTime: 7,
              Syllables: [{ Text: 'Line only' }],
            },
          },
        ],
      },
      't1'
    );
    expect(lyrics?.lines[0]?.timeMs).toBe(5000);
    expect(lyrics?.lines[0]?.words).toBeUndefined();
  });
});

describe('spicyTrackId', () => {
  it('accepts only the documented id formats', () => {
    expect(spicyIdKind('4PTG3Z6ehGkBFwjybzWkR8')).toBe('spotify');
    expect(spicyIdKind('GBARL9300135')).toBe('isrc');
    expect(spicyIdKind('1438556832')).toBe('apple_music');
    expect(spicyIdKind('not-an-id')).toBeNull();
    expect(spicyIdKind('')).toBeNull();
    expect(spicyIdKind(undefined)).toBeNull();
  });

  it('prefers a valid Spotify id', () => {
    expect(
      spicyTrackId(
        track({
          providerIds: { spotify: '4PTG3Z6ehGkBFwjybzWkR8', itunes: '111' },
          isrc: 'GBARL9300135',
        })
      )
    ).toBe('4PTG3Z6ehGkBFwjybzWkR8');
  });

  it('ignores an invalid Spotify id and uses a valid ISRC', () => {
    expect(
      spicyTrackId(
        track({ providerIds: { spotify: 'short', itunes: '111' }, isrc: 'gBArl9300135' })
      )
    ).toBe('GBARL9300135');
  });

  it('falls back to a valid Apple Music id', () => {
    expect(spicyTrackId(track({ providerIds: { itunes: '1438556832' } }))).toBe('1438556832');
    expect(spicyTrackId(track({ providerIds: { appleMusic: '1438556832', spotify: 'bad' } }))).toBe(
      '1438556832'
    );
  });

  it('returns null when no provider id is valid', () => {
    expect(spicyTrackId(track({ providerIds: {} }))).toBeNull();
    expect(spicyTrackId(track({ providerIds: { itunes: 'abc', spotify: 'x' } }))).toBeNull();
  });
});

describe('track search', () => {
  it('builds a query with title, artist, album and duration', () => {
    expect(spicySearchQuery(track())).toEqual({
      title: 'Neon Sky',
      artist: 'Luna',
      album: 'Night Drive',
      duration: 200,
      limit: 5,
    });
    expect(spicySearchQuery(track({ title: '  ' }))).toBeNull();
  });

  it('builds the documented search URL', () => {
    const url = spicySearchUrl({
      title: 'Neon Sky',
      artist: 'Luna',
      duration: 200.5,
      limit: 5,
    });
    expect(url).toContain('/v1/tracks/search?');
    expect(url).toContain('title=Neon%20Sky');
    expect(url).toContain('artist=Luna');
    expect(url).toContain('duration=200.5');
    expect(url).toContain('limit=5');
  });

  const exact: SpicySearchResult = {
    id: '4PTG3Z6ehGkBFwjybzWkR8',
    duration: 200,
    tier: 'exact',
  };

  it('accepts an exact, duration-verified match', () => {
    expect(pickSpicySearchResult(track(), [exact])).toBe('4PTG3Z6ehGkBFwjybzWkR8');
  });

  it('rejects a different version', () => {
    expect(pickSpicySearchResult(track(), [{ ...exact, tier: 'version' }])).toBeNull();
  });

  it('rejects a different artist or cover', () => {
    expect(pickSpicySearchResult(track(), [{ ...exact, tier: 'other_artist' }])).toBeNull();
  });

  it('rejects an ambiguous pair of exact results with different durations', () => {
    expect(
      pickSpicySearchResult(track(), [
        exact,
        { id: 'BBBBBBBBBBBBBBBBBBBBBB', duration: 260, tier: 'exact' },
      ])
    ).toBeNull();
  });

  it('rejects an exact result whose duration disagrees', () => {
    expect(pickSpicySearchResult(track(), [{ ...exact, duration: 260 }])).toBeNull();
  });

  it('returns null for no results or an invalid result id', () => {
    expect(pickSpicySearchResult(track(), [])).toBeNull();
    expect(pickSpicySearchResult(track(), undefined)).toBeNull();
    expect(pickSpicySearchResult(track(), [{ ...exact, id: 'nope' }])).toBeNull();
  });

  it('resolves direct ids without searching and caches search results', async () => {
    const search = vi.fn(async () => [exact]);
    expect(await resolveSpicyTrackId(track({ providerIds: { spotify: exact.id! } }), search)).toBe(
      exact.id
    );
    expect(search).not.toHaveBeenCalled();

    const noDirect = track({ providerIds: {} });
    expect(await resolveSpicyTrackId(noDirect, search)).toBe(exact.id);
    expect(await resolveSpicyTrackId(noDirect, search)).toBe(exact.id);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('searches when only an ISRC is known, falling back to the ISRC on failure', async () => {
    const isrcTrack = track({ providerIds: {}, isrc: 'GBARL9300135' });
    const found = vi.fn(async () => [exact]);
    expect(await resolveSpicyTrackId(isrcTrack, found)).toBe(exact.id);

    resetSpicyTrackCache();
    const offline = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await resolveSpicyTrackId(isrcTrack, offline)).toBe('GBARL9300135');
  });

  it('does not cache a transport failure', async () => {
    const search = vi
      .fn<() => Promise<SpicySearchResult[]>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([exact]);
    const noDirect = track({ providerIds: {} });
    expect(await resolveSpicyTrackId(noDirect, search)).toBeNull();
    expect(await resolveSpicyTrackId(noDirect, search)).toBe(exact.id);
    expect(search).toHaveBeenCalledTimes(2);
  });
});

describe('fetchSpicyLyrics on mobile', () => {
  it('never reads a stored credential or sends a request', async () => {
    // Even if an old build left a secret in storage, the mobile client must
    // not send it. fetchSpicyLyrics has no credential path at all.
    storage.setString(
      STORAGE_KEYS.LYRICS_SOURCES,
      JSON.stringify({ state: { spicyLyricsKey: 'sl_sk_still_there' } })
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchSpicyLyrics(track())).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
