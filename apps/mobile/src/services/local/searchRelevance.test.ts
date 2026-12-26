import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import {
  buildPopularityNormalizer,
  deriveQueryCorrection,
  mergeAndDedupeTracks,
  rankTracksForQuery,
  scoreEntityName,
  scoreTrack,
  trackPopularitySignals,
} from '@sinc/shared';
import { fixtureAlbum, fixturePlaylist, fixtureTrack, mamasotaPool } from './searchFixtures';

/** Mirrors what searchCatalog does before ranking (pool-derived correction). */
function rankLikeSearch(pool: CanonicalTrack[], query: string) {
  const popularityOf = buildPopularityNormalizer(pool, trackPopularitySignals);
  const correction = deriveQueryCorrection(
    query,
    pool.map((entry) => ({
      texts: [entry.title, ...entry.artists.map((artist) => artist.name)],
      popularity: popularityOf(entry),
      providerPosition:
        typeof entry.providerMetadata?.searchPosition === 'number'
          ? entry.providerMetadata.searchPosition
          : undefined,
    }))
  );
  return {
    correction,
    ranked: rankTracksForQuery(pool, query, {
      correctedQuery: correction?.corrected,
      correctionConfidence: correction?.confidence,
    }),
  };
}

function topTitle(pool: CanonicalTrack[], query: string): string {
  return rankLikeSearch(pool, query).ranked[0]?.track.title ?? '';
}

describe('mamasota regression: intended popular song comes first', () => {
  it('puts Mamazota by Arlene MC at position 1', () => {
    const { ranked, correction } = rankLikeSearch(mamasotaPool(), 'mamasota');
    expect(correction?.corrected).toBe('mamazota');
    expect(ranked[0]?.track.title).toBe('MamaZota');
    expect(ranked[0]?.track.artists[0]?.name).toBe('Arlene MC');
  });

  it('stays first when several unrelated tracks have literal or partial matches', () => {
    const pool = [
      ...mamasotaPool(),
      fixtureTrack({ title: 'Mamasota', artist: 'Someone Unknown', providers: ['itunes'] }),
      fixtureTrack({ title: 'Mamasota (Remix)', artist: 'Another DJ', providers: ['itunes'] }),
      fixtureTrack({ title: 'Mama Sota', artist: 'Third Artist', providers: ['itunes'] }),
    ];
    expect(topTitle(pool, 'mamasota')).toBe('MamaZota');
  });

  it('is order independent: provider result order cannot change the winner', () => {
    const forward = mamasotaPool();
    const backward = [...forward].reverse();
    const zigzag = forward
      .filter((_, index) => index % 2 === 0)
      .concat(forward.filter((_, index) => index % 2 === 1));
    expect(topTitle(forward, 'mamasota')).toBe('MamaZota');
    expect(topTitle(backward, 'mamasota')).toBe('MamaZota');
    expect(topTitle(zigzag, 'mamasota')).toBe('MamaZota');
  });

  it('works when the intended track is returned by only one provider', () => {
    const target = mamasotaPool()[0]!;
    const pool = [target, ...mamasotaPool().slice(3)];
    expect(topTitle(pool, 'mamasota')).toBe('MamaZota');
  });

  it('merges duplicate provider rows for the same recording', () => {
    const pool = mamasotaPool();
    const merged = mergeAndDedupeTracks(pool);
    const targetRows = merged.filter(
      (entry) => entry.title === 'MamaZota' && entry.artists[0]?.name === 'Arlene MC'
    );
    // Three Deezer rows: two share an ISRC and collapse, the third keeps its
    // own identity because its ISRC conflicts (existing identity rules).
    expect(targetRows).toHaveLength(2);
    expect(pool.filter((entry) => entry.title === 'MamaZota')).toHaveLength(3);
    expect(targetRows[0]?.isrc).toBe('QZTLA2512369');
  });
});

