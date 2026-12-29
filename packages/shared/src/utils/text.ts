/**
 * Text normalization and script helpers shared across mobile and server.
 * Handles Unicode NFKD decomposition, diacritics stripping, Arabic letter folding,
 * punctuation normalization, and script detection.
 */

/** Texts kept per function; two searches' worth of titles and names. */
const REMEMBERED_TEXTS = 2000;

/**
 * Remembers the answers for texts seen lately. One search looks at the same
 * titles and names thousands of times, and cleaning a text is the slowest part
 * of ranking on a small phone. Callers must not change what they get back.
 */
export function remembered<T>(
  compute: (text: string) => T,
  limit = REMEMBERED_TEXTS
): (text: string) => T {
  let recent = new Map<string, T>();
  let older = new Map<string, T>();
  return (text) => {
    let answer = recent.get(text);
    if (answer !== undefined) return answer;
    answer = older.get(text) ?? compute(text);
    if (recent.size >= limit) {
      older = recent;
      recent = new Map();
    }
    recent.set(text, answer);
    return answer;
  };
}

/** Harakat, Quranic marks and other Arabic combining marks. */
const ARABIC_MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
/** Arabic-Indic digits (٠-٩). */
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669]/g;
/** Extended Arabic-Indic digits (۰-۹), used by Persian and Urdu. */
const EXTENDED_ARABIC_INDIC_DIGITS = /[\u06F0-\u06F9]/g;

function foldDigit(match: string, base: number): string {
  return String(match.charCodeAt(0) - base);
}

/**
 * Normalizes text for matching and search:
 * - NFKD decomposition
 * - Strips combining diacritical marks (\p{M}) and Arabic harakat
 * - Folds visual variants in Arabic/Persian:
 *     alef variants (أ إ آ ٱ) -> alef (ا)
 *     teh marbuta (ة) / heh variants -> heh (ه)
 *     alef maqsura (ى) / farsi yeh (ی) / yeh barree (ے) -> yeh (ي)
 *     farsi kaf (ک) -> arabic kaf (ك)
 *     tatweel / kashida (ـ) -> removed
 * - Folds Arabic-Indic and Extended Arabic-Indic digits to Latin digits
 * - Lowercases
 * - Strips non-alphanumeric punctuation while collapsing spaces
 *
 * This function never mutates the input and never touches displayed metadata:
 * callers keep the original title for display and use the normalized form only
 * for matching.
 */
export function normalizeText(input: string): string {
  return input ? normalized(input) : '';
}

