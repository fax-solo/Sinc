/**
 * Search quality benchmark.
 *
 * Runs a diverse dataset (210+ cases) through two engines:
 * - baseline: the pre-upgrade naive matcher (substring + title/artist boost);
 * - current:  the shipped scoring + dedup pipeline.
 *
 * Metrics: Precision@5, Recall@10, MRR, NDCG@10.
 */
import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import { mergeAndDedupeTracks, scoreTrack } from '@sinc/shared';

export interface BenchmarkCase {
  id: string;
  query: string;
  expectedRelevantIds: string[];
  tracks: CanonicalTrack[];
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

/** Deterministic pseudo-random generator so the dataset never changes silently. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildGeneratedCases(): BenchmarkCase[] {
  const random = mulberry32(42);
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
];

export const BENCHMARK_DATASET: BenchmarkCase[] = [
  ...buildGeneratedCases(),
  ...buildArabicCases(),
  ...HAND_WRITTEN_CASES,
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

function currentRank(query: string, tracks: CanonicalTrack[]): CanonicalTrack[] {
  return mergeAndDedupeTracks(tracks, query);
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

describe('Search Quality Benchmark', () => {
  it('has at least 200 diverse cases', () => {
    expect(BENCHMARK_DATASET.length).toBeGreaterThanOrEqual(200);
    const ids = new Set(BENCHMARK_DATASET.map((testCase) => testCase.id));
    expect(ids.size).toBe(BENCHMARK_DATASET.length);
  });

  it('reports baseline vs current metrics and improves ranking quality', () => {
    const baseline = evaluate(BENCHMARK_DATASET, baselineRank);
    const current = evaluate(BENCHMARK_DATASET, currentRank);

    console.log('\n================ SEARCH BENCHMARK ================');
    console.log(`Cases                       | ${baseline.cases}`);
    console.log(`Metric                      | Baseline | Current | Delta`);
    console.log(`----------------------------+----------+---------+-------`);
    console.log(
      `Precision@5                 | ${baseline.precisionAt5.toFixed(3)}    | ${current.precisionAt5.toFixed(3)}   | ${(current.precisionAt5 - baseline.precisionAt5).toFixed(3)}`
    );
    console.log(
      `Recall@10                   | ${baseline.recallAt10.toFixed(3)}    | ${current.recallAt10.toFixed(3)}   | ${(current.recallAt10 - baseline.recallAt10).toFixed(3)}`
    );
    console.log(
      `MRR                         | ${baseline.mrr.toFixed(3)}    | ${current.mrr.toFixed(3)}   | ${(current.mrr - baseline.mrr).toFixed(3)}`
    );
    console.log(
      `NDCG@10                     | ${baseline.ndcgAt10.toFixed(3)}    | ${current.ndcgAt10.toFixed(3)}   | ${(current.ndcgAt10 - baseline.ndcgAt10).toFixed(3)}`
    );
    console.log('==================================================\n');

    expect(current.mrr).toBeGreaterThan(baseline.mrr);
    expect(current.ndcgAt10).toBeGreaterThan(baseline.ndcgAt10);
    // Every case has exactly one expected track among five, so P@5 is capped
    // at 1/5 by definition; it must never regress below the baseline.
    expect(current.precisionAt5).toBeGreaterThanOrEqual(baseline.precisionAt5);
    expect(current.recallAt10).toBeGreaterThanOrEqual(baseline.recallAt10);
  });

  it('ranks the expected track first for most cases', () => {
    const current = evaluate(BENCHMARK_DATASET, currentRank);
    expect(current.mrr).toBeGreaterThanOrEqual(0.7);
  });
});
