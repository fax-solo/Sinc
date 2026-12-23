import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '../types/index.js';
import {
  detectVersion,
  detectVersions,
  diagnoseTrackSearch,
  extractBaseStem,
  mergeAndDedupeTracks,
  personalizeRankedTracks,
  rankNamedEntities,
  rankPersonalizedTracks,
  rankTracksForQuery,
  scoreTrack,
  trackTextIdentity,
} from './search.js';

function track(
  id: string,
  title: string,
  artist: string,
  extra: Partial<CanonicalTrack> = {}
): CanonicalTrack {
  return {
    id,
    title,
    artists: [{ id: `${id}-a`, name: artist, providerIds: {}, genres: [] }],
    durationMs: 200_000,
    providerIds: { itunes: id },
    explicit: false,
    ...extra,
  };
}

function rank(query: string, tracks: CanonicalTrack[]): CanonicalTrack[] {
  return tracks
    .map((entry) => ({ track: entry, score: scoreTrack(query, entry).score }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
}

describe('ranking: title and artist relevance', () => {
  it('ranks an exact song above partial matches', () => {
    const exact = track('1', 'Blinding Lights', 'The Weeknd');
    const partial = track('2', 'Blinding Lights (Remix)', 'Some DJ');
    const unrelated = track('3', 'Lights', 'Ellie Goulding');
    expect(rank('Blinding Lights', [unrelated, partial, exact])[0]?.id).toBe('1');
  });

  it('ranks an exact artist match above a similar artist name', () => {
    expect(
      rank('The Weeknd', [
        track('1', 'Starboy', 'The Weeknd'),
        track('2', 'Blinding Lights', 'The Weekend'),
      ])[0]?.id
    ).toBe('1');
  });

  it('ranks artist + song queries correctly', () => {
    const target = track('1', 'Get Lucky', 'Daft Punk');
    const other = track('2', 'Get Lucky', 'Cover Band');
    expect(rank('Daft Punk Get Lucky', [other, target])[0]?.id).toBe('1');
  });

  it('handles a misspelled title', () => {
    expect(
      rank('Blindng Lghts', [
        track('1', 'Blinding Lights', 'The Weeknd'),
        track('2', 'Other Song', 'Other'),
      ])[0]?.id
    ).toBe('1');
  });

  it('handles a misspelled artist', () => {
    expect(
      rank('The Wiknd', [track('1', 'Starboy', 'The Weeknd'), track('2', 'Starboy', 'Random')])[0]
        ?.id
    ).toBe('1');
  });

  it('does not rank a same-title song by a different artist first', () => {
    const wanted = track('1', 'Hello', 'Adele');
    const clash = track('2', 'Hello', 'Lionel Richie');
    expect(rank('Hello Adele', [clash, wanted])[0]?.id).toBe('1');
  });

  it('rewards featured artist matches', () => {
    const withFeature = track('1', 'Song', 'Main', {
      artists: [
        { id: 'm', name: 'Main', providerIds: {}, genres: [] },
        { id: 'f', name: 'Featured Star', providerIds: {}, genres: [] },
      ],
    });
    const without = track('2', 'Song', 'Other');
    expect(rank('Featured Star', [without, withFeature])[0]?.id).toBe('1');
  });

  it('penalizes unrelated extra query tokens', () => {
    const clean = scoreTrack('After Dark Mr.Kitty', track('1', 'After Dark', 'Mr.Kitty'));
    const noisy = scoreTrack('After Dark Mr.Kitty xyzxyz', track('1', 'After Dark', 'Mr.Kitty'));
    expect(clean.score).toBeGreaterThan(noisy.score);
  });

  it('rewards album relevance as a secondary signal', () => {
    const withAlbum = track('1', 'Track', 'Artist', {
      album: {
        id: 'alb',
        title: 'After Hours',
        artist: { id: 'a', name: 'Artist', providerIds: {}, genres: [] },
        trackCount: 10,
        providerIds: {},
        type: 'album',
      },
    });
    expect(scoreTrack('After Hours', withAlbum).matchReasons).toContain('album_exact');
  });

  it('boosts exact ISRC queries above text matches', () => {
    const isrcTrack = track('1', 'Blinding Lights', 'The Weeknd', { isrc: 'USUM71924612' });
    const textTrack = track('2', 'USUM71924612', 'Someone');
    expect(rank('USUM71924612', [textTrack, isrcTrack])[0]?.id).toBe('1');
  });

  it('uses provider confidence only as a small tie-breaker', () => {
    const multi = track('1', 'Same Song', 'Same Artist', {
      providerIds: { itunes: '1', deezer: '2', musicbrainz: 'mbid' },
    });
    const single = track('2', 'Same Song', 'Same Artist');
    const multiScore = scoreTrack('Same Song', multi).score;
    const singleScore = scoreTrack('Same Song', single).score;
    expect(multiScore).toBeGreaterThan(singleScore);
    expect(multiScore - singleScore).toBeLessThanOrEqual(10);
  });
});

describe('ranking: fuzzy typo tolerance', () => {
  it('finds mamazota when the user types mamasota', () => {
    expect(
      rank('mamasota', [
        track('1', 'Something Else', 'Other'),
        track('2', 'Mamazota', 'Mamazota'),
      ])[0]?.id
    ).toBe('2');
  });

  it('tolerates one substituted, missing or extra character', () => {
    expect(rank('blinding lites', [track('1', 'Blinding Lights', 'The Weeknd')])[0]?.id).toBe('1');
    expect(rank('blnding lights', [track('1', 'Blinding Lights', 'The Weeknd')])[0]?.id).toBe('1');
    expect(rank('blindingg lights', [track('1', 'Blinding Lights', 'The Weeknd')])[0]?.id).toBe(
      '1'
    );
  });

  it('tolerates transposed adjacent characters', () => {
    expect(rank('mamaztoa', [track('1', 'Mamazota', 'Artist')])[0]?.id).toBe('1');
    expect(rank('Blidning Lgihts', [track('1', 'Blinding Lights', 'The Weeknd')])[0]?.id).toBe('1');
  });

  it('finds partial titles and partial artists', () => {
    expect(rank('blinding', [track('1', 'Blinding Lights', 'The Weeknd')])[0]?.id).toBe('1');
    expect(rank('week', [track('1', 'Starboy', 'The Weeknd')])[0]?.id).toBe('1');
  });

  it('handles multi-word and title+artist queries with a typo', () => {
    const target = track('1', 'Blinding Lights', 'The Weeknd');
    expect(rank('blinding lghts weeknd', [track('2', 'Other', 'Other'), target])[0]?.id).toBe('1');
    expect(rank('the weeknd bliding lights', [track('2', 'Hello', 'Adele'), target])[0]?.id).toBe(
      '1'
    );
  });

  it('handles punctuation, apostrophes and extra whitespace', () => {
    expect(rank("  hips   don't   lie  ", [track('1', 'Hips Dont Lie', 'Shakira')])[0]?.id).toBe(
      '1'
    );
  });

  it('keeps exact matches ahead of weak fuzzy matches', () => {
    const exact = track('1', 'Mamazota', 'Artist');
    const weak = track('2', 'Mamacita', 'Artist');
    expect(rank('mamazota', [weak, exact])[0]?.id).toBe('1');
  });

  it('does not let unrelated results dominate a typo query', () => {
    const ranked = rank('mamasota', [
      track('1', 'Completely Different', 'Nobody'),
      track('2', 'Mamazota', 'Mamazota'),
    ]);
    expect(ranked[0]?.id).toBe('2');
    expect(scoreTrack('mamasota', ranked[0]!).score).toBeGreaterThan(
      scoreTrack('mamasota', ranked[1]!).score
    );
  });
});

describe('ranking: explainable features', () => {
  it('marks a supported correction as a corrected title', () => {
    const ranked = rankTracksForQuery([track('1', 'Mamazota', 'Arlene MC')], 'mamasota', {
      correctedQuery: 'mamazota',
      correctionConfidence: 0.9,
    });
    expect(ranked[0]?.features.correctedTitle).toBe(true);
    expect(ranked[0]?.features.exactTitle).toBe(false);
    expect(ranked[0]?.correction).toBe('mamazota');
    expect(ranked[0]?.matchReasons.some((r) => r.startsWith('typo_corrected_title'))).toBe(true);
  });

  it('adds the artist-confirmation feature when the artist is in the corrected query', () => {
    const ranked = rankTracksForQuery([track('1', 'Mamazota', 'Arlene MC')], 'mamazota arlen', {
      correctedQuery: 'mamazota arlene',
      correctionConfidence: 0.9,
    });
    expect(ranked[0]?.features.correctedTitle).toBe(true);
    expect(ranked[0]?.features.correctedTitleArtistConfirmed).toBe(true);
  });

  it('does not confirm the artist when it is absent from the query', () => {
    const ranked = rankTracksForQuery([track('1', 'Mamazota', 'Arlene MC')], 'mamasota', {
      correctedQuery: 'mamazota',
      correctionConfidence: 0.9,
    });
    expect(ranked[0]?.features.correctedTitleArtistConfirmed).toBe(false);
  });

  it('keeps an exact literal match ahead of a low-confidence correction', () => {
    const exact = track('1', 'Mamasota', 'Pitbull');
    const corrected = track('2', 'Mamazota', 'Arlene MC');
    const ranked = rankTracksForQuery([corrected, exact], 'mamasota', {
      correctedQuery: 'mamazota',
      correctionConfidence: 0.01,
    });
    expect(ranked[0]?.track.id).toBe('1');
  });
});

describe('ranking: diagnostics', () => {
  it('explains every candidate with evidence and its final position', () => {
    const rows = diagnoseTrackSearch(
      [track('1', 'Hello', 'Lionel Richie'), track('2', 'Mamazota', 'Arlene MC')],
      'mamasota',
      { correctedQuery: 'mamazota' }
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.finalPosition).toBe(1);
    expect(rows[0]?.trackId).toBe('2');
    expect(rows[0]?.matchType).toBe('corrected_title');
    expect(rows[0]?.normalizedTitle).toBe('mamazota');
    expect(rows[0]?.normalizedArtist).toBe('arlene mc');
    expect(rows[0]?.dedupeIdentity).toMatch(/^itunes:2$/);
    expect(rows[0]?.relevanceScore).toBeGreaterThan(rows[1]?.relevanceScore ?? 0);
    expect(rows[1]?.finalPosition).toBe(2);
  });

  it('reports isrc identity when it is the dedupe key', () => {
    const rows = diagnoseTrackSearch(
      [track('1', 'Blinding Lights', 'The Weeknd', { isrc: 'USUM71924612' })],
      'USUM71924612'
    );
    expect(rows[0]?.dedupeIdentity).toBe('isrc:USUM71924612');
    expect(rows[0]?.matchType).toBe('isrc_identity');
  });
});

describe('ranking: shared entity pipeline', () => {
  const artists = [
    { id: 'a', name: 'Arlie Cole', popularity: 0.1 },
    { id: 'b', name: 'Arlene MC', popularity: 0.9 },
    { id: 'c', name: 'Arlene MC Tribute', popularity: 0.2 },
  ];

  it('ranks a typo artist query with the intended artist first', () => {
    const ranked = rankNamedEntities(artists, 'arlen mc', {
      namesOf: (artist) => [artist.name],
      popularityOf: (artist) => artist.popularity,
    });
    expect(ranked[0]?.item.id).toBe('b');
  });

  it('uses a corrected query without replacing the literal one', () => {
    const ranked = rankNamedEntities(artists, 'arln mc', {
      namesOf: (artist) => [artist.name],
      correctedQuery: 'arlene mc',
    });
    expect(ranked[0]?.item.id).toBe('b');
    expect(ranked[0]?.matchType).toBe('corrected');
  });

  it('keeps popularity from rescuing an unrelated entity', () => {
    const ranked = rankNamedEntities(
      [
        { id: 'hit', name: 'Completely Different', popularity: 1 },
        { id: 'match', name: 'Thriller', popularity: 0 },
      ],
      'thriller',
      { namesOf: (item) => [item.name], popularityOf: (item) => item.popularity }
    );
    expect(ranked[0]?.item.id).toBe('match');
  });
});

describe('ranking: multilingual', () => {
  it('matches an Arabic title with diacritics', () => {
    expect(
      rank('مكانك', [track('1', 'مَكَانَك', 'عمرو دياب'), track('2', 'تملي معاك', 'عمرو دياب')])[0]
        ?.id
    ).toBe('1');
  });

  it('matches Arabic alef variants', () => {
    expect(rank('احمد', [track('1', 'أحمد', 'فنان'), track('2', 'محمد', 'فنان')])[0]?.id).toBe('1');
  });

  it('matches mixed Arabic/English queries', () => {
    expect(
      rank('Amr Diab مكانك', [
        track('1', 'مكانك', 'Amr Diab'),
        track('2', 'يا انا يا لا', 'Amr Diab'),
      ])[0]?.id
    ).toBe('1');
  });

  it('matches a transliterated title across scripts', () => {
    const arabic = track('1', 'تملي معاك', 'عمرو دياب');
    const scored = scoreTrack('tamally maak', arabic);
    expect(scored.matchReasons).toContain('title_transliteration');
    expect(scored.score).toBeGreaterThan(0);
  });

  it('matches transliteration only when the consonant skeleton agrees', () => {
    // "Amr Diab" and "عمرو دياب" are a verified alias: the alias layer is a
    // stronger explanation than the generic skeleton.
    const arabicOnly = track('1', 'تملي معاك', 'عمرو دياب');
    expect(scoreTrack('amr diab', arabicOnly).matchReasons).toContain('exact_artist_alias');
    expect(scoreTrack('amr diab', arabicOnly).score).toBeGreaterThan(0);
    // Names without a curated alias still rely on the conservative skeleton.
    const generic = track('3', 'Song', 'شريف');
    expect(scoreTrack('sherif', generic).matchReasons).toContain('artist_transliteration');
    // A different Arabic artist is not equivalent.
    const unrelated = track('2', 'كلام', 'محمد منير');
    expect(scoreTrack('amr diab', unrelated).matchReasons).not.toContain('artist_transliteration');
  });
});

describe('ranking: versions stay distinguishable', () => {
  it('prefers studio over live when no version is requested', () => {
    const studio = track('1', 'Hotel California', 'Eagles');
    const live = track('2', 'Hotel California (Live)', 'Eagles');
    expect(rank('Hotel California', [live, studio])[0]?.id).toBe('1');
  });

  it('prefers the remix when a remix is requested', () => {
    const original = track('1', 'After Dark', 'Mr.Kitty');
    const remix = track('2', 'After Dark (Remix)', 'Mr.Kitty');
    expect(rank('After Dark Remix', [original, remix])[0]?.id).toBe('2');
  });

  it('keeps a cover behind the original for the same query', () => {
    const original = track('1', 'Wonderwall', 'Oasis');
    const cover = track('2', 'Wonderwall (Cover)', 'Tribute Band');
    expect(rank('Wonderwall', [cover, original])[0]?.id).toBe('1');
  });

  it('does not treat a song literally titled "Live Forever" as a live version', () => {
    expect(detectVersion('Live Forever')).toBeNull();
    expect(detectVersion('Song (Live)')).toBe('live');
    expect(extractBaseStem('Live Forever')).toBe('live forever');
  });

  it('detects every version tag without matching ordinary words', () => {
    expect(detectVersions('Live Forever')).toEqual([]);
    expect(detectVersions('Song (Live Remix)')).toEqual(expect.arrayContaining(['live', 'remix']));
    expect(detectVersions('Special Edition')).toEqual([]);
    expect(trackTextIdentity(track('1', 'Live Forever', 'Artist'))).toContain('|original');
  });

  it('does not merge a title that merely contains a version word', () => {
    expect(
      mergeAndDedupeTracks([
        track('1', 'Live Forever', 'Artist'),
        track('2', 'Live Forever (Live)', 'Artist'),
      ])
    ).toHaveLength(2);
  });

  it('matches a remaster request against a remastered title', () => {
    const remastered = track('1', 'Song (Remastered 2011)', 'Artist');
    const plain = track('2', 'Song', 'Artist');
    expect(scoreTrack('Song Remaster', remastered).score).toBeGreaterThan(
      scoreTrack('Song Remaster', plain).score
    );
  });

  it('does not merge a remix of a live version with the studio original', () => {
    const original = track('1', 'Song', 'Artist');
    const remixLive = track('2', 'Song (Live Remix)', 'Artist');
    expect(mergeAndDedupeTracks([original, remixLive])).toHaveLength(2);
  });
});

describe('deduplication: identity priority', () => {
  it('merges across providers on the same ISRC', () => {
    const a = track('1', 'Blinding Lights', 'The Weeknd', {
      isrc: 'USUM71924612',
      providerIds: { itunes: '1' },
    });
    const b = track('2', 'Blinding Lights', 'The Weeknd', {
      isrc: 'USUM71924612',
      providerIds: { deezer: '2' },
    });
    const merged = mergeAndDedupeTracks([a, b]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.providerIds).toEqual({ itunes: '1', deezer: '2' });
  });

  it('merges across providers on the same recording MBID', () => {
    const a = track('1', 'Song', 'Artist', { providerIds: { itunes: '1', musicbrainz: 'mb-1' } });
    const b = track('2', 'Song', 'Artist', { providerIds: { deezer: '2', musicbrainz: 'mb-1' } });
    const merged = mergeAndDedupeTracks([a, b]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.providerIds['deezer']).toBe('2');
  });

  it('merges the same track with different provider ids when text identity agrees', () => {
    const merged = mergeAndDedupeTracks([
      track('1', 'Blinding Lights', 'The Weeknd'),
      track('2', 'Blinding Lights', 'The Weeknd', { providerIds: { deezer: '2' } }),
    ]);
    expect(merged).toHaveLength(1);
  });

  it('never merges the same title by different artists', () => {
    expect(
      mergeAndDedupeTracks([track('1', 'Hello', 'Adele'), track('2', 'Hello', 'Lionel Richie')])
    ).toHaveLength(2);
  });

  it('never merges different providers that reuse the same numeric id', () => {
    expect(
      mergeAndDedupeTracks([
        track('1', 'Alpha', 'Artist A', { providerIds: { itunes: '42' } }),
        track('2', 'Beta', 'Artist B', { providerIds: { deezer: '42' } }),
      ])
    ).toHaveLength(2);
  });

  it('never merges different versions by the same artist', () => {
    expect(
      mergeAndDedupeTracks([
        track('1', 'Song', 'Artist'),
        track('2', 'Song (Acoustic)', 'Artist'),
        track('3', 'Song (Live)', 'Artist'),
      ])
    ).toHaveLength(3);
  });

  it('never merges different recordings that share a duration', () => {
    const a = track('1', 'Song', 'Artist', { durationMs: 200_000 });
    const b = track('2', 'Song (Live)', 'Artist', { durationMs: 200_000 });
    expect(mergeAndDedupeTracks([a, b])).toHaveLength(2);
  });

  it('keeps tracks separate when a strong identifier conflicts, even with identical text', () => {
    const a = track('1', 'Song', 'Artist', { isrc: 'USUM71924612' });
    const b = track('2', 'Song', 'Artist', { isrc: 'GBAYE0601498' });
    expect(mergeAndDedupeTracks([a, b])).toHaveLength(2);
  });

  it('merges by text when identifiers are missing', () => {
    expect(
      mergeAndDedupeTracks([track('1', 'Song', 'Artist'), track('2', 'Song', 'Artist')])
    ).toHaveLength(1);
  });
});

describe('personalization safety', () => {
  const row = (id: string, score: number) => ({
    track: track(id, 'After Dark', 'Mr.Kitty'),
    score,
  });

  it('never moves a result across a clearly stronger relevance band', () => {
    const rows = [row('strong', 200), row('weaker', 120)];
    const personalized = personalizeRankedTracks(rows, { favoriteTrackIds: new Set(['weaker']) });
    expect(personalized[0]?.track.id).toBe('strong');
  });

  it('reorders comparable rows using bounded affinity', () => {
    const rows = [row('first', 130), row('second', 120)];
    const personalized = personalizeRankedTracks(rows, { favoriteTrackIds: new Set(['second']) });
    expect(personalized[0]?.track.id).toBe('second');
    expect(personalized[0]?.personalizationBoost).toBeGreaterThan(0);
  });

  it('is deterministic regardless of provider response order', () => {
    const signals = { favoriteTrackIds: new Set(['b']) };
    const forward = personalizeRankedTracks([row('a', 120), row('b', 120)], signals);
    const backward = personalizeRankedTracks([row('b', 120), row('a', 120)], signals);
    expect(forward.map((entry) => entry.track.id)).toEqual(backward.map((entry) => entry.track.id));
  });

  it('measurably moves a relevant favorite up and never lifts an unrelated one', () => {
    const first = track('1', 'After Dark', 'Mr.Kitty');
    const second = track('2', 'After Dark', 'Mr.Kitty');
    const unrelated = track('3', 'Zzz', 'Nobody');
    const rankOf = (rows: ReturnType<typeof rankPersonalizedTracks>, id: string) =>
      rows.findIndex((row) => row.track.id === id);

    const plain = rankPersonalizedTracks('After Dark', [first, second, unrelated], {
      enabled: false,
    });
    const personalized = rankPersonalizedTracks('After Dark', [first, second, unrelated], {
      favoriteTrackIds: new Set(['2', '3']),
      enabled: true,
    });

    // The relevant favorite improves its position...
    expect(rankOf(plain, '2')).toBe(1);
    expect(rankOf(personalized, '2')).toBe(0);
    // ...while an unrelated favorite stays at the bottom.
    expect(rankOf(personalized, '3')).toBe(personalized.length - 1);
  });

  it('keeps an exact match above an unrelated favorite', () => {
    const ranked = rankPersonalizedTracks(
      'Hotel California',
      [track('2', 'California Love', '2Pac'), track('1', 'Hotel California', 'Eagles')],
      { favoriteTrackIds: new Set(['2']), favoriteArtistNames: new Set(['2pac']), enabled: true }
    );
    expect(ranked[0]?.track.id).toBe('1');
  });

  it('downranks disliked and skipped tracks but keeps them findable', () => {
    const neutral = track('1', 'After Dark', 'Mr.Kitty');
    const disliked = track('2', 'After Dark', 'Mr.Kitty');
    const ranked = rankPersonalizedTracks('After Dark', [disliked, neutral], {
      thumbsDownTrackIds: new Set(['2']),
      skippedTrackIds: new Set(['2']),
      enabled: true,
    });
    expect(ranked[0]?.track.id).toBe('1');
    expect(ranked.map((row) => row.track.id)).toContain('2');
  });
});

describe('cross-script artist matching', () => {
  it('recovers an Arabic artist from a Latin query', () => {
    const arabic = track('1', 'Tamally Maak', 'عمرو دياب');
    const other = track('2', 'Tamally Maak', 'محمد منير');
    expect(rank('Amr Diab', [other, arabic])[0]?.id).toBe('1');
  });
});