describe('popularity signals', () => {
  it('improves ordering between similarly relevant tracks', () => {
    const popular = fixtureTrack({
      title: 'Same Song',
      artist: 'Same Artist',
      deezerRank: 500_000,
    });
    const obscure = fixtureTrack({
      title: 'Same Song',
      artist: 'Same Artist',
      deezerRank: 1_000,
    });
    // Identical titles/artists would merge; popularity is compared on two
    // distinct rows of the same relevance.
    const ranked = rankTracksForQuery(
      [
        { ...obscure, id: 'obscure' },
        { ...popular, id: 'popular' },
      ],
      'Same Song',
      { dedupe: false }
    );
    expect(ranked[0]?.track.id).toBe('popular');
  });

  it('never lets a very popular but unrelated song outrank the intended result', () => {
    const pool = [
      ...mamasotaPool(),
      fixtureTrack({ title: 'Unrelated Global Hit', artist: 'Superstar', deezerRank: 999_999 }),
    ];
    const { ranked } = rankLikeSearch(pool, 'mamasota');
    const unrelatedIndex = ranked.findIndex(
      (entry) => entry.track.title === 'Unrelated Global Hit'
    );
    expect(ranked[0]?.track.title).toBe('MamaZota');
    expect(unrelatedIndex).toBeGreaterThan(5);
  });

  it('treats missing popularity as neutral, not as a penalty', () => {
    const noMetadata = {
      ...fixtureTrack({ title: 'Equal Song', artist: 'Equal Artist' }),
      id: 'no-metadata',
    };
    const lowPopularity = {
      ...fixtureTrack({ title: 'Equal Song', artist: 'Equal Artist', deezerRank: 1 }),
      id: 'low-popularity',
    };
    const highPopularity = {
      ...fixtureTrack({ title: 'Equal Song', artist: 'Equal Artist', deezerRank: 900_000 }),
      id: 'high-popularity',
    };
    const ranked = rankTracksForQuery([lowPopularity, noMetadata, highPopularity], 'Equal Song', {
      dedupe: false,
    });
    const positionOf = (track: CanonicalTrack) =>
      ranked.findIndex((entry) => entry.track.id === track.id);
    expect(positionOf(highPopularity)).toBe(0);
    // Neutral sits between genuinely unpopular and genuinely popular.
    expect(positionOf(noMetadata)).toBeLessThan(positionOf(lowPopularity));
  });

  it('puts the popular "IT GIRL" above songs nobody has numbers for', () => {
    const song = (artist: string, deezerRank?: number, title = 'It Girl') =>
      fixtureTrack({ title, artist, deezerRank });
    const ranked = rankTracksForQuery(
      [
        song('Jason Derulo', 625_795),
        song('Kah-Lo, Karma Fields & Associanu'),
        song('JADE', 469_053),
        song('Shirin David', 482_211),
        song("Aliyah's Interlude", 461_554),
        song("Aliyah's Interlude", 598_814, 'It Girl (Sped up Version)'),
        song('KIDZ BOP Kids'),
        song('Pharrell Williams', 326_930),
        song('Bladee', 236_671),
        song('Kah-Lo', 269_609),
        song('The Brian Jonestown Massacre', 232_993),
        song('Penelope Scott', 208_982),
      ],
      'it girl'
    ).map(({ track }) => `${track.artists[0]?.name}: ${track.title}`);
    expect(ranked.slice(0, 4)).toEqual([
      "Aliyah's Interlude: It Girl",
      'Jason Derulo: It Girl',
      'Shirin David: It Girl',
      'JADE: It Girl',
    ]);
  });

  it('lifts a viral song only when the artist made the sped up hit', () => {
    const first = (spedUpBy: string, spedUpRank: number) =>
      rankTracksForQuery(
        [
          fixtureTrack({ title: 'Halo', artist: 'Beyoncé', deezerRank: 680_000 }),
          fixtureTrack({ title: 'Halo', artist: 'Newcomer', deezerRank: 600_000 }),
          fixtureTrack({
            title: 'Halo (Sped Up)',
            artist: spedUpBy,
            deezerRank: spedUpRank,
          }),
        ],
        'halo'
      )[0]?.track.artists[0]?.name;
    expect(first('Newcomer', 600_000)).toBe('Newcomer');
    expect(first('Newcomer', 200_000)).toBe('Beyoncé');
    expect(first('sped up nightcore', 600_000)).toBe('Beyoncé');
  });

  it('does not compare raw counts across providers (each is normalized alone)', () => {
    // Audius counts are tiny next to Deezer ranks; if they were compared raw
    // the Audius track would always lose. Normalized per provider, the most
    // engaged Audius track can still win its provider's percentile.
    const audiusA = fixtureTrack({
      title: 'Cross Provider',
      artist: 'A',
      providers: ['audius'],
      audiusPlayCount: 10_000,
      audiusFavoriteCount: 500,
    });
    const audiusB = fixtureTrack({
      title: 'Cross Provider',
      artist: 'B',
      providers: ['audius'],
      audiusPlayCount: 100,
      audiusFavoriteCount: 1,
    });
    const deezerC = fixtureTrack({
      title: 'Cross Provider',
      artist: 'C',
      deezerRank: 800_000,
    });
    const ranked = rankTracksForQuery([audiusB, audiusA, deezerC], 'Cross Provider', {
      dedupe: false,
    });
    const positionOf = (id: string) => ranked.findIndex((entry) => entry.track.id === id);
    expect(positionOf(audiusA.id)).toBeLessThan(positionOf(audiusB.id));
  });
});

describe('exact queries keep their precision', () => {
  it('still ranks a correctly spelled exact match first', () => {
    const pool = [
      fixtureTrack({ title: 'Halo', artist: 'Beyoncé', deezerRank: 900_000 }),
      fixtureTrack({ title: 'Hello', artist: 'Adele', deezerRank: 800_000 }),
    ];
    expect(topTitle(pool, 'Hello')).toBe('Hello');
    expect(scoreTrack('Hello', pool[1]!).score).toBeGreaterThan(
      scoreTrack('Hello', pool[0]!).score
    );
  });

  it('does not correct a spelling that already matches the pool', () => {
    const pool = [fixtureTrack({ title: 'Weekend', artist: 'The Weekend' })];
    const { correction } = rankLikeSearch(pool, 'weekend');
    expect(correction).toBeNull();
  });
});

describe('artist, album and playlist typo ranking', () => {
  it('finds a misspelled artist', () => {
    expect(scoreEntityName('arlen mc', 'Arlene MC')).toBeGreaterThan(50);
    expect(scoreEntityName('arlen mc', 'Arlene MC')).toBeGreaterThan(
      scoreEntityName('arlen mc', 'Arlie Cole')
    );
  });

  it('finds a misspelled album', () => {
    const album = fixtureAlbum('Thriller', 'Michael Jackson');
    expect(scoreEntityName('thriler', album.title)).toBeGreaterThan(50);
  });

  it('finds a misspelled playlist', () => {
    const playlist = fixturePlaylist('Chill Vibes Only', 'Sinc');
    expect(scoreEntityName('chill vibs', playlist.name)).toBeGreaterThan(50);
  });
});
