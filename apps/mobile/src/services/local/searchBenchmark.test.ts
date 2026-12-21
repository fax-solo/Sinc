/**
 * Search quality benchmark.
 *
 * Runs a diverse dataset through two engines:
 * - baseline: the pre-upgrade naive matcher (substring + title/artist boost);
 * - current:  the shipped scoring + dedup + typo-correction + popularity
 *   pipeline (the same shared ranking `searchCatalog` uses for tracks).
 *
 * Metrics: Precision@5, Recall@10, MRR, NDCG@10, latency and provider
 * request counts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import {
  buildPopularityNormalizer,
  deriveQueryCorrection,
  rankTracksForQuery,
  trackPopularitySignals,
} from '@sinc/shared';
import { clearAllProviderCaches } from '../providers/cache';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { resetSearchEngineState, searchCatalog } from './searchEngine';
import { mamasotaPool } from './searchFixtures';

export interface BenchmarkCase {
  id: string;
  query: string;
  expectedRelevantIds: string[];
  tracks: CanonicalTrack[];
  /**
   * "typo" cases exercise fuzzy retrieval, "popular" cases exercise the
   * popularity lift; absent means exact/spelling-safe.
   */
  kind?: 'exact' | 'typo' | 'popular';
}

const mockTrack = (
  id: string,
  title: string,
  artist: string,
  extra: Partial<CanonicalTrack> = {}
): CanonicalTrack => ({
  id: `itunes:${id}`,
  title,
  artists: [{ id: `a-${artist}`, name: artist, providerIds: {}, genres: [] }],
  album: {
    id: `alb-${id}`,
    title: `${title} - Album`,
    artist: { id: `a-${artist}`, name: artist, providerIds: {}, genres: [] },
    trackCount: 10,
    providerIds: {},
    type: 'album',
  },
  durationMs: 210_000,
  providerIds: { itunes: id },
  explicit: false,
  ...extra,
});

// ---------------------------------------------------------------------------
// Domain data for generated cases
// ---------------------------------------------------------------------------

const ARTISTS = [
  'The Weeknd',
  'Daft Punk',
  'Adele',
  'Amr Diab',
  'Eagles',
  'Mr.Kitty',
  'Fairuz',
  'Radiohead',
  'Metallica',
  'Taylor Swift',
  'Led Zeppelin',
  'Nirvana',
  'Pink Floyd',
  'Queen',
  'Bob Marley',
  'Fleetwood Mac',
  'Dua Lipa',
  'Kendrick Lamar',
  'Coldplay',
  'Shakira',
  'Umm Kulthum',
  'Abdel Halim Hafez',
  'Mohamed Mounir',
  'Nancy Ajram',
  'Tame Impala',
  'Arctic Monkeys',
  'Beyoncé',
  'Eminem',
  'Rihanna',
  'The Beatles',
] as const;

const SONGS = [
  'Blinding Lights',
  'Get Lucky',
  'Hello',
  'Tamally Maak',
  'Hotel California',
  'After Dark',
  'Kifak Inta',
  'Karma Police',
  'Nothing Else Matters',
  'Blank Space',
  'Kashmir',
  'Smells Like Teen Spirit',
  'Wish You Were Here',
  'Bohemian Rhapsody',
  'Three Little Birds',
  'Dreams',
  'Levitating',
  'HUMBLE.',
  'Yellow',
  'Hips Dont Lie',
  'Enta Omri',
  'Ahwak',
  'Ana Mnak',
  'Ah W Noss',
  'The Less I Know the Better',
  'Do I Wanna Know?',
  'Halo',
  'Lose Yourself',
  'Umbrella',
  'Let It Be',
] as const;

const ARABIC_TRACKS: Array<[string, string]> = [
  ['مَكَانَك', 'عمرو دياب'],
  ['تملي معاك', 'عمرو دياب'],
  ['كيفك انت', 'فيروز'],
  ['انت عمري', 'أم كلثوم'],
  ['أهواك', 'عبد الحليم حافظ'],
  ['أنا منك', 'محمد منير'],
  ['آه ونص', 'نانسي عجرم'],
  ['لا لا يالا', 'فيروز'],
];

