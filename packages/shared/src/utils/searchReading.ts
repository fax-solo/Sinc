/**
 * What a search means when it is not written the way a catalog writes it:
 * "blinding lights lyrics", "songs by drake" or Arabic typed with digits
 * ("3omri"). A reading replaces the typed words only when it is sure, or when
 * the catalog knows it and does not know the words as typed: "Love Song", "2Pac"
 * and "7 rings" stay what they are.
 */
import { normalizeText } from './text.js';

export interface QueryReading {
  /** The words to look for instead. */
  query: string;
  /** Nothing else can be meant, so the typed words need no check. */
  sure: boolean;
  /** Only an artist of this name proves the reading right. */
  wants: 'artist' | 'song';
}

/** Words people add for a video site. No title ends with them by chance. */
const VIDEO_WORDS =
  /[\s([|-]+(?:(?:the )?official (?:(?:music|lyrics?|hd|4k) )?(?:video|audio|clip|visuali[sz]er)|(?:music|lyrics?) video|(?:with )?lyrics|mp3(?: download)?|كلمات)[\s)\]]*$/i;

const SONGS_BY =
  /^(?:(?:the )?(?:best|top|new|latest|all|popular) )?(?:songs?|music|tracks|hits|best) (?:by|of|from) (.+)$/;
const ARTIST_SONGS = /^(.+?) (?:(?:best|top|new|latest|all|popular) )?(?:songs|hits|tracks)$/;
const ARABIC_SONGS = /^(?:اغاني|اغانى|اجمل اغاني) (.+)$/;
const PLAY = /^(?:play|listen to) (.+)$/;
const LAST_WORD = /^(.+) (?:song|audio|video)$/;
const ARABIC_SONG = /^(?:اغنيه|اغنية) (.+)$/;

const ARABIZI_WORD = /^(?=.*[a-z])(?=.*[2357])[a-z2357]{3,}$/;
/** Written without any vowel, so no rule finds the Latin spelling. */
const ARABIZI_NAMES: Record<string, string> = {
  m7md: 'mohamed',
  mo7med: 'mohamed',
  a7md: 'ahmed',
  m7mod: 'mahmoud',
};

function latinWord(word: string): string {
  const known = ARABIZI_NAMES[word];
  if (known) return known;
  if (!ARABIZI_WORD.test(word)) return word;
  return (
    word
      .replace(/^[23](?=[aeiou])/, '')
      .replace(/3/g, 'a')
      .replace(/7/g, 'h')
      .replace(/5/g, 'kh')
      // A stop in the throat, which Latin titles leave out.
      .replace(/2/g, '')
  );
}

/** Arabic typed with digits in the Latin spelling catalogs use, or null. */
export function withoutArabizi(query: string): string | null {
  const typed = normalizeText(query);
  const latin = typed.split(' ').map(latinWord).join(' ');
  return latin === typed ? null : latin;
}

/** Another way to read a search, or null when it says plainly what it wants. */
export function readQuery(raw: string): QueryReading | null {
  const typed = raw.trim();
  const bare = typed.replace(VIDEO_WORDS, '').trim();
  if (bare !== typed && normalizeText(bare)) {
    const further = readQuery(bare);
    return further?.sure ? further : { query: bare, sure: true, wants: 'song' };
  }
  const text = normalizeText(typed);
  const artist = SONGS_BY.exec(text) ?? ARTIST_SONGS.exec(text) ?? ARABIC_SONGS.exec(text);
  if (artist?.[1]) return { query: artist[1], sure: false, wants: 'artist' };
  const song = PLAY.exec(text) ?? LAST_WORD.exec(text) ?? ARABIC_SONG.exec(text);
  if (song?.[1]) return { query: song[1], sure: false, wants: 'song' };
  const latin = withoutArabizi(text);
  return latin ? { query: latin, sure: false, wants: 'song' } : null;
}
