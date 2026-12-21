import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import {
  pickBestLyricsCandidate,
  scoreLyricsCandidate,
  splitArtistCredit,
  type LyricsCandidate,
} from './matchLyricsCandidate';

function track(overrides: Partial<CanonicalTrack> = {}): CanonicalTrack {
  return {
    id: 'itunes:1',
    title: 'After Dark',
    artists: [{ id: 'a1', name: 'Mr.Kitty', providerIds: {}, genres: [] }],
    durationMs: 259_000,
    providerIds: { itunes: '1' },
    explicit: false,
    ...overrides,
  };
}

const candidate = (overrides: Partial<LyricsCandidate> = {}): LyricsCandidate => ({
  title: 'After Dark',
  artists: ['Mr.Kitty'],
  durationMs: 259_000,
  ...overrides,
});

describe('splitArtistCredit', () => {
  it('splits combined provider credits', () => {
    expect(splitArtistCredit('A, B & C feat. D')).toEqual(['A', 'B', 'C', 'D']);
    expect(splitArtistCredit('Solo')).toEqual(['Solo']);
  });
});

describe('scoreLyricsCandidate', () => {
  it('prefers the exact artist when two songs share a title', () => {
    const wanted = scoreLyricsCandidate(track(), candidate());
    const otherArtist = scoreLyricsCandidate(
      track(),
      candidate({ artists: ['Someone Else'], durationMs: 180_000 })
    );
    expect(wanted).toBeGreaterThan(otherArtist);
    expect(wanted).toBeGreaterThan(60);
  });

  it('keeps the original ahead of a remix unless the remix was requested', () => {
    const original = candidate({ title: 'After Dark' });
    const remix = candidate({ title: 'After Dark (Remix)' });

    expect(scoreLyricsCandidate(track(), original)).toBeGreaterThan(
      scoreLyricsCandidate(track(), remix)
    );

    const remixTrack = track({ title: 'After Dark (Remix)' });
    expect(scoreLyricsCandidate(remixTrack, remix)).toBeGreaterThan(
      scoreLyricsCandidate(remixTrack, original)
    );
  });

  it('rejects a preview-length file', () => {
    expect(scoreLyricsCandidate(track(), candidate({ durationMs: 30_000 }))).toBe(
      Number.NEGATIVE_INFINITY
    );
  });

  it('folds Arabic letter variants', () => {
    const arabic = track({
      title: 'مصطفى',
      artists: [{ id: 'a', name: 'الفنان', providerIds: {}, genres: [] }],
    });
    const score = scoreLyricsCandidate(arabic, {
      title: 'مصطفي',
      artists: ['الفنان'],
      durationMs: 259_000,
    });
    expect(score).toBeGreaterThan(60);
  });

  it('rejects an unrelated song', () => {
    expect(
      scoreLyricsCandidate(
        track(),
        candidate({ title: 'Completely Different', artists: ['Nobody'] })
      )
    ).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe('pickBestLyricsCandidate', () => {
  it('returns the best matching row and honors the threshold', () => {
    const rows = [
      { id: 'wrong', title: 'After Dark', artist: 'Cover Band', duration: 200 },
      { id: 'right', title: 'After Dark', artist: 'Mr.Kitty', duration: 259 },
    ];
    const best = pickBestLyricsCandidate(track(), rows, (row) => ({
      title: row.title,
      artists: [row.artist],
      durationMs: row.duration * 1000,
    }));
    expect(best?.id).toBe('right');

    expect(
      pickBestLyricsCandidate(track(), [{ title: 'Nope', artist: 'X', duration: 1 }], (row) => ({
        title: row.title,
        artists: [row.artist],
        durationMs: row.duration * 1000,
      }))
    ).toBeNull();
  });
});