const DISTRACTORS = [
  'Lights',
  'After Hours',
  'Hello Goodbye',
  'Get Back',
  'Dark Horse',
  'Nights',
  'Karma Chameleon',
  'California Love',
  'Hotel Rwanda',
  'Space Oddity',
] as const;

const QUERY_TEMPLATES: Array<{
  label: string;
  build: (song: string, artist: string) => string;
}> = [
  { label: 'exact title', build: (song) => song },
  { label: 'title + artist', build: (song, artist) => `${song} ${artist}` },
  { label: 'artist + title', build: (song, artist) => `${artist} ${song}` },
  { label: 'artist - title', build: (song, artist) => `${artist} - ${song}` },
  { label: 'lowercase', build: (song) => song.toLowerCase() },
  { label: 'title only words', build: (song) => song.split(' ')[0] ?? song },
  { label: 'feat-style', build: (song, artist) => `${song} feat. ${artist}` },
  { label: 'misspelled title', build: (song) => song.replace(/[aeiou]/i, '') },
  { label: 'noisy suffix', build: (song, artist) => `${song} ${artist} xyzq` },
];

function buildGeneratedCases(): BenchmarkCase[] {
  const cases: BenchmarkCase[] = [];
  let counter = 0;
  for (const template of QUERY_TEMPLATES) {
    for (let i = 0; i < ARTISTS.length; i += 1) {
      const artist = ARTISTS[i]!;
      const song = SONGS[i]!;
      const id = `gen-${counter++}`;
      const target = mockTrack(`${id}-target`, song, artist);
      const sameTitleOtherArtist = mockTrack(
        `${id}-clash`,
        song,
        DISTRACTORS[i % DISTRACTORS.length]!
      );
      const otherSongSameArtist = mockTrack(
        `${id}-sameartist`,
        SONGS[(i + 1) % SONGS.length]!,
        artist
      );
      const version = mockTrack(`${id}-live`, `${song} (Live)`, artist);
      const unrelated = mockTrack(
        `${id}-noise`,
        DISTRACTORS[(i + 3) % DISTRACTORS.length]!,
        DISTRACTORS[i % DISTRACTORS.length]!
      );
      cases.push({
        id,
        query: template.build(song, artist),
        expectedRelevantIds: [`itunes:${id}-target`],
        tracks: [unrelated, version, sameTitleOtherArtist, otherSongSameArtist, target],
      });
    }
  }
  return cases;
}

function buildArabicCases(): BenchmarkCase[] {
  const cases: BenchmarkCase[] = [];
  ARABIC_TRACKS.forEach(([title, artist], index) => {
    const id = `ar-${index}`;
    const target = mockTrack(`${id}-target`, title, artist);
    const other = mockTrack(
      `${id}-other`,
      ARABIC_TRACKS[(index + 1) % ARABIC_TRACKS.length]![0],
      artist
    );
    const unrelated = mockTrack(`${id}-noise`, 'Something Else', 'Someone');
    cases.push({
      id,
      query: title.replace(/[\u064B-\u065F]/g, ''),
      expectedRelevantIds: [`itunes:${id}-target`],
      tracks: [unrelated, other, target],
    });
    cases.push({
      id: `${id}-artist`,
      query: artist,
      expectedRelevantIds: [`itunes:${id}-target`],
      tracks: [unrelated, other, target],
    });
  });

  // Diacritics, variants and mixed scripts.
  cases.push({
    id: 'ar-diacritics',
    query: 'مَكَانَك',
    expectedRelevantIds: ['itunes:ar-diacritics-target'],
    tracks: [
      mockTrack('ar-diacritics-target', 'مكانك', 'عمرو دي��ب'),
      mockTrack('ar-diacritics-other', 'تملي معاك', 'عمرو دياب'),
    ],
  });
  cases.push({
    id: 'ar-alef-variant',
    query: 'احمد',
    expectedRelevantIds: ['itunes:ar-alef-target'],
    tracks: [
      mockTrack('ar-alef-target', 'أحمد', 'فنان'),
      mockTrack('ar-alef-other', 'محمد', 'فنان'),
    ],
  });
  cases.push({
    id: 'ar-mixed',
    query: 'Amr Diab مكانك',
    expectedRelevantIds: ['itunes:ar-mixed-target'],
    tracks: [
      mockTrack('ar-mixed-target', 'مكانك', 'Amr Diab'),
      mockTrack('ar-mixed-other', 'يا انا يا لا', 'Amr Diab'),
    ],
  });
  cases.push({
    id: 'ar-digits',
    query: 'شارع ٥',
    expectedRelevantIds: ['itunes:ar-digits-target'],
    tracks: [
      mockTrack('ar-digits-target', 'شارع 5', 'فنان'),
      mockTrack('ar-digits-other', 'شارع 9', 'فنان'),
    ],
  });
  return cases;
}

