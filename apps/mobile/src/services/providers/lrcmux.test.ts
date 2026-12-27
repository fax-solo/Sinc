import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { fetchLrcmuxLyrics } from './lrcmux';

const track: CanonicalTrack = {
  id: 'deezer:1',
  title: 'Yellow',
  artists: [{ id: 'a1', name: 'Coldplay', providerIds: {}, genres: [] }],
  durationMs: 266_000,
  providerIds: { deezer: '1' },
  explicit: false,
};

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const found = (title = 'Yellow', duration = 266) => ({
  track: { title, artist: 'Coldplay', duration },
  meta: { level: 'word', source: { id: 'deezer', name: 'Deezer' } },
  lines: [
    {
      text: 'one two',
      start: 100,
      end: 900,
      words: [
        { text: 'one ', start: 100, end: 400 },
        { text: 'two', start: 500, end: 900 },
      ],
    },
    { text: '' },
  ],
});

afterEach(() => vi.unstubAllGlobals());

describe('lrcmux', () => {
  it('reads the timing of every word and names the app', async () => {
    const fetchMock = answer(found());
    const lyrics = await fetchLrcmuxLyrics(track);
    expect(lyrics?.lines).toEqual([
      {
        text: 'one two',
        timeMs: 100,
        endMs: 900,
        words: [
          { text: 'one ', timeMs: 100, endMs: 400 },
          { text: 'two', timeMs: 500, endMs: 900 },
        ],
      },
    ]);
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['User-Agent']).toContain('Sinc');
  });

  it('keeps only the words of a recording with another length', async () => {
    answer(found('Yellow', 275));
    expect(await fetchLrcmuxLyrics(track)).toMatchObject({ synced: false, plain: 'one two' });
  });

  it('refuses another song', async () => {
    answer(found('Fix You'));
    expect(await fetchLrcmuxLyrics(track)).toBeNull();
  });

  it('tells "none" apart from "no answer"', async () => {
    answer({}, 404);
    expect(await fetchLrcmuxLyrics(track)).toBeNull();
    answer({}, 500);
    await expect(fetchLrcmuxLyrics(track)).rejects.toThrow();
  });
});
