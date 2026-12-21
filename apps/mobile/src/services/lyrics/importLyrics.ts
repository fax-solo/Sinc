/**
 * Timed-lyrics import: TTML (Apple Music style) and enhanced LRC.
 *
 * Turns a user-provided file into the same TrackLyrics shape LRCLIB uses, with
 * per-word timing when the file carries it. Parsing is defensive: unknown
 * markup is ignored and a file with no timed lines yields null.
 */
import type { LyricLine, LyricWord, TrackLyrics } from '@sinc/shared';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, code: string) => {
    if (/^#x/i.test(code)) {
      const value = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(value) ? String.fromCodePoint(value) : match;
    }
    if (code.startsWith('#')) {
      const value = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(value) ? String.fromCodePoint(value) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

function clean(text: string): string {
  return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

function attr(attributes: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, 'i');
  return re.exec(attributes)?.[1];
}

/** TTML times: seconds ("12.5"), clock ("1:02.5", "00:01:02.500"), ms suffix. */
export function parseTtmlTime(value: string | undefined | null): number | null {
  if (!value) return null;
  const text = value.trim();
  if (!text) return null;
  const numeric = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i.exec(text);
  if (numeric) {
    const amount = Number(numeric[1]);
    const unit = (numeric[2] ?? 's').toLowerCase();
    const factor = unit === 'ms' ? 1 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 1000;
    return Math.round(amount * factor);
  }
  const parts = text.split(':').map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  return null;
}

interface SpanFrame {
  start: number | null;
  end: number | null;
  background: boolean;
  translation: boolean;
  text: string;
}

function isBackgroundAttributes(attributes: string): boolean {
  return /ttm:role\s*=\s*["']x-bg|ttm:role\s*=\s*["']bg|role\s*=\s*["']background/i.test(
    attributes
  );
}

function isTranslationAttributes(attributes: string): boolean {
  return /ttm:role\s*=\s*["']x-translation|role\s*=\s*["']translation/i.test(attributes);
}

/** Walks a <p> body with a span stack so nested spans keep their text once. */
function parseLineBody(body: string): {
  text: string;
  words: LyricWord[];
  background: LyricWord[];
  translation: string;
} {
  const words: LyricWord[] = [];
  const background: LyricWord[] = [];
  let translation = '';
  const stack: SpanFrame[] = [];
  let outer = '';

  const pushText = (chunk: string): void => {
    if (stack.length > 0) stack[stack.length - 1].text += chunk;
    else outer += chunk;
  };

  const closeFrame = (frame: SpanFrame): void => {
    const text = clean(frame.text);
    if (!text) return;
    if (frame.translation) {
      translation = translation ? `${translation} ${text}` : text;
      return;
    }
    if (frame.background) {
      background.push({
        timeMs: frame.start ?? 0,
        endMs: frame.end ?? undefined,
        text,
      });
      return;
    }
    if (stack.length > 0) stack[stack.length - 1].text += ` ${text} `;
    else outer += ` ${text} `;
    if (frame.start != null) {
      words.push({ timeMs: frame.start, endMs: frame.end ?? undefined, text });
    }
  };

  const tokenRe = /<span\b([^>]*)>|<\/span\s*>|<br\s*\/?>|([^<]+)/gi;
  let token: RegExpExecArray | null;
  while ((token = tokenRe.exec(body))) {
    const raw = token[0];
    if (token[1] !== undefined) {
      stack.push({
        start: parseTtmlTime(attr(token[1], 'begin')),
        end: parseTtmlTime(attr(token[1], 'end')),
        background: isBackgroundAttributes(token[1]),
        translation: isTranslationAttributes(token[1]),
        text: '',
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

  return { text: clean(outer), words, background, translation };
}

/** Sorts timed entries and fills missing ends from the next entry or the line. */
function fillWordEnds(entries: LyricWord[], fallbackEnd: number | null): void {
  entries.sort((a, b) => a.timeMs - b.timeMs);
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index].endMs == null) {
      entries[index].endMs = entries[index + 1]?.timeMs ?? fallbackEnd ?? undefined;
    }
  }
}

/**
 * A provider span can hold several words ("Hello world"). Splitting keeps the
 * span's real window but gives each word its proportional share, so the glow
 * moves word by word instead of jumping over the whole phrase.
 */
function splitTimedWords(words: LyricWord[]): LyricWord[] {
  const out: LyricWord[] = [];
  for (const word of words) {
    const parts = word.text.split(/\s+/).filter(Boolean);
    if (parts.length <= 1) {
      out.push(word);
      continue;
    }
    const start = word.timeMs;
    const end = word.endMs ?? start + parts.length * 300;
    const step = Math.max(1, (end - start) / parts.length);
    parts.forEach((text, index) => {
      out.push({
        timeMs: Math.round(start + step * index),
        endMs: Math.round(start + step * (index + 1)),
        text,
      });
    });
  }
  return out;
}

/** Apple-style TTML: <p begin end> lines containing timed <span> words. */
export function parseTtml(ttml: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRe.exec(ttml))) {
    const attributes = pMatch[1] ?? '';
    const start = parseTtmlTime(attr(attributes, 'begin'));
    const end = parseTtmlTime(attr(attributes, 'end'));
    const { text, words, background, translation } = parseLineBody(pMatch[2] ?? '');
    // A translation paragraph belongs to the line before it.
    if (isTranslationAttributes(attributes)) {
      const last = lines[lines.length - 1];
      if (last && text) last.translation = text;
      continue;
    }
    if (start == null || !text) continue;
    for (const entry of background) {
      if (entry.timeMs <= 0) entry.timeMs = start;
    }
    fillWordEnds(words, end);
    fillWordEnds(background, end);
    const timedWords = splitTimedWords(words);
    lines.push({
      timeMs: start,
      text,
      ...(end != null ? { endMs: end } : {}),
      ...(timedWords.length > 1 ? { words: timedWords } : {}),
      ...(background.length > 0 ? { background } : {}),
      ...(translation ? { translation } : {}),
    });
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

function lrcTime(match: RegExpExecArray): number {
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const frac = match[3] ? Number(match[3].padEnd(3, '0')) : 0;
  return minutes * 60_000 + seconds * 1000 + frac;
}

/**
 * Enhanced LRC: a line stamp plus optional inline word stamps
 * `[00:12.34]Hello <00:12.50>world`.
 */
export function parseEnhancedLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const lineRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
  const wordRe = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

  for (const raw of lrc.split('\n')) {
    const lineMatch = lineRe.exec(raw);
    if (!lineMatch) continue;
    const lineTime = lrcTime(lineMatch as RegExpExecArray);
    const rest = raw.slice((lineMatch.index ?? 0) + lineMatch[0].length);

    wordRe.lastIndex = 0;
    const parts: Array<{ at: number; text: string }> = [];
    let cursor = 0;
    let at = lineTime;
    let match: RegExpExecArray | null;
    let hasWordStamps = false;
    while ((match = wordRe.exec(rest))) {
      hasWordStamps = true;
      const chunk = rest.slice(cursor, match.index);
      if (chunk.trim()) parts.push({ at, text: chunk });
      at = lrcTime(match);
      cursor = wordRe.lastIndex;
    }
    const tail = rest.slice(cursor);
    if (tail.trim()) parts.push({ at, text: tail });

    const text = clean(parts.map((part) => part.text).join(''));
    if (!text) continue;
    const words: LyricWord[] = parts
      .map((part, index) => ({
        timeMs: part.at,
        endMs: parts[index + 1]?.at,
        text: clean(part.text),
      }))
      .filter((word) => word.text.length > 0);
    const timedWords = splitTimedWords(words);
    lines.push({
      timeMs: lineTime,
      text,
      ...(hasWordStamps && timedWords.length > 1 ? { words: timedWords } : {}),
    });
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

/** Parses either format and wraps it as a cacheable TrackLyrics, or null. */
export function parseTimedLyrics(raw: string, trackId: string): TrackLyrics | null {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  const lines = text.startsWith('<') ? parseTtml(text) : parseEnhancedLrc(text);
  if (lines.length === 0) return null;
  return {
    trackId,
    provider: 'imported',
    synced: true,
    lines,
  };
}