const HAND_WRITTEN_CASES: BenchmarkCase[] = [
  {
    id: 'hw-exact',
    query: 'After Dark - Mr.Kitty',
    expectedRelevantIds: ['itunes:hw1'],
    tracks: [
      mockTrack('hw2', 'After Hours', 'The Weeknd'),
      mockTrack('hw1', 'After Dark', 'Mr.Kitty'),
    ],
  },
  {
    id: 'hw-remix',
    query: 'After Dark Remix',
    expectedRelevantIds: ['itunes:hw3'],
    tracks: [
      mockTrack('hw4', 'After Dark', 'Mr.Kitty'),
      mockTrack('hw3', 'After Dark (Remix)', 'Mr.Kitty'),
    ],
  },
  {
    id: 'hw-live',
    query: 'Hotel California Live',
    expectedRelevantIds: ['itunes:hw6'],
    tracks: [
      mockTrack('hw5', 'Hotel California', 'Eagles'),
      mockTrack('hw6', 'Hotel California (Live)', 'Eagles'),
    ],
  },
  {
    id: 'hw-studio-preference',
    query: 'Hotel California',
    expectedRelevantIds: ['itunes:hw5'],
    tracks: [
      mockTrack('hw6', 'Hotel California (Live)', 'Eagles'),
      mockTrack('hw5', 'Hotel California', 'Eagles'),
    ],
  },
  {
    id: 'hw-different-artist-same-title',
    query: 'Hello Adele',
    expectedRelevantIds: ['itunes:hw7'],
    tracks: [mockTrack('hw8', 'Hello', 'Lionel Richie'), mockTrack('hw7', 'Hello', 'Adele')],
  },
  {
    id: 'hw-isrc',
    query: 'USUM71924612',
    expectedRelevantIds: ['itunes:hw9'],
    tracks: [
      mockTrack('hw10', 'USUM71924612', 'Somebody'),
      mockTrack('hw9', 'Blinding Lights', 'The Weeknd', { isrc: 'USUM71924612' }),
    ],
  },
  {
    id: 'hw-blinding-typo',
    query: 'blnding lghts',
    expectedRelevantIds: ['itunes:hw-b1'],
    tracks: [
      mockTrack('hw-b2', 'Blinding Lights (Remix)', 'The Weeknd'),
      mockTrack('hw-b1', 'Blinding Lights', 'The Weeknd'),
    ],
  },
  {
    id: 'hw-after-dark-artist',
    query: 'after dark mr kitty',
    expectedRelevantIds: ['itunes:hw-ad1'],
    tracks: [
      mockTrack('hw-ad2', 'After Hours', 'The Weeknd'),
      mockTrack('hw-ad1', 'After Dark', 'Mr.Kitty'),
    ],
  },
  {
    id: 'hw-halo-not-hello',
    query: 'Halo',
    expectedRelevantIds: ['itunes:hw-h1'],
    tracks: [mockTrack('hw-h2', 'Hello', 'Adele'), mockTrack('hw-h1', 'Halo', 'Beyoncé')],
  },
  {
    id: 'hw-arabic-translit',
    query: 'Amr Diab',
    expectedRelevantIds: ['itunes:hw-ar1'],
    tracks: [
      mockTrack('hw-ar2', 'Tamally Maak', 'Mohamed Mounir'),
      mockTrack('hw-ar1', 'Tamally Maak', 'عمرو دياب'),
    ],
  },
];

type TypoKind = 'drop' | 'extra' | 'substitute' | 'transpose';

