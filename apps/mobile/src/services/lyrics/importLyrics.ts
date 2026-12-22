/**
 * Timed-lyrics parsing and import: TTML (Apple Music / AMLL style), plain LRC
 * and enhanced LRC.
 *
 * The parsers are deliberately defensive: unknown markup is ignored, malformed
 * spans are flushed instead of dropped, and a document with no timed lines
 * yields null. Word timing is only attached when the source actually carries
 * it - line-only sources never gain invented word boundaries.
 */
import type { LyricLine, LyricWord, TrackLyrics } from '@sinc/shared';

/** Hard cap on an imported document; a lyrics file larger than this is not one. */
export const MAX_LYRICS_DOCUMENT_BYTES = 5 * 1024 * 1024;

/** Longest timestamp a lyrics document may carry (24 hours), in ms. */
export const MAX_LYRICS_TIME_MS = 24 * 60 * 60 * 1000;

/**
 * UTF-8 byte length. `String#length` counts UTF-16 code units, so a document of
 * emoji or CJK text would slip past a byte-based limit if compared directly.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * XML code points that JavaScript can represent. Surrogate halves and values
 * above U+10FFFF make `String.fromCodePoint` throw, so they are rejected before
 * the call and the malformed entity is left as literal text.
 */
function isXmlCodePoint(value: number): boolean {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) return false;
  if (value >= 0xd800 && value <= 0xdfff) return false;
  return (
    value === 0x9 ||
    value === 0xa ||
    value === 0xd ||
    (value >= 0x20 && value <= 0xd7ff) ||
    (value >= 0xe000 && value <= 0xfffd) ||
    value >= 0x10000
  );
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (/^#x/i.test(code)) {
      const value = Number.parseInt(code.slice(2), 16);
      return isXmlCodePoint(value) ? String.fromCodePoint(value) : match;
    }
    if (code.startsWith('#')) {
      const value = Number.parseInt(code.slice(1), 10);
      return isXmlCodePoint(value) ? String.fromCodePoint(value) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** Collapses whitespace runs but keeps one leading/trailing space for word joins. */
function normalizeInline(text: string): string {
  return decodeEntities(text).replace(/\s+/g, ' ');
}

function clean(text: string): string {
  return normalizeInline(text).trim();
}

/** Scripts written without spaces between words; never inject one there. */
const NO_SPACE_SCRIPT =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u0e00-\u0e7f\u1000-\u109f]/;
const CLOSING_PUNCTUATION = /^[.,!?;:)\]}、。！？…」』】〉》]/;
const OPENING_PUNCTUATION = /[({[「『【〈《]$/;

/** Joins two text fragments, adding a space only where the script wants one. */
function joinText(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  if (/\s$/.test(left) || /^\s/.test(right)) return left + right;
  const leftChar = left.slice(-1);
  const rightChar = right.slice(0, 1);
  if (NO_SPACE_SCRIPT.test(leftChar) && NO_SPACE_SCRIPT.test(rightChar)) return left + right;
  if (CLOSING_PUNCTUATION.test(rightChar) || OPENING_PUNCTUATION.test(leftChar)) {
    return left + right;
  }
  return `${left} ${right}`;
}

function attr(attributes: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*["']([^"']*)["']`, 'i');
  return re.exec(attributes)?.[1];
}

/** TTML times: seconds ("12.5"), clock ("1:02.5", "00:01:02.500"), ms suffix. */
export function parseTtmlTime(value: string | undefined | null): number | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;
  let ms: number;
  const numeric = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i.exec(text);
  if (numeric) {
    const amount = Number(numeric[1]);
    const unit = (numeric[2] ?? 's').toLowerCase();
    const factor = unit === 'ms' ? 1 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 1000;
    ms = Math.round(amount * factor);
  } else {
    const parts = text.split(':').map((part) => Number(part));
    if (parts.some((part) => !Number.isFinite(part))) return null;
    if (parts.length === 3) {
      ms = Math.round(((parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0)) * 1000);
    } else if (parts.length === 2) {
      ms = Math.round(((parts[0] ?? 0) * 60 + (parts[1] ?? 0)) * 1000);
    } else {
      return null;
    }
  }
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_LYRICS_TIME_MS) return null;
  return ms;
}

interface SpanFrame {
  start: number | null;
  end: number | null;
  background: boolean;
  translation: boolean;
  romanization: boolean;
  speaker?: string;
  text: string;
  /** A timed lead child owns the text; the parent must not emit a duplicate. */
  timedChild: boolean;
}

function roleOf(attributes: string): 'background' | 'translation' | 'romanization' | null {
  if (/ttm:role\s*=\s*["']x-bg|ttm:role\s*=\s*["']bg|role\s*=\s*["']background/i.test(attributes)) {
    return 'background';
  }
  if (/ttm:role\s*=\s*["']x-translation|role\s*=\s*["']translation/i.test(attributes)) {
    return 'translation';
  }
  if (
    /ttm:role\s*=\s*["']x-roman|role\s*=\s*["']roman|role\s*=\s*["']transliteration/i.test(
      attributes
    )
  ) {
    return 'romanization';
  }
  return null;
}

interface ParsedLineBody {
  text: string;
  words: LyricWord[];
  background: LyricWord[];
  translation: string;
  romanization: string;
}

/** Walks a <p> body with a span stack so nested spans keep their text once. */
function parseLineBody(body: string, lineSpeaker?: string): ParsedLineBody {
  const words: LyricWord[] = [];
  const background: LyricWord[] = [];
  let translation = '';
  let romanization = '';
  const stack: SpanFrame[] = [];
  let outer = '';

  const pushText = (chunk: string): void => {
    if (stack.length > 0) stack[stack.length - 1].text += chunk;
    else outer += chunk;
  };

  const appendPart = (current: string, text: string): string => joinText(current, text);

  const closeFrame = (frame: SpanFrame): void => {
    const raw = normalizeInline(frame.text);
    const text = raw.trim();
    const parent = stack[stack.length - 1];

    if (frame.translation) {
      if (text) translation = appendPart(translation, text);
      return;
    }
    if (frame.romanization) {
      if (text) romanization = appendPart(romanization, text);
      return;
    }
    if (frame.background) {
      if (frame.start != null && parent?.background) parent.timedChild = true;
      if (frame.start != null && !frame.timedChild && text) {
        background.push({
          timeMs: frame.start,
          ...(frame.end != null ? { endMs: frame.end } : {}),
          text: raw,
          background: true,
          ...(frame.speaker ? { speaker: frame.speaker } : {}),
        });
      } else if (frame.start == null && raw) {
        // Untimed background text is not a timed unit; keep the words in the
        // line text rather than dropping them.
        if (parent) parent.text += raw;
        else outer += raw;
      }
      return;
    }

    if (frame.start != null && !frame.timedChild && text) {
      words.push({
        timeMs: frame.start,
        ...(frame.end != null ? { endMs: frame.end } : {}),
        text: raw,
        ...(frame.speaker ? { speaker: frame.speaker } : {}),
      });
    }

    if (frame.start != null && parent) parent.timedChild = true;

    if (parent) parent.text += raw;
    else outer += raw;
  };

  const tokenRe = /<span\b([^>]*)>|<\/span\s*>|<br\s*\/?>|([^<]+)/gi;
  let token: RegExpExecArray | null;
  while ((token = tokenRe.exec(body))) {
    const raw = token[0];
    if (token[1] !== undefined) {
      const attributes = token[1];
      const role = roleOf(attributes);
      const parent = stack[stack.length - 1];
      stack.push({
        start: parseTtmlTime(attr(attributes, 'begin')),
        end: parseTtmlTime(attr(attributes, 'end')),
        background: role === 'background' || parent?.background === true,
        translation: role === 'translation',
        romanization: role === 'romanization',
        speaker: attr(attributes, 'ttm:agent') ?? parent?.speaker ?? lineSpeaker,
        text: '',
        timedChild: false,
      });
    } else if (/^<\/span/i.test(raw)) {
      const frame = stack.pop();
      if (frame) closeFrame(frame);
    } else if (/^<br/i.test(raw)) {
      pushText(' ');
    } else if (token[2] !== undefined) {
      pushText(token[2]);
    }
  }
  // Malformed input: flush anything left open rather than dropping it.
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame) closeFrame(frame);
  }

  return { text: clean(outer), words, background, translation, romanization };
}

/** Sorts timed entries, drops invalid ones and fills missing ends. */
export function normalizeWordTimings(
  entries: LyricWord[],
  fallbackEnd: number | null
): LyricWord[] {
  const valid = entries
    .filter(
      (entry) => entry.text.trim().length > 0 && Number.isFinite(entry.timeMs) && entry.timeMs >= 0
    )
    .map((entry) => ({ ...entry }))
    .sort((a, b) => a.timeMs - b.timeMs);
  for (let index = 0; index < valid.length; index += 1) {
    const word = valid[index];
    if (!word) continue;
    const next = valid[index + 1];
    if (word.endMs == null || !Number.isFinite(word.endMs) || word.endMs < word.timeMs) {
      word.endMs =
        next && next.timeMs > word.timeMs
          ? next.timeMs
          : fallbackEnd != null && fallbackEnd > word.timeMs
            ? fallbackEnd
            : undefined;
    }
  }
  return valid;
}

/**
 * Re-attaches separator text (spaces, punctuation) that has no timing of its
 * own to the nearest timed unit, so rendering the word list never loses
 * characters. Returns null when an untimed gap contains actual words or the
 * timed units cannot be found in order - the caller then keeps the line
 * line-synced instead of showing a misleading partial word track.
 */
export function coverLineText(text: string, words: LyricWord[]): LyricWord[] | null {
  if (words.length === 0) return null;
  const normalizedText = text.replace(/\s+/g, ' ').trim();
  if (!normalizedText) return null;
  const hasWords = (value: string): boolean => /[\p{L}\p{N}]/u.test(value);
  const out: LyricWord[] = [];
  let cursor = 0;
  for (const word of words) {
    const needle = word.text.replace(/\s+/g, ' ').trim();
    if (!needle) continue;
    const at = normalizedText.indexOf(needle, cursor);
    if (at < 0) return null;
    const gap = normalizedText.slice(cursor, at);
    if (hasWords(gap)) return null;
    if (gap && out.length > 0) {
      const previous = out[out.length - 1];
      if (previous) previous.text += gap;
    }
    out.push({ ...word, text: (out.length === 0 ? gap : '') + needle });
    cursor = at + needle.length;
  }
  if (out.length === 0) return null;
  const tail = normalizedText.slice(cursor);
  if (hasWords(tail)) return null;
  if (tail) {
    const last = out[out.length - 1];
    if (last) last.text += tail;
  }
  return out;
}

/** True when a line carries at least one usable word timestamp. */
export function lineHasWordTiming(line: LyricLine): boolean {
  return Array.isArray(line.words) && line.words.some((word) => Number.isFinite(word.timeMs));
}

export interface ParsedTtmlDocument {
  lines: LyricLine[];
  language?: string;
}

/** Apple-style TTML: <p begin end> lines containing timed <span> words. */
export function parseTtmlDocument(ttml: string): ParsedTtmlDocument {
  const lines: LyricLine[] = [];
  const rootLanguage = /<tt\b[^>]*xml:lang\s*=\s*["']([^"']+)["']/i.exec(ttml)?.[1];
  // Comments can contain fake <p> tags; an unclosed comment is cut off.
  const xml = ttml.replace(/<!--[\s\S]*?-->/g, '').replace(/<!--[\s\S]*$/, '');
  // The closing tag is optional: malformed/incomplete documents still yield
  // their timed paragraphs instead of silently losing every line.
  const pRe = /<p\b([^>]*)>([\s\S]*?)(?=<\/p\s*>|<p\b|$)/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRe.exec(xml))) {
    const attributes = pMatch[1] ?? '';
    const start = parseTtmlTime(attr(attributes, 'begin'));
    const end = parseTtmlTime(attr(attributes, 'end'));
    const speaker = attr(attributes, 'ttm:agent');
    const { text, words, background, translation, romanization } = parseLineBody(
      pMatch[2] ?? '',
      speaker
    );
    const role = roleOf(attributes);

    // Translation/romanization paragraphs belong to the line before them.
    if (role === 'translation') {
      const last = lines[lines.length - 1];
      if (last && text) last.translation = text;
      continue;
    }
    if (role === 'romanization') {
      const last = lines[lines.length - 1];
      if (last && text) last.romanization = text;
      continue;
    }

    // A paragraph without begin still has real child timings sometimes; using
    // the earliest child start is not an invented timestamp.
    const firstTimed = Math.min(
      ...[...words, ...background]
        .map((entry) => entry.timeMs)
        .filter((time) => Number.isFinite(time) && time >= 0)
    );
    const lineStart = start ?? (Number.isFinite(firstTimed) && firstTimed >= 0 ? firstTimed : null);
    if (lineStart == null) continue;
    const lineEnd = end != null && end > lineStart ? end : undefined;

    const timedWords = normalizeWordTimings(words, lineEnd ?? null);
    const coveredWords = timedWords.length > 0 ? coverLineText(text, timedWords) : null;
    const timedBackground = normalizeWordTimings(background, lineEnd ?? null);
    const instrumental = !text || /^[♪♫.\s]+$/.test(text);
    lines.push({
      timeMs: lineStart,
      text,
      ...(lineEnd != null ? { endMs: lineEnd } : {}),
      ...(coveredWords && coveredWords.length > 0 ? { words: coveredWords } : {}),
      ...(timedBackground.length > 0 ? { background: timedBackground } : {}),
      ...(translation ? { translation } : {}),
      ...(romanization ? { romanization } : {}),
      ...(speaker ? { speaker } : {}),
      ...(instrumental ? { instrumental: true } : {}),
    });
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);

  // Same timestamp + text can be emitted twice by malformed documents; keep
  // the richer entry rather than rendering the line twice.
  const deduped: LyricLine[] = [];
  for (const line of lines) {
    const previous = deduped[deduped.length - 1];
    if (previous && previous.timeMs === line.timeMs && previous.text === line.text) {
      deduped[deduped.length - 1] = {
        ...previous,
        ...line,
        words: line.words ?? previous.words,
        background: line.background ?? previous.background,
      };
      continue;
    }
    deduped.push(line);
  }
  return { lines: deduped, ...(rootLanguage ? { language: rootLanguage } : {}) };
}

export function parseTtml(ttml: string): LyricLine[] {
  return parseTtmlDocument(ttml).lines;
}

function lrcTime(minutes: string, seconds: string, fraction?: string): number {
  const frac = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0;
  return Number(minutes) * 60_000 + Number(seconds) * 1000 + frac;
}

const LINE_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const OFFSET_TAG = /\[offset:\s*([+-]?\d+)\s*\]/i;

function readOffset(lrc: string): number {
  const match = OFFSET_TAG.exec(lrc);
  const value = match ? Number(match[1]) : 0;
  return Number.isFinite(value) ? value : 0;
}

/** Enhanced LRC body: `[00:12.34]Hello <00:12.50>world`. */
function parseEnhancedLine(
  raw: string,
  lineTime: number,
  offset: number,
  withWords: boolean
): { text: string; words?: LyricWord[] } | null {
  // Only the leading timestamp tags are metadata; a later "]" may be lyric text.
  LINE_TAG.lastIndex = 0;
  let lastTag: RegExpExecArray | null = null;
  let tag: RegExpExecArray | null;
  while ((tag = LINE_TAG.exec(raw))) lastTag = tag;
  const rest = raw.slice(lastTag ? lastTag.index + lastTag[0].length : 0);
  if (!rest.trim()) return null;

  WORD_TAG.lastIndex = 0;
  const parts: Array<{ at: number; text: string }> = [];
  let cursor = 0;
  let at = lineTime;
  let match: RegExpExecArray | null;
  let hasWordStamps = false;
  while ((match = WORD_TAG.exec(rest))) {
    hasWordStamps = true;
    const chunk = rest.slice(cursor, match.index);
    if (chunk.trim()) parts.push({ at, text: chunk });
    at = lrcTime(match[1] ?? '0', match[2] ?? '0', match[3]);
    cursor = WORD_TAG.lastIndex;
  }
  const tail = rest.slice(cursor);
  if (tail.trim()) parts.push({ at, text: tail });

  if (parts.length === 0) return null;

  const text = clean(parts.map((part) => part.text).join(''));
  if (!text) return null;

  if (!withWords || !hasWordStamps || parts.length < 2) return { text };

  const words: LyricWord[] = parts.map((part, index) => {
    const next = parts[index + 1];
    return {
      timeMs: Math.max(0, part.at + offset),
      ...(next ? { endMs: Math.max(0, next.at + offset) } : {}),
      text: part.text,
    };
  });
  // Trim the outer edges only; inner spaces are the original separators.
  const first = words[0];
  if (first) first.text = first.text.replace(/^\s+/, '');
  const last = words[words.length - 1];
  if (last) last.text = last.text.replace(/\s+$/, '');
  return { text, words: words.filter((word) => word.text.length > 0) };
}

/**
 * Enhanced LRC: keeps inline word timestamps, supports several line stamps on
 * one row and the `[offset:ms]` metadata tag.
 */
export function parseEnhancedLrc(lrc: string): LyricLine[] {
  const offset = readOffset(lrc);
  const lines: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    LINE_TAG.lastIndex = 0;
    const stamps: number[] = [];
    let stamp: RegExpExecArray | null;
    while ((stamp = LINE_TAG.exec(raw))) {
      stamps.push(lrcTime(stamp[1] ?? '0', stamp[2] ?? '0', stamp[3]));
    }
    if (stamps.length === 0) continue;
    stamps.forEach((time, index) => {
      // Word stamps are absolute; only the first line stamp owns them.
      const parsed = parseEnhancedLine(raw, time, offset, index === 0);
      if (!parsed) return;
      lines.push({
        timeMs: Math.max(0, time + offset),
        text: parsed.text,
        ...(parsed.words && parsed.words.length > 1 ? { words: parsed.words } : {}),
      });
    });
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

/**
 * Plain LRC (possibly with several timestamps per row). Returns timed lines;
 * a document with no timed rows returns [].
 */
export function parsePlainLrc(lrc: string): LyricLine[] {
  const offset = readOffset(lrc);
  const lines: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    LINE_TAG.lastIndex = 0;
    const stamps: number[] = [];
    let stamp: RegExpExecArray | null;
    let lastTagEnd = 0;
    while ((stamp = LINE_TAG.exec(raw))) {
      stamps.push(lrcTime(stamp[1] ?? '0', stamp[2] ?? '0', stamp[3]));
      lastTagEnd = stamp.index + stamp[0].length;
    }
    if (stamps.length === 0) continue;
    const text = raw.slice(lastTagEnd).trim();
    if (!text) continue;
    for (const time of stamps) {
      lines.push({ timeMs: Math.max(0, time + offset), text });
    }
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

/** True when an LRC document carries inline `<mm:ss.xx>` word stamps. */
export function hasWordStamps(lrc: string): boolean {
  WORD_TAG.lastIndex = 0;
  return WORD_TAG.test(lrc);
}

/**
 * Parses either format and wraps it as a cacheable TrackLyrics, or null.
 * TTML keeps its full word timing; LRC keeps enhanced word stamps when present.
 */
export function parseTimedLyrics(raw: string, trackId: string): TrackLyrics | null {
  if (utf8ByteLength(raw) > MAX_LYRICS_DOCUMENT_BYTES) return null;
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return null;

  if (text.startsWith('<')) {
    const document = parseTtmlDocument(text);
    if (document.lines.length === 0) return null;
    return {
      trackId,
      provider: 'imported',
      synced: true,
      lines: document.lines,
      ...(document.language ? { language: document.language } : {}),
    };
  }

  const lines = hasWordStamps(text) ? parseEnhancedLrc(text) : parsePlainLrc(text);
  if (lines.length === 0) return null;
  return { trackId, provider: 'imported', synced: true, lines };
}
