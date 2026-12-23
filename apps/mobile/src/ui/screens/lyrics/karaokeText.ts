/**
 * Text splitting for the karaoke highlight.
 *
 * Splitting a run into per-character React Native `Text` nodes is only safe
 * for scripts whose characters render independently. Arabic (and every other
 * joining/RTL or complex script) shapes contextually: a letter's glyph depends
 * on its neighbours, so rendering `ب` `ش` `و` as separate text nodes displays
 * disconnected letters instead of the shaped word. For those scripts the
 * caller must keep the complete run intact and animate its colour/opacity;
 * this module owns that decision and the grapheme splitting used elsewhere.
 *
 * Pure functions only: no React, no platform APIs beyond Intl.Segmenter.
 */

/**
 * Scripts where per-character splitting can break shaping, joining or
 * bidirectional ordering. Deliberately broad: a false positive only makes the
 * highlight less granular (whole run), while a false negative corrupts text.
 * Latin, Greek, Cyrillic and CJK stay splittable.
 */
// The ranges intentionally cover whole script blocks, including combining
// marks and joiners: any character that can participate in shaping must make
// the run whole. The rule's "misleading character class" warning is about
// matching user-visible clusters, which is exactly what this guard avoids.
const SHAPING_SENSITIVE =
  // eslint-disable-next-line no-misleading-character-class
  /[\u0590-\u08FF\u0900-\u0DFF\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u1800-\u18AF\u1A00-\u1AAF\u1B00-\u1B7F\uA800-\uA82F\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** True when the run must be rendered whole to keep its shaping correct. */
export function isShapingSensitive(text: string): boolean {
  return SHAPING_SENSITIVE.test(text);
}

const GRAPHEME_CACHE_LIMIT = 256;
/** Results are shared: callers must treat the returned array as read-only. */
const graphemeCache = new Map<string, string[]>();

/** Grapheme clusters when the engine supports them, code points otherwise. */
export function splitGraphemes(text: string): string[] {
  const cached = graphemeCache.get(text);
  if (cached) return cached;
  const units = segmentGraphemes(text);
  // The karaoke clock runs this on every frame for the active line (and the
  // current word): segmenting is the expensive part, the split is stable for
  // the lifetime of the line. Bounded so a long lyrics document cannot grow
  // the cache forever; oldest entries are evicted first.
  if (graphemeCache.size >= GRAPHEME_CACHE_LIMIT) {
    const oldest = graphemeCache.keys().next().value;
    if (oldest !== undefined) graphemeCache.delete(oldest);
  }
  graphemeCache.set(text, units);
  return units;
}

function segmentGraphemes(text: string): string[] {
  const segmenter = graphemeSegmenter();
  if (!segmenter) return Array.from(text);
  try {
    return Array.from(segmenter.segment(text), (part) => part.segment);
  } catch {
    return Array.from(text);
  }
}

interface GraphemeSegmenter {
  segment(input: string): Iterable<{ segment: string }>;
}

let cachedSegmenter: GraphemeSegmenter | null | undefined;

/** One Intl.Segmenter per process: constructing it per line was the hot cost. */
function graphemeSegmenter(): GraphemeSegmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    const Segmenter = (
      Intl as unknown as {
        Segmenter?: new (locale?: string, options?: { granularity: string }) => GraphemeSegmenter;
      }
    ).Segmenter;
    cachedSegmenter = Segmenter ? new Segmenter(undefined, { granularity: 'grapheme' }) : null;
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

export interface HighlightSegments {
  /** Fully sung text, in logical order. */
  sung: string;
  /** The grapheme currently being sung ('' when the run is complete). */
  current: string;
  /** Not-yet-sung text, in logical order. */
  pending: string;
  /** 0..1 progress inside `current`. */
  sub: number;
}

/**
 * Splits a run at `progress` for progressive highlighting. Returns `null` for
 * shaping-sensitive text: the caller must render the whole run and interpolate
 * its style instead of splitting it. Never reverses the string; bidi order is
 * left to the platform.
 */
export function highlightSegments(text: string, progress: number): HighlightSegments | null {
  if (isShapingSensitive(text)) return null;
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const units = splitGraphemes(text);
  if (units.length === 0) return { sung: '', current: '', pending: '', sub: 0 };
  const scaled = clamped * units.length;
  const cut = Math.min(units.length, Math.floor(scaled));
  const sub = cut < units.length ? scaled - cut : 1;
  return {
    sung: units.slice(0, cut).join(''),
    current: units[cut] ?? '',
    pending: units.slice(cut + 1).join(''),
    sub,
  };
}

/**
 * Opacity of a whole shaping-sensitive run at `progress`, interpolated between
 * `from` and `to`. Used instead of a per-letter fill so Arabic keeps its shaped
 * glyphs for the entire animation.
 */
export function interpolateAlpha(progress: number, from = 0.45, to = 1): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return from + (to - from) * clamped;
}