/** Deterministic single-edit mutation, used to build typo queries. */
function mutateWord(text: string, kind: TypoKind, seed: number): string {
  const words = text.split(' ').filter(Boolean);
  if (words.length === 0) return text;
  const index = seed % words.length;
  const word = words[index]!;
  if (word.length < 4) return text;
  const pos = 1 + (seed % (word.length - 2));
  switch (kind) {
    case 'drop':
      words[index] = word.slice(0, pos) + word.slice(pos + 1);
      break;
    case 'extra':
      words[index] = word.slice(0, pos) + word[pos] + word.slice(pos);
      break;
    case 'substitute':
      words[index] = word.slice(0, pos) + (word[pos] === 'z' ? 's' : 'z') + word.slice(pos + 1);
      break;
    case 'transpose':
      if (pos + 1 >= word.length) return text;
      words[index] = word.slice(0, pos) + word[pos + 1] + word[pos] + word.slice(pos + 2);
      break;
  }
  return words.join(' ');
}

function buildTypoCases(): BenchmarkCase[] {
  const kinds: TypoKind[] = ['drop', 'extra', 'substitute', 'transpose'];
  const cases: BenchmarkCase[] = [];
  let counter = 0;
  for (const kind of kinds) {
    for (let i = 0; i < ARTISTS.length; i += 1) {
      const artist = ARTISTS[i]!;
      const song = SONGS[i]!;
      const id = `typo-${counter++}`;
      const target = mockTrack(`${id}-target`, song, artist);
      const sameArtistOtherSong = mockTrack(
        `${id}-sameartist`,
        SONGS[(i + 2) % SONGS.length]!,
        artist
      );
      const sameTitleOtherArtist = mockTrack(
        `${id}-clash`,
        song,
        DISTRACTORS[i % DISTRACTORS.length]!
      );
      const unrelated = mockTrack(`${id}-noise`, 'Unrelated Song', 'Nobody');
      cases.push({
        id,
        kind: 'typo',
        query: mutateWord(song, kind, i),
        expectedRelevantIds: [`itunes:${id}-target`],
        tracks: [unrelated, sameArtistOtherSong, sameTitleOtherArtist, target],
      });
      const artistCase = `typo-artist-${counter++}`;
      cases.push({
        id: artistCase,
        kind: 'typo',
        query: mutateWord(artist, kind, i + 3),
        expectedRelevantIds: [`itunes:${artistCase}-target`],
        tracks: [
          mockTrack(`${artistCase}-noise`, 'Something Else', 'Someone'),
          mockTrack(`${artistCase}-target`, SONGS[(i + 1) % SONGS.length]!, artist),
        ],
      });
      const combinedCase = `typo-combined-${counter++}`;
      cases.push({
        id: combinedCase,
        kind: 'typo',
        query: `${mutateWord(song, kind, i + 1)} ${artist}`,
        expectedRelevantIds: [`itunes:${combinedCase}-target`],
        tracks: [
          mockTrack(`${combinedCase}-noise`, 'Unrelated Song', 'Nobody'),
          mockTrack(`${combinedCase}-target`, song, artist),
        ],
      });
    }
  }
  return cases;
}

const TYPO_CASES: BenchmarkCase[] = [
  ...buildTypoCases(),
  {
    id: 'typo-mamasota',
    kind: 'typo',
    query: 'mamasota',
    expectedRelevantIds: ['itunes:typo-mamazota-target'],
    tracks: [
      mockTrack('typo-mamasota-noise', 'Completely Different', 'Nobody'),
      mockTrack('typo-mamazota-target', 'Mamazota', 'Mamazota'),
    ],
  },
];

/** Popular vs obscure pairs and the real `mamasota` regression. */
function buildPopularityCases(): BenchmarkCase[] {
  const cases: BenchmarkCase[] = [];
  const pairs = [
    ['Sunrise Avenue', 'Nova', 'Unknown Band', 800_000, 2_000],
    ['Midnight City', 'M83', 'Local Cover Act', 600_000, 500],
    ['Golden Hour', 'Jvke', 'Garage Project', 450_000, 100],
  ] as const;
  for (const [title, popularArtist, obscureArtist, popularRank, obscureRank] of pairs) {
    const popular = mockTrack('pop', title, popularArtist, {
      providerMetadata: { deezerRank: popularRank },
    });
    const obscure = mockTrack('obscure', title, obscureArtist, {
      providerMetadata: { deezerRank: obscureRank },
    });
    cases.push({
      id: `popular-${title}`,
      kind: 'popular',
      query: title,
      expectedRelevantIds: [popular.id],
      tracks: [obscure, popular],
    });
  }

  // The exact reported regression: "mamasota" must surface Mamazota first.
  const pool = mamasotaPool();
  const targetIds = pool
    .filter((entry) => entry.title === 'MamaZota' && entry.artists[0]?.name === 'Arlene MC')
    .map((entry) => entry.id);
  cases.push({
    id: 'popular-mamasota',
    kind: 'popular',
    query: 'mamasota',
    expectedRelevantIds: targetIds,
    tracks: pool,
  });
  return cases;
}

