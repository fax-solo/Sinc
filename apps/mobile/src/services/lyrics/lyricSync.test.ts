import { describe, expect, it } from 'vitest';
import type { LyricLine, LyricWord, TrackLyrics } from '@sinc/shared';
import {
  activeLineIndex,
  activeLineIndexAt,
  estimatePlaybackRate,
  extrapolatePosition,
  hasUsefulWordTiming,
  lineProgressAt,
  lineWindow,
  nextPlaybackAnchor,
  normalizeWords,
  synchronizationLevel,
  wordStateAt,
  lineToListenFor,
  tappedOffset,
} from './lyricSync';

const lines = [{ timeMs: 0 }, { timeMs: 1000 }, { timeMs: 5000 }, { timeMs: 12_000 }];

function word(timeMs: number, endMs?: number, text = 'w'): LyricWord {
  return { timeMs, ...(endMs != null ? { endMs } : {}), text };
}

function lyrics(overrides: Partial<TrackLyrics>): TrackLyrics {
  return {
    trackId: 't1',
    provider: 'test',
    synced: true,
    lines: [],
    ...overrides,
  };
}

describe('activeLineIndex', () => {
  it('finds the last line at or before the position', () => {
    expect(activeLineIndex(lines, -1)).toBe(-1);
    expect(activeLineIndex(lines, 0)).toBe(0);
    expect(activeLineIndex(lines, 999)).toBe(0);
    expect(activeLineIndex(lines, 1000)).toBe(1);
    expect(activeLineIndex(lines, 11_999)).toBe(2);
    expect(activeLineIndex(lines, 99_000)).toBe(3);
    expect(activeLineIndex([], 5000)).toBe(-1);
  });

  it('applies the manual sync offset in both directions', () => {
    // A positive offset means "the lyrics are late": look earlier in the track.
    expect(activeLineIndexAt(lines, 900, 0)).toBe(0);
    expect(activeLineIndexAt(lines, 900, 200)).toBe(1);
    expect(activeLineIndexAt(lines, 1100, -200)).toBe(0);
  });
});

describe('normalizeWords', () => {
  it('sorts, drops invalid rows and fills missing ends with a bounded estimate', () => {
    const normalized = normalizeWords([
      word(2000),
      word(-5, 10, 'bad'),
      word(500, undefined, 'first'),
      { timeMs: Number.NaN, text: 'nan' },
      word(900, 800, 'inverted'),
    ]);
    expect(normalized.map((entry) => entry.text)).toEqual(['first', 'inverted', 'w']);
    // The next start caps the estimate but never stretches it.
    expect(normalized[0]?.endMs).toBe(900);
    expect(normalized[1]?.endMs).toBe(1700);
    expect(normalized[2]?.endMs).toBe(2310);
  });

  it('never stretches a word across a long silence until the next word', () => {
    const [first] = normalizeWords([
      word(1000, undefined, 'short'),
      word(11_000, undefined, 'far'),
    ]);
    expect(first?.endMs).toBe(1000 + 240 + 5 * 70);
    expect(first?.endMs).toBeLessThan(11_000);
  });

  it('preserves explicit ends, even a long held note', () => {
    const [held] = normalizeWords([word(1000, 5000, 'held'), word(6000, 6500, 'next')]);
    expect(held?.endMs).toBe(5000);
  });

  it('returns an empty list for missing data', () => {
    expect(normalizeWords(undefined)).toEqual([]);
    expect(normalizeWords([])).toEqual([]);
  });
});

describe('wordStateAt', () => {
  const words = [word(1000, 1500, 'a'), word(1500, 2200, 'b'), word(3000, 3500, 'c')];

  it('reports nothing before the first word', () => {
    expect(wordStateAt(words, 0)).toEqual({ index: -1, fraction: 0 });
    expect(wordStateAt([], 1000)).toEqual({ index: -1, fraction: 0 });
  });

  it('tracks the fraction inside the current word', () => {
    expect(wordStateAt(words, 1000)).toEqual({ index: 0, fraction: 0 });
    expect(wordStateAt(words, 1250)).toEqual({ index: 0, fraction: 0.5 });
    expect(wordStateAt(words, 1500)).toEqual({ index: 1, fraction: 0 });
    expect(wordStateAt(words, 1850).fraction).toBeCloseTo(0.5, 5);
  });

  it('holds the finished word through a gap and after the last word', () => {
    expect(wordStateAt(words, 2600)).toEqual({ index: 1, fraction: 1 });
    expect(wordStateAt(words, 3000)).toEqual({ index: 2, fraction: 0 });
    expect(wordStateAt(words, 99_000)).toEqual({ index: 2, fraction: 1 });
  });

  it('handles overlapping timestamps by always moving to the last started word', () => {
    const overlapping = [word(1000, 3000, 'lead'), word(1500, 2000, 'harmony')];
    expect(wordStateAt(overlapping, 1200).index).toBe(0);
    expect(wordStateAt(overlapping, 1600).index).toBe(1);
    expect(wordStateAt(overlapping, 2500).index).toBe(1);
  });

  it('handles zero-length words without dividing by zero', () => {
    expect(wordStateAt([word(1000, 1000, 'z')], 1000)).toEqual({ index: 0, fraction: 1 });
  });

  it('finishes a missing-end word instead of stretching it through silence', () => {
    const sparse = [word(1000, undefined, 'quick'), word(11_000, 11_500, 'later')];
    // Estimate: 1000 + 240 + 5*70 = 1590 ms.
    expect(wordStateAt(sparse, 1200).fraction).toBeLessThan(0.5);
    expect(wordStateAt(sparse, 2000)).toEqual({ index: 0, fraction: 1 });
    expect(wordStateAt(sparse, 10_500)).toEqual({ index: 0, fraction: 1 });
  });
});

