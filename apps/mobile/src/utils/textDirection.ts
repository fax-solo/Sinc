/**
 * Script direction helpers for lyric lines. Detects the strong RTL scripts the
 * app is likely to display (Arabic, Hebrew, Syriac, Thaana, NKo, presentation
 * forms) so a line can be right-aligned without switching the whole UI.
 */
const RTL_CHARACTER =
  /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u0780-\u07BF\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export function isRtlText(text: string): boolean {
  return RTL_CHARACTER.test(text);
}