export const POPULARITY_BENCHMARK_DATASET: BenchmarkCase[] = buildPopularityCases();

export const EXACT_BENCHMARK_DATASET: BenchmarkCase[] = [
  ...buildGeneratedCases(),
  ...buildArabicCases(),
  ...HAND_WRITTEN_CASES,
];

export const TYPO_BENCHMARK_DATASET: BenchmarkCase[] = TYPO_CASES;

export const BENCHMARK_DATASET: BenchmarkCase[] = [
  ...EXACT_BENCHMARK_DATASET,
  ...TYPO_BENCHMARK_DATASET,
  ...POPULARITY_BENCHMARK_DATASET,
];

// ---------------------------------------------------------------------------
// Baseline engine (pre-upgrade behaviour, kept for comparison)
// ---------------------------------------------------------------------------

function baselineNormalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function baselineScore(query: string, track: CanonicalTrack): number {
  const q = baselineNormalize(query);
  const title = baselineNormalize(track.title);
  let s = 0;
  if (title === q) s += 100;
  else if (title.startsWith(q)) s += 80;
  else if (title.includes(q)) s += 60;
  if (track.artists.some((artist) => artist.name.toLowerCase().includes(q))) s += 40;
  return s;
}

function baselineRank(query: string, tracks: CanonicalTrack[]): CanonicalTrack[] {
  const seen = new Set<string>();
  const deduped: CanonicalTrack[] = [];
  for (const track of tracks) {
    const key = `${baselineNormalize(track.title)}|${baselineNormalize(track.artists[0]?.name ?? '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(track);
  }
  return deduped
    .map((track) => ({ track, score: baselineScore(query, track) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
}

/**
 * The shipped pipeline: derive a supported typo correction from the pool and
 * rank with the shared relevance + popularity engine.
 */
function currentRank(query: string, tracks: CanonicalTrack[]): CanonicalTrack[] {
  const popularityOf = buildPopularityNormalizer(tracks, trackPopularitySignals);
  const correction = deriveQueryCorrection(
    query,
    tracks.map((entry, index) => ({
      texts: [entry.title, ...entry.artists.map((artist) => artist.name)],
      popularity: popularityOf(entry),
      providerPosition: index,
    }))
  );
  return rankTracksForQuery(tracks, query, {
    correctedQuery: correction?.corrected,
  }).map((entry) => entry.track);
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

export interface BenchmarkMetrics {
  cases: number;
  precisionAt5: number;
  recallAt10: number;
  mrr: number;
  ndcgAt10: number;
  /** Mean ranking latency per case, measured by evaluateTimed(). */
  avgLatencyMs?: number;
}

function relevantAt(
  ranked: CanonicalTrack[],
  expected: ReadonlySet<string>,
  index: number
): number {
  const track = ranked[index];
  return track && expected.has(track.id) ? 1 : 0;
}

export function evaluate(
  cases: BenchmarkCase[],
  rank: (query: string, tracks: CanonicalTrack[]) => CanonicalTrack[]
): BenchmarkMetrics {
  const scorable = cases.filter((testCase) => testCase.expectedRelevantIds.length > 0);
  let p5 = 0;
  let recall10 = 0;
  let mrr = 0;
  let ndcg = 0;

  for (const testCase of scorable) {
    const expected = new Set(testCase.expectedRelevantIds);
    const ranked = rank(testCase.query, testCase.tracks);

    const hitsInTop5 = ranked.slice(0, 5).filter((track) => expected.has(track.id)).length;
    p5 += hitsInTop5 / 5;

    const hitsInTop10 = ranked.slice(0, 10).filter((track) => expected.has(track.id)).length;
    recall10 += hitsInTop10 / expected.size;

    const firstRelevant = ranked.findIndex((track) => expected.has(track.id));
    mrr += firstRelevant >= 0 ? 1 / (firstRelevant + 1) : 0;

    let dcg = 0;
    let idcg = 0;
    for (let i = 0; i < Math.min(10, ranked.length); i += 1) {
      dcg += (2 ** relevantAt(ranked, expected, i) - 1) / Math.log2(i + 2);
    }
    for (let i = 0; i < Math.min(expected.size, 10); i += 1) {
      idcg += 1 / Math.log2(i + 2);
    }
    ndcg += idcg > 0 ? dcg / idcg : 0;
  }

  const n = scorable.length || 1;
  return {
    cases: scorable.length,
    precisionAt5: p5 / n,
    recallAt10: recall10 / n,
    mrr: mrr / n,
    ndcgAt10: ndcg / n,
  };
}

/** Same metrics, plus mean latency per case (ms). */
export function evaluateTimed(
  cases: BenchmarkCase[],
  rank: (query: string, tracks: CanonicalTrack[]) => CanonicalTrack[]
): BenchmarkMetrics {
  const started = globalThis.performance?.now() ?? Date.now();
  const metrics = evaluate(cases, rank);
  const elapsed = (globalThis.performance?.now() ?? Date.now()) - started;
  return { ...metrics, avgLatencyMs: elapsed / Math.max(1, metrics.cases) };
}

function formatRow(label: string, baseline: BenchmarkMetrics, current: BenchmarkMetrics): string {
  return [
    label.padEnd(12),
    baseline.precisionAt5.toFixed(3).padStart(8),
    current.precisionAt5.toFixed(3).padStart(8),
    baseline.recallAt10.toFixed(3).padStart(8),
    current.recallAt10.toFixed(3).padStart(8),
    baseline.mrr.toFixed(3).padStart(7),
    current.mrr.toFixed(3).padStart(7),
    baseline.ndcgAt10.toFixed(3).padStart(7),
    current.ndcgAt10.toFixed(3).padStart(7),
    `${baseline.avgLatencyMs?.toFixed(3) ?? '-'}ms`.padStart(9),
    `${current.avgLatencyMs?.toFixed(3) ?? '-'}ms`.padStart(9),
  ].join(' | ');
}

describe('Search Quality Benchmark', () => {
  it('has at least 200 diverse cases', () => {
    expect(BENCHMARK_DATASET.length).toBeGreaterThanOrEqual(200);
    const ids = new Set(BENCHMARK_DATASET.map((testCase) => testCase.id));
    expect(ids.size).toBe(BENCHMARK_DATASET.length);
  });

  it('reports baseline vs current metrics and improves ranking quality', () => {
    const exactBaseline = evaluateTimed(EXACT_BENCHMARK_DATASET, baselineRank);
    const exactCurrent = evaluateTimed(EXACT_BENCHMARK_DATASET, currentRank);
    const typoBaseline = evaluateTimed(TYPO_BENCHMARK_DATASET, baselineRank);
    const typoCurrent = evaluateTimed(TYPO_BENCHMARK_DATASET, currentRank);
    const popularBaseline = evaluateTimed(POPULARITY_BENCHMARK_DATASET, baselineRank);
    const popularCurrent = evaluateTimed(POPULARITY_BENCHMARK_DATASET, currentRank);

    console.log('\n================ SEARCH BENCHMARK ================');
    console.log(
      'Dataset      |   P@5 b |   P@5 c |  R@10 b |  R@10 c |  MRR b |  MRR c |NDCG b |NDCG c |  Lat b  |  Lat c'
    );
    console.log(
      '-------------+---------+---------+---------+---------+--------+--------+-------+-------+---------+--------'
    );
    console.log(formatRow('Exact', exactBaseline, exactCurrent));
    console.log(formatRow('Typo', typoBaseline, typoCurrent));
    console.log(formatRow('Popular', popularBaseline, popularCurrent));
    console.log(
      formatRow(
        'All',
        evaluateTimed(BENCHMARK_DATASET, baselineRank),
        evaluateTimed(BENCHMARK_DATASET, currentRank)
      )
    );
    console.log('==================================================\n');

    // Typo retrieval is the regression this benchmark exists to protect.
    expect(typoCurrent.mrr).toBeGreaterThan(typoBaseline.mrr);
    expect(typoCurrent.ndcgAt10).toBeGreaterThan(typoBaseline.ndcgAt10);

    // The reported "mamasota" case and popular-vs-obscure pairs.
    expect(popularCurrent.mrr).toBeGreaterThan(popularBaseline.mrr);
    expect(popularCurrent.ndcgAt10).toBeGreaterThan(popularBaseline.ndcgAt10);

    // Fuzzy matching must not trade away exact-query precision.
    expect(exactCurrent.mrr).toBeGreaterThanOrEqual(exactBaseline.mrr - 0.005);
    expect(exactCurrent.ndcgAt10).toBeGreaterThanOrEqual(exactBaseline.ndcgAt10 - 0.005);
    expect(exactCurrent.precisionAt5).toBeGreaterThanOrEqual(exactBaseline.precisionAt5 - 0.005);
    expect(exactCurrent.recallAt10).toBeGreaterThanOrEqual(exactBaseline.recallAt10 - 0.005);

    // Ranking stays fast enough for keystroke search.
    expect(typoCurrent.avgLatencyMs ?? 0).toBeLessThan(5);
    expect(exactCurrent.avgLatencyMs ?? 0).toBeLessThan(5);
  });

  it('ranks the expected track first for most cases', () => {
    const current = evaluate(BENCHMARK_DATASET, currentRank);
    expect(current.mrr).toBeGreaterThanOrEqual(0.7);
  });
});

describe('Provider request budget', () => {
  beforeEach(() => {
    clearAllProviderCaches();
    resetSearchEngineState();
    vi.restoreAllMocks();
  });

  it('measures provider requests for exact, typo, correction and cached searches', async () => {
    const itunesMock = vi.spyOn(itunes, 'searchTracks');
    const deezerMock = vi.spyOn(deezer, 'searchTracks');
    const audiusMock = vi.spyOn(audius, 'searchTracks');

    const count = () =>
      itunesMock.mock.calls.length + deezerMock.mock.calls.length + audiusMock.mock.calls.length;

    // 1) Exact query with a strong hit: one request per provider.
    itunesMock.mockResolvedValue([mockTrack('exact', 'Blinding Lights', 'The Weeknd')]);
    deezerMock.mockResolvedValue([]);
    audiusMock.mockResolvedValue([]);
    await searchCatalog('Blinding Lights', 'tracks');
    const exactRequests = count();

    // 2) Typo query whose target is already retrieved: still one each.
    clearAllProviderCaches();
    resetSearchEngineState();
    itunesMock.mockClear();
    deezerMock.mockClear();
    audiusMock.mockClear();
    itunesMock.mockResolvedValue([]);
    deezerMock.mockResolvedValue(mamasotaPool());
    audiusMock.mockResolvedValue([]);
    await searchCatalog('mamasota', 'tracks');
    const typoRequests = count();

    // 3) Typo query with no target and a known spelling: one correction round.
    clearAllProviderCaches();
    resetSearchEngineState();
    itunesMock.mockClear();
    deezerMock.mockClear();
    audiusMock.mockClear();
    itunesMock.mockResolvedValue([]);
    deezerMock.mockResolvedValue([]);
    audiusMock.mockResolvedValue([]);
    await searchCatalog('mamasota', 'tracks', undefined, { vocabulary: () => ['mamazota'] });
    const correctionRequests = count();

    // 4) Repeating the same search adds zero requests (both pages cached).
    itunesMock.mockClear();
    deezerMock.mockClear();
    audiusMock.mockClear();
    await searchCatalog('mamasota', 'tracks', undefined, { vocabulary: () => ['mamazota'] });
    const cachedRequests = count();

    console.log('\n============ PROVIDER REQUEST BUDGET ============');
    console.log(`Exact query (target found)      | ${exactRequests}`);
    console.log(`Typo query (target in results)  | ${typoRequests}`);
    console.log(`Typo query (correction round)   | ${correctionRequests}`);
    console.log(`Repeated search (fully cached)  | ${cachedRequests}`);
    console.log('=================================================\n');

    expect(exactRequests).toBe(3);
    expect(typoRequests).toBe(3);
    // Literal round + exactly one corrected round.
    expect(correctionRequests).toBe(6);
    expect(cachedRequests).toBe(0);
  });
});
