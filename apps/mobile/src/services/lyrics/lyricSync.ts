/**
 * Lyrics synchronization math.
 *
 * Pure functions shared by the lyrics screen, the notification line and tests:
 * which line is active, how far the current word has been sung, and how the
 * playback clock should be extrapolated between the player's coarse progress
 * ticks. No React, no timers.
 */
import type { LyricLine, LyricWord, TrackLyrics } from '@sinc/shared';

export type LyricsSyncLevel = 'word' | 'line' | 'static';

export interface WordState {
  /** Last word whose start time passed, or -1 before the first word. */
  index: number;
  /** 0..1 progress inside that word (1 when it has finished). */
  fraction: number;
}

export interface ProgressSample {
  positionMs: number;
  atMs: number;
}

/** Index of the last line at or before the position (binary search). */
export function activeLineIndex(
  lines: ReadonlyArray<{ timeMs: number }>,
  positionMs: number
): number {
  let low = 0;
  let high = lines.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const line = lines[mid];
    if (line && line.timeMs <= positionMs) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

/** Active line index with the user's per-track offset applied. */
export function activeLineIndexAt(
  lines: ReadonlyArray<{ timeMs: number }>,
  positionMs: number,
  offsetMs = 0
): number {
  return activeLineIndex(lines, positionMs + offsetMs);
}

/** Enough time to read a line before it is sung. */
const READING_MS = 1_500;
/** People tap a little after they hear something. */
const REACTION_MS = 150;

/** The first line with words from `from` on that starts late enough to be read. */
export function lineToListenFor(
  lines: ReadonlyArray<{ timeMs: number; text: string }>,
  positionMs: number,
  from = 0,
  step = 1
): number | null {
  for (let index = from; index >= 0 && index < lines.length; index += step) {
    const line = lines[index];
    const late = step < 0 || from > 0 || (line?.timeMs ?? 0) >= positionMs + READING_MS;
    if (line?.text.trim() && late) return index;
  }
  return null;
}

/** The offset that makes a line active at the moment the user heard it. */
export function tappedOffset(lineMs: number, tappedAtMs: number): number {
  return lineMs - (tappedAtMs - REACTION_MS);
}

function finiteTime(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Display-only duration policy for a timed unit whose source gave no end.
 *
 * Providers that only emit word starts (plain enhanced LRC, some syllable
 * payloads) would otherwise stretch a word until the next word begins - a
 * ten-second instrumental gap would keep the previous word slowly filling for
 * ten seconds, which is not what the artist sang. The estimate below is a
 * bounded reading-speed guess, never written back to the lyrics document and
 * never presented as genuine end timing:
 *   - 240 ms + 70 ms per character, clamped to 300..1600 ms.
 * An explicit `endMs` always wins; a next start can only shorten the window.
 */
export const MIN_ESTIMATED_WORD_MS = 300;
export const MAX_ESTIMATED_WORD_MS = 1600;

export function estimatedWordEndMs(word: Pick<LyricWord, 'timeMs' | 'text'>): number {
  const characters = Array.from(word.text.trim()).length;
  const duration = Math.min(
    MAX_ESTIMATED_WORD_MS,
    Math.max(MIN_ESTIMATED_WORD_MS, 240 + characters * 70)
  );
  return word.timeMs + duration;
}

/**
 * Bounded display window for a line without an explicit end: 600 ms + 70 ms
 * per non-space character, clamped to 1.2..8 s. The next line's start caps it,
 * but a distant next line never stretches it.
 */
export const MIN_ESTIMATED_LINE_MS = 1200;
export const MAX_ESTIMATED_LINE_MS = 8000;

export function estimatedLineEndMs(line: Pick<LyricLine, 'timeMs' | 'text'>): number {
  const letters = line.text.replace(/\s+/g, '').length;
  return (
    line.timeMs +
    Math.min(MAX_ESTIMATED_LINE_MS, Math.max(MIN_ESTIMATED_LINE_MS, 600 + letters * 70))
  );
}

/**
 * Valid timed words, sorted, with missing ends filled by the bounded display
 * estimate. The returned words are display copies: the source document is not
 * modified, so an estimate can never be mistaken for provider timing later.
 */
export function normalizeWords(words: ReadonlyArray<LyricWord> | undefined): LyricWord[] {
  if (!words || words.length === 0) return [];
  const valid = words
    .filter((word) => word.text.length > 0 && Number.isFinite(word.timeMs) && word.timeMs >= 0)
    .map((word) => ({ ...word }))
    .sort((a, b) => a.timeMs - b.timeMs);
  for (let index = 0; index < valid.length; index += 1) {
    const word = valid[index];
    if (!word) continue;
    const next = valid[index + 1];
    const end = finiteTime(word.endMs);
    if (end == null || end < word.timeMs) {
      const estimate = estimatedWordEndMs(word);
      word.endMs = next && next.timeMs > word.timeMs ? Math.min(next.timeMs, estimate) : estimate;
    }
  }
  return valid;
}

/**
 * Which word is being sung and how far into it.
 *
 * Overlapping timestamps (harmonies, backing ad-libs) are handled by always
 * choosing the word that started last: the highlight moves forward at every
 * start time and never flickers back. A word with no end holds at fraction 1
 * until the next word starts.
 */
export function wordStateAt(words: ReadonlyArray<LyricWord>, positionMs: number): WordState {
  if (words.length === 0) return { index: -1, fraction: 0 };
  const first = words[0];
  if (!first || positionMs < first.timeMs) return { index: -1, fraction: 0 };

  let low = 0;
  let high = words.length - 1;
  let index = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const word = words[mid];
    if (word && word.timeMs <= positionMs) {
      index = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  const word = words[index];
  if (!word) return { index: -1, fraction: 0 };
  const next = words[index + 1];
  let end = finiteTime(word.endMs);
  if (end == null || end < word.timeMs) {
    const estimate = estimatedWordEndMs(word);
    end = next && next.timeMs > word.timeMs ? Math.min(next.timeMs, estimate) : estimate;
  }
  if (end <= word.timeMs) return { index, fraction: positionMs >= word.timeMs ? 1 : 0 };
  const fraction = Math.min(1, Math.max(0, (positionMs - word.timeMs) / (end - word.timeMs)));
  return { index, fraction };
}

/**
 * Visual window of a line: its explicit end, else a bounded estimate capped by
 * the next line's start. The next line can shorten the animation but never
 * stretch it across a long instrumental gap. Derived only for display; nothing
 * is written back.
 */
export function lineWindow(
  line: Pick<LyricLine, 'timeMs' | 'endMs' | 'text'>,
  nextLineStartMs?: number
): { startMs: number; endMs: number } {
  const startMs = line.timeMs;
  const explicit = finiteTime(line.endMs);
  if (explicit != null && explicit > startMs) return { startMs, endMs: explicit };
  const estimate = estimatedLineEndMs(line);
  const next = finiteTime(nextLineStartMs);
  return { startMs, endMs: next != null && next > startMs ? Math.min(next, estimate) : estimate };
}

/** 0..1 progress through a line, clamped. */
export function lineProgressAt(
  line: Pick<LyricLine, 'timeMs' | 'endMs' | 'text'>,
  positionMs: number,
  nextLineStartMs?: number
): number {
  const { startMs, endMs } = lineWindow(line, nextLineStartMs);
  if (positionMs <= startMs) return 0;
  if (positionMs >= endMs) return 1;
  return (positionMs - startMs) / (endMs - startMs);
}

/** A line only counts as word-synced when at least two words are timed. */
export function hasUsefulWordTiming(line: LyricLine): boolean {
  if (!Array.isArray(line.words)) return false;
  return line.words.filter((word) => Number.isFinite(word.timeMs)).length >= 2;
}

/**
 * What kind of synchronization the data actually supports. A document is only
 * labelled word-synced when at least half of its sung lines carry word timing -
 * a stray word-timed metadata line must not overstate a line-synced document.
 */
export function synchronizationLevel(
  lyrics: Pick<TrackLyrics, 'synced' | 'lines' | 'plain'> | null | undefined
): LyricsSyncLevel {
  if (!lyrics || lyrics.lines.length === 0) return 'static';
  if (!lyrics.synced) return 'static';
  const sung = lyrics.lines.filter((line) => !line.instrumental && line.text.trim().length > 0);
  if (sung.length === 0) return 'line';
  const wordTimed = sung.filter(hasUsefulWordTiming).length;
  return wordTimed * 2 >= sung.length ? 'word' : 'line';
}

/**
 * Coarse quality ladder used by the cache: 0 = nothing, 1 = static/plain,
 * 2 = line-synced, 3 = word/syllable-synced. It is derived from the data, so a
 * line-only document can never be labelled word-synced by mistake.
 */
export function lyricsQualityRank(
  lyrics: Pick<TrackLyrics, 'synced' | 'lines' | 'plain'> | null | undefined
): 0 | 1 | 2 | 3 {
  if (!lyrics) return 0;
  const level = synchronizationLevel(lyrics);
  if (level === 'word') return 3;
  if (level === 'line') return 2;
  return lyrics.plain || lyrics.lines.length > 0 ? 1 : 0;
}

/** True when a candidate is a genuine upgrade over what is cached. */
export function isBetterLyrics(
  candidate: Pick<TrackLyrics, 'synced' | 'lines' | 'plain'> | null | undefined,
  current: Pick<TrackLyrics, 'synced' | 'lines' | 'plain'> | null | undefined
): boolean {
  return lyricsQualityRank(candidate) > lyricsQualityRank(current);
}

/**
 * Largest deviation from 1x accepted as genuine playback. The player has no
 * speed control, so a bigger apparent rate is a seek, a track change or a
 * stale tick - re-anchor at 1x instead of extrapolating wildly.
 */
export const MAX_PLAUSIBLE_PLAYBACK_RATE = 1.25;
export const MIN_PLAUSIBLE_PLAYBACK_RATE = 0.75;

/**
 * Playback rate estimated from two position samples. Seeks (backwards, a large
 * forward jump, or a small forward seek that looks like 2x+) reset to 1x.
 */
export function estimatePlaybackRate(previous: ProgressSample, next: ProgressSample): number {
  const dt = next.atMs - previous.atMs;
  const delta = next.positionMs - previous.positionMs;
  if (!Number.isFinite(dt) || dt <= 0) return 1;
  if (!Number.isFinite(delta) || delta < 0) return 1;
  // A real 1x tick advances by dt; allow a quarter-second of jitter so a
  // slightly late native callback still estimates 1x, but a +1s jump over a
  // 500ms tick is recognised as a seek instead of 3x playback.
  const tolerance = Math.max(120, dt * 0.25);
  if (Math.abs(delta - dt) > tolerance) return 1;
  const rate = delta / dt;
  if (
    !Number.isFinite(rate) ||
    rate < MIN_PLAUSIBLE_PLAYBACK_RATE ||
    rate > MAX_PLAUSIBLE_PLAYBACK_RATE
  ) {
    return 1;
  }
  return Math.round(rate * 100) / 100;
}

/** Position extrapolated from an anchor, bounded so a stalled tick can't run away. */
export function extrapolatePosition(
  anchor: ProgressSample & { rate: number },
  nowMs: number,
  maxAheadMs = 600
): number {
  const elapsed = Math.min(Math.max(0, nowMs - anchor.atMs), maxAheadMs);
  return anchor.positionMs + elapsed * anchor.rate;
}

export interface PlaybackAnchor extends ProgressSample {
  rate: number;
}

/**
 * Next smoothing anchor for a progress sample. A discontinuity (explicit seek,
 * track change, pause/resume) re-anchors at 1x; otherwise the rate is estimated
 * from the previous sample, with implausible jumps treated as seeks.
 */
export function nextPlaybackAnchor(
  previous: PlaybackAnchor | null,
  sample: ProgressSample,
  discontinuity = false
): PlaybackAnchor {
  if (!previous || discontinuity) return { ...sample, rate: 1 };
  return { ...sample, rate: estimatePlaybackRate(previous, sample) };
}
