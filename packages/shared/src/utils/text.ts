/**
 * Text normalization and script helpers shared across mobile and server.
 * Handles Unicode NFKD decomposition, diacritics stripping, Arabic letter folding,
 * punctuation normalization, and script detection.
 */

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
  if (!input) return '';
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
}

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
export function tokenize(input: string): string[] {
  const norm = normalizeText(input);
  return norm ? norm.split(' ').filter(Boolean) : [];
}
