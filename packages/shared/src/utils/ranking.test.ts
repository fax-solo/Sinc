import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '../types/index.js';
import {
  detectVersion,
  extractBaseStem,
  mergeAndDedupeTracks,
  rankPersonalizedTracks,
  scoreTrack,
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

  it('does not fabricate transliteration matches without evidence', () => {
    // "Amr Diab" is not an automatic transliteration of "عمرو دياب".
    const arabicOnly = track('1', 'تملي معاك', 'عمرو دياب');
    expect(scoreTrack('amr diab', arabicOnly).matchReasons).not.toContain('title_all_tokens');
    expect(scoreTrack('amr diab', arabicOnly).score).toBeLessThan(40);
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
  it('keeps an exact match above an unrelated favorite', () => {
    const ranked = rankPersonalizedTracks(
      'Hotel California',
      [track('2', 'California Love', '2Pac'), track('1', 'Hotel California', 'Eagles')],
      { favoriteTrackIds: new Set(['2']), favoriteArtistNames: new Set(['2pac']), enabled: true }
    );
    expect(ranked[0]?.track.id).toBe('1');
  });
});