const normalized = remembered((input) => {
  return (
    input
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .replace(ARABIC_MARKS, '')
      .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
      .replace(/[\u0629\u06C0\u06C2\u06D5]/g, '\u0647')
      .replace(/[\u0649\u06CC\u06C1\u06D2]/g, '\u064A')
      .replace(/\u06A9/g, '\u0643')
      .replace(/\u0640/g, '')
      .replace(ARABIC_INDIC_DIGITS, (digit) => foldDigit(digit, 0x0660))
      .replace(EXTENDED_ARABIC_INDIC_DIGITS, (digit) => foldDigit(digit, 0x06f0))
      .replace(/\$/g, 's')
      // Apostrophes are elisions, not word breaks: "Don't" must normalize to
      // "dont" so it matches "Dont". Turning them into a space produced
      // "don t" and made the two spellings unrelated.
      .replace(/['\u2018\u2019\u201B\u02BC`]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .replace(/\s+/g, ' ')
  );
});

/**
 * Strips whitespace and non-alphanumerics completely for compact comparison.
 * e.g., "OT$HA" -> "otsha", "OT-SHA" -> "otsha".
 */
export function compactText(input: string): string {
  return normalizeText(input).replace(/\s+/g, '');
}

/**
 * Detects whether the string contains non-Latin scripts (Arabic, Hebrew,
 * Devanagari, Hangul, Hiragana, Katakana, Greek, Cyrillic).
 */
export function isNonLatin(query: string): boolean {
  if (!query) return false;
  return /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(
    query
  );
}

/**
 * Splits input into normalized tokens for token-based matching.
 */
export const tokenize: (input: string) => string[] = remembered((input) => {
  const norm = normalizeText(input);
  return norm ? norm.split(' ').filter(Boolean) : [];
});

/** Arabic letters → approximate Latin consonants (vowels are dropped later). */
const ARABIC_LATIN: Record<string, string> = {
  '\u0627': '',
  '\u0623': '',
  '\u0625': '',
  '\u0622': '',
  '\u0649': '',
  '\u0626': '',
  '\u0624': '',
  '\u0648': '',
  '\u064A': '',
  '\u0629': 'h',
  '\u0647': 'h',
  '\u0628': 'b',
  '\u062A': 't',
  '\u062B': 't',
  '\u062C': 'j',
  '\u062D': 'h',
  '\u062E': 'k',
  '\u062F': 'd',
  '\u0630': 'd',
  '\u0631': 'r',
  '\u0632': 'z',
  '\u0633': 's',
  '\u0634': 's',
  '\u0635': 's',
  '\u0636': 'd',
  '\u0637': 't',
  '\u0638': 'z',
  '\u0639': '',
  '\u063A': 'g',
  '\u0641': 'f',
  '\u0642': 'k',
  '\u0643': 'k',
  '\u0644': 'l',
  '\u0645': 'm',
  '\u0646': 'n',
};

const LATIN_FOLDS: Array<[RegExp, string]> = [
  [/ph/g, 'f'],
  [/kh/g, 'k'],
  [/gh/g, 'g'],
  [/th/g, 't'],
  [/dh/g, 'd'],
  [/sh/g, 's'],
  [/ch/g, 's'],
  [/ck/g, 'k'],
  [/q/g, 'k'],
  [/x/g, 'ks'],
  [/c(?=[eiy])/g, 's'],
  [/c/g, 'k'],
  [/v/g, 'f'],
  [/p/g, 'b'],
];
const TRANSLIT_VOWELS = /[aeiou]/g;
/** Consonants only at the start of a word; elsewhere و and ي are long vowels. */
const TRANSLIT_GLIDES = /(\S)[wy]+/g;

function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i += 1) dp[i]![0] = i;
  for (let j = 0; j < cols; j += 1) dp[0]![j] = j;
  for (let i = 1; i < rows; i += 1) {
    const row = dp[i]!;
    const previous = dp[i - 1]!;
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
    }
  }
  return dp[a.length]![b.length]!;
}

/** Consonant skeleton used for conservative cross-script comparison. */
export function transliterationKey(input: string): string {
  const normalized = normalizeText(input);
  if (!normalized) return '';
  let text = '';
  if (hasArabicScript(normalized)) {
    let isWordStart = true;
    for (const char of normalized) {
      if (char === ' ') {
        text += ' ';
        isWordStart = true;
        continue;
      }
      if (isWordStart && (char === '\u0648' || char === '\u064A')) {
        text += char === '\u0648' ? 'w' : 'y';
        isWordStart = false;
        continue;
      }
      isWordStart = false;
      text += ARABIC_LATIN[char] ?? (/[a-z0-9]/.test(char) ? char : '');
    }
  } else {
    text = normalized;
    for (const [pattern, replacement] of LATIN_FOLDS) text = text.replace(pattern, replacement);
  }
  return text
    .replace(TRANSLIT_GLIDES, '$1')
    .replace(TRANSLIT_VOWELS, '')
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 0..1 similarity for a name written in Arabic on one side and Latin on the
 * other. Returns 0 when both sides use the same script, so it can never
 * loosen a normal Latin-vs-Latin or Arabic-vs-Arabic match.
 */
export function transliterationSimilarity(a: string, b: string): number {
  if (hasArabicScript(a) === hasArabicScript(b)) return 0;
  const ka = transliterationKey(a).replace(/\s+/g, '');
  const kb = transliterationKey(b).replace(/\s+/g, '');
  if (!ka || !kb || ka.length < 3 || kb.length < 3) return 0;
  // Egyptian Arabic pronounces ج as a hard "g", so Latin spellings mix "g"
  // and "j" for the same consonant ("Gamal" / "Jamal"). Compare both readings
  // and keep the better one; this never affects same-script pairs.
  const kbVariants = [kb, kb.replace(/g/g, 'j')];
  let best = 0;
  for (const variant of kbVariants) {
    const score =
      ka === variant
        ? 1
        : variant.includes(ka)
          ? 0.9
          : ka.includes(variant)
            ? 0.85
            : Math.max(0, 1 - editDistance(ka, variant) / Math.max(ka.length, variant.length));
    if (score > best) best = score;
  }
  return best;
}
