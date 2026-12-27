/**
 * Compares the timing of several versions of the same lyrics.
 *
 * Community lyrics of one recording can start seconds apart. Where several
 * versions exist, the one most others agree with is almost always right.
 */
import { normalizeText, type LyricLine } from '@sinc/shared';

/** Fewer equal lines than this prove nothing. */
const MIN_SHARED_LINES = 3;
/** A gap people notice. */
export const NOTICEABLE_MS = 700;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
}

function timesByText(lines: readonly LyricLine[]): Map<string, number[]> {
  const times = new Map<string, number[]>();
  for (const line of lines) {
    const text = normalizeText(line.text);
    if (text) times.set(text, [...(times.get(text) ?? []), line.timeMs]);
  }
  return times;
}

/** How much later `other` shows the same lines than `base`, or null when unknown. */
export function timingShift(
  base: readonly LyricLine[],
  other: readonly LyricLine[]
): number | null {
  const theirs = timesByText(other);
  const gaps: number[] = [];
  for (const [text, times] of timesByText(base)) {
    const matching = theirs.get(text);
    // A chorus written out in only one of them would pair the wrong lines.
    if (matching?.length !== times.length) continue;
    times.forEach((time, index) => gaps.push((matching[index] ?? time) - time));
  }
  return gaps.length >= MIN_SHARED_LINES ? median(gaps) : null;
}

/** Index of the version whose timing most others share; the earliest one wins a tie. */
export function mostAgreed(versions: ReadonlyArray<readonly LyricLine[]>): number {
  let best = 0;
  let lowest = Number.POSITIVE_INFINITY;
  versions.forEach((version, index) => {
    const gaps = versions
      .filter((_, other) => other !== index)
      .map((other) => timingShift(version, other))
      .filter((gap): gap is number => gap !== null)
      .map(Math.abs);
    const distance = gaps.length > 0 ? median(gaps) : Number.MAX_VALUE;
    if (distance < lowest) {
      lowest = distance;
      best = index;
    }
  });
  return best;
}

export function shiftLines(lines: readonly LyricLine[], byMs: number): LyricLine[] {
  const move = (time: number) => Math.max(0, time + byMs);
  const moveAll = <T extends { timeMs: number; endMs?: number }>(items: T[]): T[] =>
    items.map((item) => ({
      ...item,
      timeMs: move(item.timeMs),
      ...(item.endMs === undefined ? {} : { endMs: move(item.endMs) }),
    }));
  return moveAll([...lines]).map((line) => ({
    ...line,
    ...(line.words ? { words: moveAll(line.words) } : {}),
    ...(line.background ? { background: moveAll(line.background) } : {}),
  }));
}