describe('lineWindow / lineProgressAt', () => {
  const line: LyricLine = { timeMs: 10_000, endMs: 14_000, text: 'hello' };

  it('prefers an explicit end, then a bounded estimate capped by the next line', () => {
    expect(lineWindow(line, 20_000)).toEqual({ startMs: 10_000, endMs: 14_000 });
    // "hello" estimates to 1.2 s; a distant next line must not stretch it.
    expect(lineWindow({ timeMs: 10_000, text: 'hello' }, 20_000)).toEqual({
      startMs: 10_000,
      endMs: 11_200,
    });
    // A nearby next line still caps the window.
    expect(lineWindow({ timeMs: 10_000, text: 'a longer lyric line here' }, 10_500)).toEqual({
      startMs: 10_000,
      endMs: 10_500,
    });
    const estimated = lineWindow({ timeMs: 0, text: 'hello' }, undefined);
    expect(estimated.endMs).toBeGreaterThanOrEqual(1200);
    expect(estimated.endMs).toBeLessThanOrEqual(8000);
  });

  it('does not keep a completed line filling through a ten-second silence', () => {
    const short: LyricLine = { timeMs: 2000, text: 'I would die for you' };
    const nextStart = 12_000;
    expect(lineProgressAt(short, 2500, nextStart)).toBeLessThan(1);
    // The bounded estimate finishes long before the next line.
    expect(lineProgressAt(short, 5000, nextStart)).toBe(1);
    expect(lineProgressAt(short, 11_500, nextStart)).toBe(1);
  });

  it('clamps progress to 0..1', () => {
    expect(lineProgressAt(line, 5000)).toBe(0);
    expect(lineProgressAt(line, 12_000)).toBe(0.5);
    expect(lineProgressAt(line, 99_000)).toBe(1);
  });
});

describe('synchronizationLevel', () => {
  const wordLine: LyricLine = {
    timeMs: 0,
    text: 'a b',
    words: [word(0, 500, 'a'), word(500, 900, 'b')],
  };

  it('labels genuine word timing as word sync', () => {
    expect(synchronizationLevel(lyrics({ lines: [wordLine, wordLine] }))).toBe('word');
  });

  it('does not overstate a mostly line-synced document from one timed line', () => {
    const lineOnly: LyricLine = { timeMs: 1000, text: 'plain' };
    expect(synchronizationLevel(lyrics({ lines: [wordLine, lineOnly, lineOnly, lineOnly] }))).toBe(
      'line'
    );
  });

  it('labels LRC and plain lyrics correctly', () => {
    expect(synchronizationLevel(lyrics({ lines: [{ timeMs: 0, text: 'x' }] }))).toBe('line');
    expect(synchronizationLevel(lyrics({ synced: false, lines: [], plain: 'words' }))).toBe(
      'static'
    );
    expect(synchronizationLevel(null)).toBe('static');
  });

  it('ignores instrumental lines when computing the ratio', () => {
    const instrumental: LyricLine = { timeMs: 5000, text: '', instrumental: true };
    expect(synchronizationLevel(lyrics({ lines: [wordLine, instrumental] }))).toBe('word');
  });

  it('requires at least two timed words for a useful word line', () => {
    expect(hasUsefulWordTiming({ timeMs: 0, text: 'a', words: [word(0, 500, 'a')] })).toBe(false);
    expect(hasUsefulWordTiming(wordLine)).toBe(true);
  });
});

