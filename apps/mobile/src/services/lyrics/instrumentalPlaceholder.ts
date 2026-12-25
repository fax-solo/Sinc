import type { LyricLine } from '@sinc/shared';

/** What the lyrics screen shows for a track that has no words. */
export const INSTRUMENTAL_TEXT = 'Instrumental';

/** "Pure music, please enjoy" and NetEase's longer variants of it. */
const PLACEHOLDER = /^(?:此歌曲为没有填词的)?纯音乐[\s,，]*请您?欣赏[。.!！]?$/;

/** NetEase answers instrumentals with one Chinese sentence instead of lyrics. */
export function isInstrumentalPlaceholder(lines: readonly Pick<LyricLine, 'text'>[]): boolean {
  const sung = lines.map((line) => line.text.trim()).filter(Boolean);
  return sung.length > 0 && sung.every((text) => PLACEHOLDER.test(text));
}
