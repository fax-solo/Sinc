import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack, TrackLyrics } from '@sinc/shared';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import {
  LYRICS_CACHE_MAX,
  LYRICS_REFRESH_COOLDOWN_MS,
  SYNC_MAX_MS,
  isLyricsPinned,
  pinLyrics,
  retainLyricsPins,
  sanitizeLyrics,
  shouldRefreshLyrics,
  unpinLyrics,
  useLyricsStore,
} from './lyricsStore';
import { useLyricsSources } from './lyricsSources';

const getLyrics = vi.fn();

vi.mock('./lyricsResolver', () => ({
  resolveLyrics: (...args: unknown[]) => getLyrics(...args),
}));

function track(id: string): CanonicalTrack {
  return {
    id,
    title: 'Lyric Track',
    artists: [{ id: `a-${id}`, name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 1000,
    providerIds: { itunes: id },
    explicit: false,
  };
}

const synced: TrackLyrics = {
  trackId: 'itunes:1',
  provider: 'lrclib',
  synced: true,
  language: 'en',
  lines: [
    { timeMs: 0, text: 'First' },
    { timeMs: 1000, text: 'Second' },
  ],
};

beforeEach(() => {
  storage.remove(STORAGE_KEYS.LYRICS);
  storage.remove(STORAGE_KEYS.LYRICS_OFFSETS);
  storage.remove(STORAGE_KEYS.LYRICS_MISSES);
  storage.remove(STORAGE_KEYS.LYRICS_REFRESHES);
  storage.remove(STORAGE_KEYS.LYRICS_PINNED);
  retainLyricsPins([]);
  useLyricsStore.setState({ cache: {}, loading: {}, offsets: {} });
  useLyricsSources.setState({ amllEnabled: true, revision: 0 });
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('lyricsStore', () => {
  it('returns null before any lyrics are loaded', () => {
    expect(useLyricsStore.getState().getCached('itunes:1')).toBeNull();
  });

  it('fetches and caches lyrics', async () => {
    getLyrics.mockResolvedValue(synced);
    const result = await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(getLyrics).toHaveBeenCalledWith(track('itunes:1'));
    expect(result?.synced).toBe(true);
    expect(useLyricsStore.getState().getCached('itunes:1')?.lines).toHaveLength(2);
  });

  describe('better lyrics for a song that has some', () => {
    const lines = (from: number) =>
      ['one', 'two', 'three', 'four'].map((text, index) => ({
        text,
        timeMs: from + index * 5_000,
      }));

    it('looks again when the audio has another length', async () => {
      const song = { ...track('itunes:1'), durationMs: 200_000 };
      getLyrics.mockResolvedValueOnce({ ...synced, lines: lines(10_000) });
      await useLyricsStore.getState().loadLyrics(song);
      getLyrics.mockResolvedValue({ ...synced, lines: lines(13_000) });

      await useLyricsStore.getState().loadLyrics(song, song.durationMs + 1_000);
      expect(getLyrics).toHaveBeenCalledTimes(1);
      const real = song.durationMs + 6_000;
      await useLyricsStore.getState().loadLyrics(song, real);
      expect(getLyrics).toHaveBeenLastCalledWith({ ...song, durationMs: real });
      expect(useLyricsStore.getState().getCached(song.id)?.lines[0]?.timeMs).toBe(13_000);
      // Only once: the length is remembered with the lyrics.
      await useLyricsStore.getState().loadLyrics(song, real);
      expect(getLyrics).toHaveBeenCalledTimes(2);
    });

    it('moves the correction of the user along with new timing', async () => {
      const song = track('itunes:1');
      useLyricsStore.setState({ cache: { [song.id]: { ...synced, lines: lines(13_000) } } });
      useLyricsStore.getState().setSyncOffset(song.id, 3_000);
      getLyrics.mockResolvedValue({ ...synced, lines: lines(10_100) });
      await useLyricsStore.getState().loadLyrics(song);
      expect(useLyricsStore.getState().getOffset(song.id)).toBe(0);
    });
  });

  it('serves cached lyrics without hitting the network again', async () => {
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    vi.clearAllMocks();

    const again = await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(again?.trackId).toBe('itunes:1');
    expect(getLyrics).not.toHaveBeenCalled();
  });

  it('persists lyrics to storage so they survive restarts (offline)', async () => {
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    const fromDisk = storage.getObject<Record<string, TrackLyrics>>(STORAGE_KEYS.LYRICS);
    expect(fromDisk?.['itunes:1']).toBeTruthy();
    expect(fromDisk?.['itunes:1'].lines[1].text).toBe('Second');
  });

  it('returns null when the network fails', async () => {
    getLyrics.mockRejectedValue(new Error('offline'));
    const result = await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(result).toBeNull();
    expect(useLyricsStore.getState().getCached('itunes:1')).toBeNull();
  });

  it('retries a failed track immediately (transport failure is not a miss)', async () => {
    // A weak-network moment must not poison the 7-day negative cache.
    getLyrics.mockRejectedValue(new Error('offline'));
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    getLyrics.mockResolvedValue(synced);
    const second = await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(second?.synced).toBe(true);
    expect(getLyrics).toHaveBeenCalledTimes(2);
    const misses = storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {};
    expect(misses['itunes:1']).toBeUndefined();
  });

  it('warmLyrics fetches only tracks that actually need lyrics', async () => {
    getLyrics.mockResolvedValue(synced);
    // Track 1: already cached successfully.
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    // Track 9: recently missed → negative cache must suppress it.
    getLyrics.mockResolvedValue({
      trackId: 'itunes:9',
      provider: 'none',
      synced: false,
      lines: [],
      language: null,
    });
    await useLyricsStore.getState().loadLyrics(track('itunes:9'));
    vi.clearAllMocks();

    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().warmLyrics([
      track('itunes:1'), // cached → skip
      track('itunes:9'), // fresh miss → skip
      track('itunes:2'), // missing → fetch
      track('itunes:3'), // maxAhead=2 default spans 2 → fetched too
      track('itunes:4'), // beyond the window → skipped
    ]);

    expect(getLyrics).toHaveBeenCalledTimes(2);
    const cached = useLyricsStore.getState().cache;
    expect(cached['itunes:2']).toBeTruthy();
    expect(cached['itunes:3']).toBeTruthy();
    expect(cached['itunes:4']).toBeUndefined();
  });

  it('warmLyrics respects the maxAhead window', async () => {
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore
      .getState()
      .warmLyrics([track('itunes:1'), track('itunes:2'), track('itunes:3')], 1);
    expect(getLyrics).toHaveBeenCalledTimes(1);
    expect(useLyricsStore.getState().cache['itunes:2']).toBeUndefined();
  });
  it('warmLyrics survives provider failures without aborting the sweep', async () => {
    getLyrics.mockRejectedValueOnce(new Error('offline'));
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().warmLyrics([track('itunes:1'), track('itunes:2')]);
    expect(getLyrics).toHaveBeenCalledTimes(2);
    expect(useLyricsStore.getState().cache['itunes:2']).toBeTruthy();
  });

  it('does not refetch a fresh miss (negative cache)', async () => {
    getLyrics.mockResolvedValue({
      trackId: 'itunes:9',
      provider: 'none',
      synced: false,
      lines: [],
      language: null,
    });
    await useLyricsStore.getState().loadLyrics(track('itunes:9'));
    vi.clearAllMocks();

    const again = await useLyricsStore.getState().loadLyrics(track('itunes:9'));
    expect(again?.lines).toHaveLength(0);
    expect(getLyrics).not.toHaveBeenCalled();
  });

  it('retries a miss after the TTL expires', async () => {
    getLyrics.mockResolvedValue({
      trackId: 'itunes:9',
      provider: 'none',
      synced: false,
      lines: [],
      language: null,
    });
    await useLyricsStore.getState().loadLyrics(track('itunes:9'));

    const misses = storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {};
    storage.setObject(STORAGE_KEYS.LYRICS_MISSES, {
      ...misses,
      'itunes:9': Date.now() - 8 * 24 * 60 * 60 * 1000,
    });
    vi.clearAllMocks();

    await useLyricsStore.getState().loadLyrics(track('itunes:9'));
    expect(getLyrics).toHaveBeenCalledTimes(1);
  });

  it('clears a track lyrics entry', async () => {
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    useLyricsStore.getState().clearLyrics('itunes:1');
    expect(useLyricsStore.getState().getCached('itunes:1')).toBeNull();
  });

  it('starts with a zero sync offset', () => {
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(0);
  });

  it('adjusts and clamps the per-track sync offset', () => {
    useLyricsStore.getState().adjustSync('itunes:1', 250);
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(250);
    useLyricsStore.getState().adjustSync('itunes:1', -500);
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(-250);
    useLyricsStore.getState().adjustSync('itunes:1', SYNC_MAX_MS * 10);
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(SYNC_MAX_MS);
  });

  it('keeps offsets per track', () => {
    useLyricsStore.getState().adjustSync('itunes:1', 250);
    expect(useLyricsStore.getState().getOffset('itunes:2')).toBe(0);
  });

  it('persists offsets and resets them', () => {
    useLyricsStore.getState().adjustSync('itunes:1', 500);
    const fromDisk = storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_OFFSETS);
    expect(fromDisk?.['itunes:1']).toBe(500);

    useLyricsStore.getState().resetSync('itunes:1');
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(0);
    expect(useLyricsStore.getState().offsets['itunes:1']).toBeUndefined();
  });

  it('sets an absolute offset from the slider and clamps it', () => {
    useLyricsStore.getState().setSyncOffset('itunes:1', 1234);
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(1234);
    useLyricsStore.getState().setSyncOffset('itunes:1', SYNC_MAX_MS * 10);
    expect(useLyricsStore.getState().getOffset('itunes:1')).toBe(SYNC_MAX_MS);
    useLyricsStore.getState().setSyncOffset('itunes:1', 0);
    expect(useLyricsStore.getState().offsets['itunes:1']).toBeUndefined();
  });

  it('imports timed lyrics into the cache', () => {
    expect(
      useLyricsStore.getState().importTimedLyrics('itunes:1', '[00:01.00]Hello <00:01.50>world')
    ).toBe(true);
    const imported = useLyricsStore.getState().getCached('itunes:1');
    expect(imported?.provider).toBe('imported');
    expect(imported?.lines[0]?.words).toHaveLength(2);
    expect(useLyricsStore.getState().importTimedLyrics('itunes:1', 'plain text')).toBe(false);
  });
});

describe('lyricsStore caching rules', () => {
  it('turns a cached NetEase placeholder into an instrumental, and nothing else', () => {
    const entry = (provider: string, text: string) =>
      sanitizeLyrics({ provider, synced: true, lines: [{ timeMs: 0, text }] }, 'itunes:1');

    expect(entry('netease', '纯音乐，请欣赏')).toMatchObject({
      synced: false,
      lines: [],
      plain: 'Instrumental',
    });
    expect(entry('netease', '此歌曲为没有填词的纯音乐，请您欣赏')?.plain).toBe('Instrumental');
    expect(entry('netease', '纯音乐是我的梦')?.lines).toHaveLength(1);
  });

  it('keeps a transport-failure cooldown for cached lyrics but not for an empty cache', () => {
    const now = 1_000_000;
    const failed = { at: now - 1000, rank: 2, revision: 0, outcome: 'failed' as const };
    expect(shouldRefreshLyrics({ existing: synced, stamp: failed, revision: 0, now })).toBe(false);
    // With nothing cached there is nothing to show, so the next open retries.
    expect(shouldRefreshLyrics({ existing: null, stamp: failed, revision: 0, now })).toBe(true);
  });

  it('re-checks a negative-cached miss when the source settings change', () => {
    const now = 1_000_000;
    const miss: TrackLyrics = {
      trackId: 'itunes:9',
      provider: 'none',
      synced: false,
      lines: [],
    };
    const stamp = { at: now - 1000, rank: 0, revision: 0, outcome: 'ok' as const };
    expect(
      shouldRefreshLyrics({ existing: miss, missAt: now - 1000, stamp, revision: 0, now })
    ).toBe(false);
    expect(
      shouldRefreshLyrics({ existing: miss, missAt: now - 1000, stamp, revision: 1, now })
    ).toBe(true);
  });

  const plain: TrackLyrics = {
    trackId: 'itunes:1',
    provider: 'lrclib',
    synced: false,
    lines: [],
    plain: 'plain words',
  };

  it('does not re-request plain lyrics on every open, but upgrades after cooldown', async () => {
    getLyrics.mockResolvedValue(plain);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(useLyricsStore.getState().getCached('itunes:1')?.plain).toBe('plain words');

    // Immediately again: the plain entry is served without a request.
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(getLyrics).toHaveBeenCalledTimes(1);

    // After the plain-text cooldown a synced answer upgrades it.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + LYRICS_REFRESH_COOLDOWN_MS.plain + 1);
    getLyrics.mockResolvedValue(synced);
    const upgraded = await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(getLyrics).toHaveBeenCalledTimes(2);
    expect(upgraded?.synced).toBe(true);
    expect(useLyricsStore.getState().getCached('itunes:1')?.lines).toHaveLength(2);
  });

  it('upgrades cached line lyrics to word lyrics', async () => {
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    const wordSynced: TrackLyrics = {
      trackId: 'itunes:1',
      provider: 'amll-ttml-db',
      synced: true,
      lines: [
        {
          timeMs: 1000,
          text: 'Hello world',
          words: [
            { timeMs: 1000, endMs: 1500, text: 'Hello ' },
            { timeMs: 1500, endMs: 2000, text: 'world' },
          ],
        },
      ],
      attribution: { provider: 'AMLL TTML DB' },
    };
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + LYRICS_REFRESH_COOLDOWN_MS.line + 1);
    getLyrics.mockResolvedValue(wordSynced);
    const upgraded = await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(upgraded?.provider).toBe('amll-ttml-db');
    expect(useLyricsStore.getState().getCached('itunes:1')?.lines[0]?.words).toHaveLength(2);
  });

  it('never downgrades cached word lyrics', async () => {
    const wordSynced: TrackLyrics = {
      trackId: 'itunes:1',
      provider: 'amll-ttml-db',
      synced: true,
      lines: [
        {
          timeMs: 0,
          text: 'a b',
          words: [
            { timeMs: 0, endMs: 500, text: 'a ' },
            { timeMs: 500, endMs: 900, text: 'b' },
          ],
        },
      ],
    };
    useLyricsStore.setState({ cache: { 'itunes:1': wordSynced } });
    getLyrics.mockResolvedValue(synced);

    const result = await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(result?.provider).toBe('amll-ttml-db');
    expect(getLyrics).not.toHaveBeenCalled();
    expect(useLyricsStore.getState().getCached('itunes:1')?.provider).toBe('amll-ttml-db');
  });

  it('keeps cached lyrics usable offline after a failed refresh', async () => {
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + LYRICS_REFRESH_COOLDOWN_MS.line + 1);
    getLyrics.mockRejectedValue(new Error('offline'));
    const result = await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(result?.lines).toHaveLength(2);
    expect(useLyricsStore.getState().getCached('itunes:1')?.lines).toHaveLength(2);
    // A transport failure is not a definitive miss.
    const misses = storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {};
    expect(misses['itunes:1']).toBeUndefined();
  });

  it('re-checks an eligible entry when a source setting changes', async () => {
    getLyrics.mockResolvedValue(plain);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));
    expect(getLyrics).toHaveBeenCalledTimes(1);

    // Same entry, same tick, but the user changed a source setting.
    useLyricsSources.getState().setAmllEnabled(false);
    getLyrics.mockResolvedValue(synced);
    const upgraded = await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(getLyrics).toHaveBeenCalledTimes(2);
    expect(upgraded?.synced).toBe(true);
  });

  it('does not let an in-flight request overwrite a user import', async () => {
    let finish: ((value: TrackLyrics | null) => void) | undefined;
    getLyrics.mockReturnValue(
      new Promise<TrackLyrics | null>((resolve) => {
        finish = resolve;
      })
    );
    const pending = useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(
      useLyricsStore.getState().importTimedLyrics('itunes:1', '[00:05.00]Imported <00:05.50>line')
    ).toBe(true);
    finish?.(synced);
    await pending;

    const cached = useLyricsStore.getState().getCached('itunes:1');
    expect(cached?.provider).toBe('imported');
    expect(cached?.lines[0]?.text).toBe('Imported line');
  });

  it('does not restore stale data after lyrics are cleared mid-request', async () => {
    let finish: ((value: TrackLyrics | null) => void) | undefined;
    getLyrics.mockReturnValue(
      new Promise<TrackLyrics | null>((resolve) => {
        finish = resolve;
      })
    );
    const pending = useLyricsStore.getState().loadLyrics(track('itunes:1'));

    useLyricsStore.getState().clearLyrics('itunes:1');
    finish?.(synced);
    await pending;

    expect(useLyricsStore.getState().getCached('itunes:1')).toBeNull();
    expect(
      storage.getObject<Record<string, TrackLyrics>>(STORAGE_KEYS.LYRICS)?.['itunes:1']
    ).toBeUndefined();
  });

  it('never replaces a better cached result from a concurrent lookup', async () => {
    // A slow lookup for a track is superseded by a direct import while it is
    // in flight; its worse answer must be discarded.
    const better: TrackLyrics = {
      trackId: 'itunes:1',
      provider: 'amll-ttml-db',
      synced: true,
      lines: [
        {
          timeMs: 0,
          text: 'a b',
          words: [
            { timeMs: 0, endMs: 400, text: 'a ' },
            { timeMs: 400, endMs: 800, text: 'b' },
          ],
        },
      ],
    };
    let finish: ((value: TrackLyrics | null) => void) | undefined;
    getLyrics.mockReturnValue(
      new Promise<TrackLyrics | null>((resolve) => {
        finish = resolve;
      })
    );
    const pending = useLyricsStore.getState().loadLyrics(track('itunes:1'));
    useLyricsStore.setState({ cache: { 'itunes:1': better } });

    finish?.(synced);
    await pending;

    expect(useLyricsStore.getState().getCached('itunes:1')?.provider).toBe('amll-ttml-db');
  });

  it('keeps an explicit miss and suppresses refetch until the TTL expires', async () => {
    const miss: TrackLyrics = {
      trackId: 'itunes:9',
      provider: 'none',
      synced: false,
      lines: [],
    };
    getLyrics.mockResolvedValue(miss);
    await useLyricsStore.getState().loadLyrics(track('itunes:9'));
    expect(useLyricsStore.getState().getCached('itunes:9')?.provider).toBe('none');
    const misses = storage.getObject<Record<string, number>>(STORAGE_KEYS.LYRICS_MISSES) ?? {};
    expect(misses['itunes:9']).toBeTypeOf('number');
  });

  it('protects user imports from automatic refresh', async () => {
    useLyricsStore.getState().importTimedLyrics('itunes:1', '[00:05.00]Imported <00:05.50>line');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 365 * 24 * 60 * 60 * 1000);
    getLyrics.mockResolvedValue(synced);

    const result = await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    expect(result?.provider).toBe('imported');
    expect(getLyrics).not.toHaveBeenCalled();
  });

  it('replaces cached lyrics with an imported file and persists it', () => {
    getLyrics.mockResolvedValue(synced);
    return useLyricsStore
      .getState()
      .loadLyrics(track('itunes:1'))
      .then(() => {
        expect(
          useLyricsStore
            .getState()
            .importTimedLyrics('itunes:1', '[00:05.00]Imported <00:05.50>line')
        ).toBe(true);
        const fromDisk = storage.getObject<Record<string, TrackLyrics>>(STORAGE_KEYS.LYRICS);
        expect(fromDisk?.['itunes:1']?.provider).toBe('imported');
        expect(fromDisk?.['itunes:1']?.lines[0]?.words).toHaveLength(2);
        expect(useLyricsStore.getState().getCached('itunes:1')?.provider).toBe('imported');
      });
  });

  it('keeps word timings and attribution through a storage round trip', () => {
    const wordSynced: TrackLyrics = {
      trackId: 'itunes:1',
      provider: 'amll-ttml-db',
      synced: true,
      lines: [
        {
          timeMs: 1000,
          endMs: 3000,
          text: 'Hello world',
          words: [
            { timeMs: 1000, endMs: 1800, text: 'Hello ' },
            { timeMs: 1800, endMs: 2600, text: 'world' },
          ],
          translation: 'bonjour',
          romanization: 'haro',
        },
      ],
      attribution: { provider: 'AMLL TTML DB', sourceUrl: 'https://example.test' },
    };
    useLyricsStore.setState({ cache: { 'itunes:1': wordSynced } });
    storage.setObject(STORAGE_KEYS.LYRICS, { 'itunes:1': wordSynced });

    const raw = storage.getObject<Record<string, unknown>>(STORAGE_KEYS.LYRICS)?.['itunes:1'];
    const restored = sanitizeLyrics(raw, 'itunes:1');
    expect(restored?.lines[0]?.words?.map((word) => word.text)).toEqual(['Hello ', 'world']);
    expect(restored?.lines[0]?.translation).toBe('bonjour');
    expect(restored?.attribution?.provider).toBe('AMLL TTML DB');
  });

  it('keeps community credit only for community sources and validates links', () => {
    const commercial = sanitizeLyrics({
      trackId: 't',
      provider: 'spicy-lyrics',
      synced: false,
      lines: [],
      plain: 'words',
      attribution: {
        provider: 'Apple Music',
        source: 'apple_music',
        sourceUrl: 'javascript:alert(1)',
        uploader: { name: 'must-not-show', url: 'https://example.test' },
        maker: { name: 'must-not-show-either' },
      },
    });
    expect(commercial?.attribution).toEqual({ provider: 'Apple Music', source: 'apple_music' });

    const community = sanitizeLyrics({
      trackId: 't',
      provider: 'spicy-lyrics',
      synced: false,
      lines: [],
      plain: 'words',
      attribution: {
        provider: 'Spicy Lyrics',
        source: 'spicy_lyrics',
        sourceUrl: 'https://spicylyrics.org',
        uploader: { name: 'spikerko', url: 'javascript:alert(1)' },
        maker: { name: 'gc', url: 'https://spicylyrics.org/uid/2' },
      },
    });
    expect(community?.attribution).toEqual({
      provider: 'Spicy Lyrics',
      source: 'spicy_lyrics',
      sourceUrl: 'https://spicylyrics.org',
      uploader: { name: 'spikerko' },
      maker: { name: 'gc', url: 'https://spicylyrics.org/uid/2' },
    });
  });

  it('sanitizes legacy and corrupt cache entries instead of crashing', () => {
    const legacy = sanitizeLyrics(
      {
        trackId: 'old',
        provider: 'lrclib',
        synced: true,
        lines: [
          { timeMs: 1000, text: 'Old line' },
          { timeMs: -1, text: 'bad time' },
          { timeMs: 2000, text: 42 },
        ],
      },
      'old'
    );
    expect(legacy?.lines).toHaveLength(1);
    expect(legacy?.lines[0]?.text).toBe('Old line');
    expect(sanitizeLyrics(null)).toBeNull();
    expect(sanitizeLyrics({ provider: 'x', lines: [] }, '')).toBeNull();
  });

  it('drops malformed word entries that would break synchronization', () => {
    const cleaned = sanitizeLyrics({
      trackId: 't',
      provider: 'imported',
      synced: true,
      lines: [
        {
          timeMs: 0,
          text: 'x',
          words: [
            { timeMs: 0, text: 'good' },
            { timeMs: Number.NaN, text: 'nan' },
            { timeMs: 5, text: '' },
            { timeMs: 10, endMs: 5, text: 'inverted' },
          ],
        },
      ],
    });
    expect(cleaned?.lines[0]?.words).toEqual([
      { timeMs: 0, text: 'good' },
      { timeMs: 10, text: 'inverted' },
    ]);
  });

  it('evicts the oldest entries past the cache cap', async () => {
    const seeded: Record<string, TrackLyrics> = {};
    for (let index = 0; index < LYRICS_CACHE_MAX; index += 1) {
      seeded[`seed:${index}`] = {
        trackId: `seed:${index}`,
        provider: 'lrclib',
        synced: true,
        lines: [{ timeMs: 0, text: `line ${index}` }],
      };
    }
    useLyricsStore.setState({ cache: seeded });
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    const cache = useLyricsStore.getState().cache;
    expect(Object.keys(cache)).toHaveLength(LYRICS_CACHE_MAX);
    expect(cache['seed:0']).toBeUndefined();
    expect(cache['itunes:1']).toBeTruthy();
  });

  it('keeps pinned offline lyrics when the cache is full', async () => {
    const seeded: Record<string, TrackLyrics> = {};
    for (let index = 0; index < LYRICS_CACHE_MAX; index += 1) {
      seeded[`seed:${index}`] = {
        trackId: `seed:${index}`,
        provider: 'lrclib',
        synced: true,
        lines: [{ timeMs: 0, text: `line ${index}` }],
      };
    }
    // The oldest entry is pinned as part of an offline download.
    pinLyrics('seed:0');
    expect(isLyricsPinned('seed:0')).toBe(true);
    useLyricsStore.setState({ cache: seeded });
    getLyrics.mockResolvedValue(synced);
    await useLyricsStore.getState().loadLyrics(track('itunes:1'));

    const cache = useLyricsStore.getState().cache;
    expect(cache['seed:0']).toBeTruthy();
    expect(cache['seed:1']).toBeUndefined();
    // Releasing the pin lets the normal eviction order apply again.
    retainLyricsPins([]);
    expect(isLyricsPinned('seed:0')).toBe(false);
    unpinLyrics('seed:0');
  });
});