describe('playback-rate estimation', () => {
  it('estimates normal playback and small jitter', () => {
    expect(
      estimatePlaybackRate({ positionMs: 1000, atMs: 0 }, { positionMs: 1500, atMs: 500 })
    ).toBe(1);
    expect(
      estimatePlaybackRate({ positionMs: 1000, atMs: 0 }, { positionMs: 1600, atMs: 500 })
    ).toBe(1.2);
  });

  it('treats a small forward seek as a seek, not unusually fast playback', () => {
    // +1s over a 500ms tick would look like 2x to a naive estimator.
    expect(
      estimatePlaybackRate({ positionMs: 1000, atMs: 0 }, { positionMs: 2000, atMs: 500 })
    ).toBe(1);
    // +1.5s over 500ms would look like 3x.
    expect(
      estimatePlaybackRate({ positionMs: 1000, atMs: 0 }, { positionMs: 2500, atMs: 500 })
    ).toBe(1);
  });

  it('resets to 1x on a seek instead of poisoning the estimate', () => {
    expect(
      estimatePlaybackRate({ positionMs: 40_000, atMs: 0 }, { positionMs: 1000, atMs: 500 })
    ).toBe(1);
    expect(
      estimatePlaybackRate({ positionMs: 0, atMs: 0 }, { positionMs: 60_000, atMs: 500 })
    ).toBe(1);
  });

  it('falls back to 1x for stalls, junk and impossible rates', () => {
    expect(estimatePlaybackRate({ positionMs: 0, atMs: 0 }, { positionMs: 5, atMs: 500 })).toBe(1);
    expect(estimatePlaybackRate({ positionMs: 0, atMs: 500 }, { positionMs: 100, atMs: 500 })).toBe(
      1
    );
    expect(estimatePlaybackRate({ positionMs: 0, atMs: 0 }, { positionMs: 4000, atMs: 500 })).toBe(
      1
    );
  });
});

describe('extrapolatePosition', () => {
  it('advances at the anchor rate and never runs past the clamp', () => {
    const anchor = { positionMs: 1000, atMs: 1000, rate: 1 };
    expect(extrapolatePosition(anchor, 1200)).toBe(1200);
    expect(extrapolatePosition(anchor, 1600)).toBe(1600);
    // Stalled ticker: bounded to 600 ms of extrapolation.
    expect(extrapolatePosition(anchor, 90_000)).toBe(1600);
    expect(extrapolatePosition({ ...anchor, rate: 2 }, 1200)).toBe(1400);
    // Clock going backwards never subtracts.
    expect(extrapolatePosition(anchor, 0)).toBe(1000);
  });
});

describe('nextPlaybackAnchor', () => {
  it('keeps 1x through normal ticks and jitter', () => {
    expect(nextPlaybackAnchor(null, { positionMs: 1000, atMs: 0 })).toEqual({
      positionMs: 1000,
      atMs: 0,
      rate: 1,
    });
    const anchor = nextPlaybackAnchor(
      { positionMs: 1000, atMs: 0, rate: 1 },
      { positionMs: 1500, atMs: 500 }
    );
    expect(anchor.rate).toBe(1);
    expect(anchor.positionMs).toBe(1500);
  });

  it('re-anchors on a small forward seek instead of estimating fast playback', () => {
    const anchor = nextPlaybackAnchor(
      { positionMs: 1000, atMs: 0, rate: 1 },
      { positionMs: 2000, atMs: 500 }
    );
    expect(anchor.rate).toBe(1);
    expect(anchor.positionMs).toBe(2000);
  });

  it('re-anchors on an explicit seek, track change or pause/resume even when the delta looks plausible', () => {
    const previous = { positionMs: 1000, atMs: 0, rate: 1 };
    expect(nextPlaybackAnchor(previous, { positionMs: 1500, atMs: 500 }, true).rate).toBe(1);
  });

  it('never extrapolates backwards after a backwards seek', () => {
    const anchor = nextPlaybackAnchor(
      { positionMs: 40_000, atMs: 0, rate: 1 },
      { positionMs: 1000, atMs: 500 }
    );
    expect(anchor).toEqual({ positionMs: 1000, atMs: 500, rate: 1 });
    expect(extrapolatePosition(anchor, 800)).toBe(1300);
  });
});

describe('fixing the timing by ear', () => {
  const lines = [
    { timeMs: 1_000, text: 'one' },
    { timeMs: 5_000, text: ' ' },
    { timeMs: 9_000, text: 'two' },
  ];

  it('offers a line that can still be read in time', () => {
    expect(lineToListenFor(lines, 0)).toBe(2);
    expect(lineToListenFor(lines, 8_000)).toBeNull();
    expect(lineToListenFor(lines, 0, 1, -1)).toBe(0);
  });

  it('makes the line active at the moment of the tap', () => {
    const offset = tappedOffset(9_000, 6_000);
    expect(activeLineIndexAt(lines, 5_850, offset)).toBe(2);
    expect(activeLineIndexAt(lines, 5_800, offset)).toBe(1);
  });
});
