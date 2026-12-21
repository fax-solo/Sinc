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

describe('recording disambiguation', () => {
  it('prefers the studio recording when the track is the studio version', () => {
    const studio = scoreLyricsCandidate(track(), candidate());
    const live = scoreLyricsCandidate(track(), candidate({ title: 'After Dark (Live)' }));
    expect(studio).toBeGreaterThan(live);
  });

  it('prefers the live cut when the track itself is live', () => {
    const liveTrack = track({ title: 'After Dark (Live)' });
    const live = scoreLyricsCandidate(liveTrack, candidate({ title: 'After Dark (Live)' }));
    const studio = scoreLyricsCandidate(liveTrack, candidate());
    expect(live).toBeGreaterThan(studio);
  });

  it('prefers the remix only when the remix was requested', () => {
    const remix = candidate({ title: 'After Dark (Mr.Kitty Remix)' });
    expect(scoreLyricsCandidate(track(), candidate())).toBeGreaterThan(
      scoreLyricsCandidate(track(), remix)
    );
    const remixTrack = track({ title: 'After Dark (Mr.Kitty Remix)' });
    expect(scoreLyricsCandidate(remixTrack, remix)).toBeGreaterThan(
      scoreLyricsCandidate(remixTrack, candidate())
    );
  });

  it('demotes a cover by another artist even with the same title', () => {
    const original = scoreLyricsCandidate(track(), candidate());
    const cover = scoreLyricsCandidate(
      track(),
      candidate({ artists: ['Cover Band'], albumTitle: 'Tribute Album' })
    );
    expect(original).toBeGreaterThan(cover);
  });

  it('rejects a similar title by a different artist at the picker threshold', () => {
    const other = candidate({
      title: 'After Darker',
      artists: ['Someone Else'],
      durationMs: 250_000,
    });
    expect(scoreLyricsCandidate(track(), other)).toBeLessThan(40);
    expect(pickBestLyricsCandidate(track(), [other], (value) => value)).toBeNull();
  });

  it('penalizes a duration mismatch and rejects a preview', () => {
    const exact = scoreLyricsCandidate(track(), candidate());
    const twentyOff = scoreLyricsCandidate(track(), candidate({ durationMs: 259_000 + 20_000 }));
    const preview = scoreLyricsCandidate(track(), candidate({ durationMs: 30_000 }));
    expect(exact).toBeGreaterThan(twentyOff);
    expect(preview).toBe(Number.NEGATIVE_INFINITY);
  });

  it('credits a matching secondary artist on a collaboration', () => {
    const collab = track({
      artists: [
        { id: 'a1', name: 'Luna', providerIds: {}, genres: [] },
        { id: 'a2', name: 'Kai', providerIds: {}, genres: [] },
      ],
    });
    const withBoth = scoreLyricsCandidate(collab, candidate({ artists: ['Luna', 'Kai'] }));
    const withWrong = scoreLyricsCandidate(collab, candidate({ artists: ['Nobody'] }));
    expect(withBoth).toBeGreaterThan(withWrong);
  });

  it('rewards a matching album but does not require one', () => {
    const withAlbum = track({
      album: {
        id: 'al1',
        title: 'Night Drive',
        artist: { id: 'a1', name: 'Mr.Kitty', providerIds: {}, genres: [] },
        trackCount: 10,
        providerIds: {},
        type: 'album',
      },
    });
    expect(
      scoreLyricsCandidate(withAlbum, candidate({ albumTitle: 'Night Drive' }))
    ).toBeGreaterThan(scoreLyricsCandidate(withAlbum, candidate()));
  });

  it('still considers a candidate when the track has no artist metadata', () => {
    const noArtist = track({ artists: [] });
    const score = scoreLyricsCandidate(noArtist, candidate());
    expect(score).toBeGreaterThan(40);
  });
});
