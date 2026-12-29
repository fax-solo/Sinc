import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '../types/index.js';
import { artistAliases } from './searchAliases.js';
import { rankTracksForQuery, scoreTrack } from './search.js';
import { readQuery, withoutArabizi } from './searchReading.js';
import { remembered, transliterationSimilarity } from './text.js';

function song(title: string, artist: string, rank?: number): CanonicalTrack {
  return {
    id: `${title}-${artist}`,
    title,
    artists: [{ id: artist, name: artist }],
    durationMs: 200000,
    providerIds: { deezer: `${title}-${artist}` },
    ...(rank === undefined ? {} : { popularity: rank }),
  } as unknown as CanonicalTrack;
}

describe('readQuery', () => {
  it.each([
    ['blinding lights lyrics', 'blinding lights'],
    ['shape of you official video', 'shape of you'],
    ['adele hello (official music video)', 'adele hello'],
    ['levitating mp3', 'levitating'],
  ])('leaves out what belongs to a video site: %s', (typed, query) => {
    expect(readQuery(typed)).toEqual({ query, sure: true, wants: 'song' });
  });

  it.each([
    ['songs by drake', 'drake'],
    ['drake songs', 'drake'],
    ['best of eminem', 'eminem'],
    ['اغاني عمرو دياب', 'عمرو دياب'],
  ])('finds the singer in %s', (typed, query) => {
    expect(readQuery(typed)).toMatchObject({ sure: false, wants: 'artist' });
    expect(readQuery(typed)?.query).toBe(query);
  });

  it.each([
    ['play viva la vida', 'viva la vida'],
    ['believer song', 'believer'],
  ])('only suggests the shorter words of %s', (typed, query) => {
    expect(readQuery(typed)).toEqual({ query, sure: false, wants: 'song' });
  });

  it.each([
    'hello',
    '7 rings',
    '99 problems',
    'blink 182',
    'u2',
    "it's official",
    'lyrics',
    '3005',
  ])('takes %s as it is', (typed) => expect(readQuery(typed)).toBeNull());
});

describe('withoutArabizi', () => {
  it.each([
    ['7abibi', 'habibi'],
    ['3omri', 'omri'],
    ['m7md mounir', 'mohamed mounir'],
    ['nancy 3ajram', 'nancy ajram'],
  ])('%s is %s', (typed, latin) => expect(withoutArabizi(typed)).toBe(latin));
});

describe('Arabic and Latin spellings', () => {
  it('match across letters', () => {
    expect(transliterationSimilarity('el bakht', 'البخت')).toBeGreaterThanOrEqual(0.9);
    expect(artistAliases('ويجز')).toContain('Wegz');
  });

  it('find a song filed in Arabic by its Latin title and singer', () => {
    const { matchReasons } = scoreTrack('el bakht wegz', song('البخت', 'Wegz'));
    expect(matchReasons).toContain('title_transliteration');
    expect(matchReasons.some((reason) => reason.startsWith('unmatched_tokens'))).toBe(false);
  });
});

describe('words split differently', () => {
  it('still name the singer and the song', () => {
    const [first] = rankTracksForQuery(
      [song('Acdc Thunderstruck', 'Electro Guitar'), song('Thunderstruck', 'AC/DC')],
      'acdc thunder struck'
    );
    expect(first?.track.artists[0]?.name).toBe('AC/DC');
  });
});

describe('remembered', () => {
  it('computes once and forgets what was not used lately', () => {
    let calls = 0;
    const length = remembered((text) => {
      calls += 1;
      return text.length;
    }, 2);
    length('a');
    length('a');
    expect(calls).toBe(1);
    for (const text of ['b', 'c', 'd', 'e', 'f']) length(text);
    length('a');
    expect(calls).toBe(7);
  });
});
