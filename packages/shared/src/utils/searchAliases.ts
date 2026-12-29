/**
 * Verified artist alias groups for cross-script and spelling-variant search.
 *
 * Every group lists names that denote the same artist: the Arabic spelling(s)
 * and the Latin stage-name spellings users actually type. This is a curated,
 * bounded resource - not a transliteration engine - so it can never invent an
 * identity. Unknown names simply have no aliases and matching stays literal.
 *
 * Keep groups small and unambiguous: an alias that is also a common word or a
 * different artist's name would merge unrelated identities.
 */
import { normalizeText, remembered } from './text.js';

const ARTIST_ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ['عمرو دياب', 'Amr Diab', 'Amr Deab'],
  ['أم كلثوم', 'ام كلثوم', 'Umm Kulthum', 'Om Kalthoum', 'Oum Kalthoum'],
  ['فيروز', 'Fairuz', 'Fayrouz', 'Fairouz'],
  ['محمد منير', 'Mohamed Mounir', 'Mohammed Mounir'],
  ['عبد الحليم حافظ', 'Abdel Halim Hafez', 'Abd El Halim Hafez', 'Abdul Halim Hafez'],
  ['نانسي عجرم', 'Nancy Ajram'],
  ['تامر حسني', 'Tamer Hosny', 'Tamer Hosni'],
  ['شيرين', 'Sherine', 'Sherine Abdel Wahab'],
  ['كاظم الساهر', 'Kadim Al Sahir', 'Kadhim Al Saher'],
  ['إليسا', 'Elissa', 'Elysa'],
  ['وائل كفوري', 'Wael Kfoury'],
  ['ماجدة الرومي', 'Majida El Roumi', 'Magida El Roumi'],
  ['هاني شاكر', 'Hany Shaker'],
  ['أنغام', 'Angham'],
  ['محمد حماقي', 'Mohamed Hamaki', 'Hamaki'],
  ['رضا البحراوي', 'Reda El Bahrawy'],
  ['ويجز', 'Wegz'],
  ['مروان بابلو', 'Marwan Pablo'],
  ['مروان موسى', 'Marwan Moussa'],
  ['كايروكي', 'Cairokee'],
  ['محمد رمضان', 'Mohamed Ramadan'],
  ['رامي صبري', 'Ramy Sabry'],
  ['تامر عاشور', 'Tamer Ashour'],
  ['بهاء سلطان', 'Bahaa Sultan'],
  ['حمزة نمرة', 'Hamza Namira'],
  ['أحمد سعد', 'Ahmed Saad'],
  ['أصالة', 'Assala', 'Assala Nasri'],
  ['حسين الجسمي', 'Hussain Al Jassmi', 'Hussain Al Jasmi'],
  ['جورج وسوف', 'George Wassouf'],
  ['سعد لمجرد', 'Saad Lamjarred'],
  ['راغب علامة', 'Ragheb Alama'],
  ['نجوى كرم', 'Najwa Karam'],
  ['5 Seconds of Summer', '5SOS'],
  ['2Pac', 'Tupac'],
  ['The Notorious B.I.G.', 'Notorious BIG', 'Biggie Smalls'],
  ['Twenty One Pilots', '21 Pilots'],
  ['Thirty Seconds to Mars', '30 Seconds to Mars'],
];

const ALIAS_INDEX = new Map<string, readonly string[]>();
for (const group of ARTIST_ALIAS_GROUPS) {
  for (const name of group) {
    const key = normalizeText(name);
    if (key && !ALIAS_INDEX.has(key)) ALIAS_INDEX.set(key, group);
  }
}

/** Every known spelling of an artist name (including the name itself). */
export const artistAliases: (name: string) => readonly string[] = remembered((name) => {
  const key = normalizeText(name);
  if (!key) return [];
  const group = ALIAS_INDEX.get(key);
  return group ? [name, ...group.filter((alias) => normalizeText(alias) !== key)] : [name];
});

/** True when the name belongs to a curated alias group. */
export function hasArtistAliases(name: string): boolean {
  return ALIAS_INDEX.has(normalizeText(name));
}

function replacePhrase(text: string, from: string, to: string): string {
  return ` ${text} `.split(` ${from} `).join(` ${to} `).trim().replace(/\s+/g, ' ');
}

/**
 * Normalized query variants with one artist alias swapped for another
 * spelling. Bounded and deterministic: at most [max] variants, longest alias
 * first so "ام كلثوم" wins over a shorter overlapping name.
 */
export function aliasQueryVariants(query: string, max = 2): string[] {
  const norm = normalizeText(query);
  if (!norm || max <= 0) return [];
  const keys = [...ALIAS_INDEX.keys()].sort((a, b) => b.length - a.length);
  const variants: string[] = [];
  const seen = new Set<string>([norm]);
  for (const key of keys) {
    if (!` ${norm} `.includes(` ${key} `)) continue;
    for (const alias of ALIAS_INDEX.get(key) ?? []) {
      const normAlias = normalizeText(alias);
      if (!normAlias || normAlias === key) continue;
      const candidate = replacePhrase(norm, key, normAlias);
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      variants.push(candidate);
      if (variants.length >= max) return variants;
    }
  }
  return variants;
}
