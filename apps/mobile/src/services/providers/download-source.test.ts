import { describe, expect, it } from 'vitest';
import type { CanonicalTrack } from '@sinc/shared';
import {
  extensionForDownloadSource,
  findAudiusSource,
  hasForbiddenVariant,
  parseArchiveLength,
  pickArchiveFile,
  pickArchiveTrack,
  scoreArchiveFile,
  searchTitle,
  validateDownloadHit,
  validateSearchHit,
} from './download-source';

function track(title: string, artist: string, durationMs: number): CanonicalTrack {
  return {
    id: `itunes:${title}`,
    title,
    durationMs,
    artists: [{ id: `artist:${artist}`, name: artist, providerIds: {}, genres: [] }],
    providerIds: {},
    explicit: false,
  };
}

describe('extensionForDownloadSource', () => {
  it('preserves the audio container served by the provider', () => {
    expect(
      extensionForDownloadSource({
        url: 'https://archive.org/download/item/song.ogg',
        mimeType: 'audio/ogg',
      })
    ).toBe('ogg');
    expect(
      extensionForDownloadSource({
        url: 'https://archive.org/download/item/song.flac?download=1',
        mimeType: 'audio/flac',
      })
    ).toBe('flac');
    expect(
      extensionForDownloadSource({
        url: 'https://archive.org/download/item/song.m4a',
        mimeType: 'audio/mp4',
      })
    ).toBe('m4a');
  });

  it('falls back to MIME and canonicalizes audio-only mp4 names', () => {
    expect(
      extensionForDownloadSource({
        url: 'https://example.test/download/123',
        mimeType: 'audio/ogg; codecs=opus',
      })
    ).toBe('ogg');
    expect(
      extensionForDownloadSource({
        url: 'https://example.test/download/clip.mp4',
        mimeType: 'audio/mp4',
      })
    ).toBe('m4a');
    expect(
      extensionForDownloadSource({
        url: 'https://example.test/download/unknown',
        mimeType: 'application/octet-stream',
      })
    ).toBe('mp3');
  });
});

describe('searchTitle', () => {
  it('preserves requested live, radio and bracketed variants', () => {
    expect(searchTitle('Song (Live)')).toBe('Song (Live)');
    expect(searchTitle('Song [Live]')).toBe('Song [Live]');
    expect(searchTitle('Song (Radio Edit)')).toBe('Song (Radio Edit)');
    expect(searchTitle('Song [Radio Edit]')).toBe('Song [Radio Edit]');
    expect(searchTitle('Song [Remix]')).toBe('Song [Remix]');
    expect(searchTitle('Song (Live at Wembley)')).toBe('Song (Live at Wembley)');
    expect(searchTitle('Song (Remixes)')).toBe('Song (Remixes)');
    expect(searchTitle('Song - Live')).toBe('Song - Live');
  });

  it('still drops bracketed noise and alt titles anywhere in the title', () => {
    expect(searchTitle('Song (Live) [Official Audio]')).toBe('Song (Live)');
    expect(searchTitle('Song [Official Audio]')).toBe('Song');
    expect(searchTitle('Song (feat. Someone)')).toBe('Song');
    expect(searchTitle('Song (Alive)')).toBe('Song');
  });

  it('keeps the requested variant through download validation', () => {
    const requested = searchTitle('Daylight (Live)');
    expect(
      validateDownloadHit(
        requested,
        'Ariana Grande',
        'Daylight (Live)',
        'Ariana Grande',
        260_000,
        260_000
      )
    ).toBe(true);
  });

  it('keeps compound slow/reverb identity through query and validation', () => {
    const requested = searchTitle('Song (Slowed + Reverb)');
    expect(requested).toBe('Song (Slowed + Reverb)');
    expect(
      validateDownloadHit(
        requested,
        'Artist',
        'Song - Slowed and Reverb',
        'Artist',
        200_000,
        200_000
      )
    ).toBe(true);
    expect(
      validateDownloadHit(requested, 'Artist', 'Song (Slowed)', 'Artist', 200_000, 200_000)
    ).toBe(false);
    expect(validateDownloadHit(requested, 'Artist', 'Song', 'Artist', 200_000, 200_000)).toBe(
      false
    );
  });
});

describe('pickArchiveFile', () => {
  it('accepts real Archive audio files (format "VBR MP3")', () => {
    expect(pickArchiveFile([{ name: 'show-2024-02-18.mp3', format: 'VBR MP3' }])).toEqual({
      name: 'show-2024-02-18.mp3',
    });
  });

  it('accepts Ogg Vorbis files', () => {
    expect(pickArchiveFile([{ name: 'track.ogg', format: 'Ogg Vorbis' }])).toEqual({
      name: 'track.ogg',
    });
  });

  it('rejects torrents, images and metadata', () => {
    expect(
      pickArchiveFile([
        { name: 'item_archive.torrent', format: 'Archive BitTorrent' },
        { name: 'cover.jpg', format: 'JPEG' },
        { name: 'meta.xml', format: 'Metadata' },
      ])
    ).toBeNull();
  });

  it('prefers full mp3s over previews and derived junk', () => {
    const picked = pickArchiveFile([
      { name: 'track_64kb.mp3', format: 'VBR MP3' },
      { name: 'track_spectrogram.png', format: 'PNG' },
      { name: 'track.mp3', format: 'VBR MP3' },
    ]);
    expect(picked).toEqual({ name: 'track.mp3' });
  });

  it('orders containers by the requested quality tier', () => {
    const files = [
      { name: 'track.mp3', format: 'VBR MP3' },
      { name: 'track.flac', format: 'Flac' },
    ];
    expect(pickArchiveFile(files, 'lossless')?.name).toBe('track.flac');
    expect(pickArchiveFile(files, 'standard')?.name).toBe('track.mp3');
    // No preference keeps the legacy scoring (clean mp3 wins).
    expect(pickArchiveFile(files)?.name).toBe('track.mp3');
  });

  it('returns null when nothing playable exists', () => {
    expect(pickArchiveFile([])).toBeNull();
    expect(pickArchiveFile([{ name: 'notes.txt', format: 'Text' }])).toBeNull();
  });
});

describe('scoreArchiveFile', () => {
  it('ranks clean mp3s above samples', () => {
    expect(scoreArchiveFile('a.mp3')).toBeGreaterThan(scoreArchiveFile('a_64kb.mp3'));
  });
});

describe('parseArchiveLength', () => {
  it('parses seconds and clock formats', () => {
    expect(parseArchiveLength('176.17')).toBe(176_170);
    expect(parseArchiveLength(198.13)).toBe(198_130);
    expect(parseArchiveLength('3:18')).toBe(198_000);
    expect(parseArchiveLength('1:02:03')).toBe(3_723_000);
    expect(parseArchiveLength(undefined)).toBe(0);
    expect(parseArchiveLength('n/a')).toBe(0);
  });
});

describe('validateDownloadHit', () => {
  it('accepts a title/artist/duration match inside the tight window', () => {
    expect(
      validateDownloadHit(
        'Daylight',
        'Ariana Grande',
        'Daylight (Album Version)',
        'Ariana Grande',
        210_000,
        210_000
      )
    ).toBe(true);
  });

  it('rejects a same-title file by a different artist', () => {
    expect(
      validateDownloadHit(
        'Birds of a Feather',
        'Billie Eilish',
        'Birds of a feather',
        'All Star Trio and their Orchestra',
        198_000,
        210_000
      )
    ).toBe(false);
  });

  it('rejects a cover label even when the item creator matches the artist', () => {
    expect(
      validateDownloadHit(
        'Espresso',
        'Sabrina Carpenter',
        'Espresso',
        'Sabrina Carpenter',
        176_000,
        175_000,
        ['Soundcloudaud.com Espresso Sabrina Carpenter ( Best Cover Ever )']
      )
    ).toBe(false);
  });

  it('rejects a near-exact title whose length is off by more than the tolerance', () => {
    expect(
      validateDownloadHit(
        'Birds of a Feather',
        'Billie Eilish',
        'Birds of a Feather',
        'Billie Eilish',
        198_000,
        210_000
      )
    ).toBe(false);
  });

  it('accepts a valid 4-second intro/outro difference', () => {
    expect(
      validateDownloadHit(
        'Daylight',
        'Ariana Grande',
        'Daylight',
        'Ariana Grande',
        214_000,
        210_000
      )
    ).toBe(true);
  });
});

describe('pickArchiveTrack', () => {
  // Rights are a separate gate from identity: these cases exercise identity,
  // so they pass an explicitly permitted license.
  const PERMITTED = { state: 'verified_permitted' as const };
  const pickArchive = (
    files: Parameters<typeof pickArchiveTrack>[0],
    t: Parameters<typeof pickArchiveTrack>[1],
    itemTitles: readonly string[] = [],
    itemArtist = ''
  ) => pickArchiveTrack(files, t, itemTitles, itemArtist, undefined, PERMITTED);

  it('selects the matching track from a multi-track album item', () => {
    const picked = pickArchive(
      [
        {
          name: '01 Intro.mp3',
          format: 'VBR MP3',
          title: 'Intro',
          artist: 'Ariana Grande',
          length: '0:30',
        },
        {
          name: '05 Daylight.mp3',
          format: 'VBR MP3',
          title: 'Daylight',
          artist: 'Ariana Grande',
          length: '3:30',
        },
      ],
      track('Daylight', 'Ariana Grande', 210_000)
    );
    expect(picked?.file.name).toBe('05 Daylight.mp3');
  });

  it('returns null instead of taking an unrelated track from the item', () => {
    const picked = pickArchive(
      [
        {
          name: '01 Intro.mp3',
          format: 'VBR MP3',
          title: 'Intro',
          artist: 'Ariana Grande',
          length: '0:30',
        },
      ],
      track('Daylight', 'Ariana Grande', 210_000)
    );
    expect(picked).toBeNull();
  });

  it('rejects the Espresso cover item entirely', () => {
    const picked = pickArchive(
      [
        {
          name: 'soundcloudaud.com_Espresso - Sabrina Carpenter ( Best Cover Ever ).mp3',
          format: 'VBR MP3',
          artist: '',
          length: '176.17',
        },
      ],
      track('Espresso', 'Sabrina Carpenter', 175_000),
      ['Soundcloudaud.com Espresso Sabrina Carpenter ( Best Cover Ever )'],
      'Sabrina Carpenter'
    );
    expect(picked).toBeNull();
  });

  it('rejects the unrelated 1920s "Birds of a Feather" recording', () => {
    const picked = pickArchive(
      [
        {
          name: 'Birds of a feather - All Star Trio and their Orchestra.mp3',
          format: 'VBR MP3',
          title: 'Birds of a feather',
          artist: 'All Star Trio and their Orchestra, J. MCGOWAN, E. MORAN',
          length: '03:18',
        },
      ],
      track('Birds of a Feather', 'Billie Eilish', 210_000),
      ['Birds of a feather'],
      'All Star Trio and their Orchestra'
    );
    expect(picked).toBeNull();
  });

  it('uses the item creator when file-level artist metadata is absent', () => {
    const picked = pickArchive(
      [{ name: 'Daylight.mp3', format: 'VBR MP3', title: 'Daylight', length: '3:30' }],
      track('Daylight', 'Ariana Grande', 210_000),
      [],
      'Ariana Grande'
    );
    expect(picked?.file.name).toBe('Daylight.mp3');
  });

  it('selects the exact requested variant over the plain recording', () => {
    const picked = pickArchive(
      [
        {
          name: 'song.mp3',
          format: 'VBR MP3',
          title: 'Song',
          artist: 'Artist',
          length: '3:20',
        },
        {
          name: 'song-slowed-reverb.mp3',
          format: 'VBR MP3',
          title: 'Song (Slowed + Reverb)',
          artist: 'Artist',
          length: '3:20',
        },
      ],
      track('Song (Slowed + Reverb)', 'Artist', 200_000)
    );
    expect(picked?.file.name).toBe('song-slowed-reverb.mp3');
  });

  it('rejects an item that only has the altered version when the original was requested', () => {
    const picked = pickArchive(
      [
        {
          name: 'song-slowed.mp3',
          format: 'VBR MP3',
          title: 'Song (Slowed + Reverb)',
          artist: 'Artist',
          length: '3:20',
        },
      ],
      track('Song', 'Artist', 200_000)
    );
    expect(picked).toBeNull();
  });

  it('prefers the exact recording over a remaster of it', () => {
    const picked = pickArchive(
      [
        {
          name: 'song-remaster.mp3',
          format: 'VBR MP3',
          title: 'Song (Remaster)',
          artist: 'Artist',
          length: '3:20',
        },
        {
          name: 'song.mp3',
          format: 'VBR MP3',
          title: 'Song',
          artist: 'Artist',
          length: '3:20',
        },
      ],
      track('Song', 'Artist', 200_000)
    );
    expect(picked?.file.name).toBe('song.mp3');
  });
});

describe('validateSearchHit', () => {
  it('accepts a title/artist/duration match', () => {
    expect(
      validateSearchHit(
        'Daylight',
        'Ariana Grande',
        'Daylight (Album Version)',
        'ArianaGrande',
        210_000,
        210_000
      )
    ).toBe(true);
  });

  it('rejects a different song whose title merely shares tokens', () => {
    expect(
      validateSearchHit('Runaway', 'Aurora', 'Runaway Baby', 'Some Band', 95_000, 240_000)
    ).toBe(false);
  });

  it('rejects zero artist evidence even on an exact title', () => {
    expect(validateSearchHit('Daylight', 'Ariana Grande', 'Daylight', '', 210_000, 210_000)).toBe(
      false
    );
    expect(
      validateSearchHit('Daylight', 'Ariana Grande', 'Daylight', 'Cover Nation', 210_000, 210_000)
    ).toBe(false);
  });

  it('skips the artist requirement only when the request has no artist', () => {
    expect(validateSearchHit('Daylight', '', 'Daylight', 'Someone Else', 210_000, 210_000)).toBe(
      true
    );
  });

  it('rejects a tight-title hit whose duration is far off', () => {
    expect(
      validateSearchHit('Daylight', 'Ariana Grande', 'Daylight', 'Ariana Grande', 60_000, 210_000)
    ).toBe(false);
  });

  it('ignores durations that the provider does not report', () => {
    expect(
      validateSearchHit('Daylight', 'Ariana Grande', 'Daylight', 'Ariana Grande', 0, 210_000)
    ).toBe(true);
  });

  it('rejects an alteration the query never asked for (sped up / live / karaoke)', () => {
    expect(
      validateSearchHit(
        'Daylight',
        'Ariana Grande',
        'Daylight (Sped Up)',
        'Ariana Grande',
        210_000,
        210_000
      )
    ).toBe(false);
    expect(
      validateSearchHit(
        'Daylight',
        'Ariana Grande',
        'Daylight (Live in London)',
        'Ariana Grande',
        260_000,
        210_000
      )
    ).toBe(false);
    expect(
      validateSearchHit(
        'Daylight',
        'Ariana Grande',
        'Daylight Karaoke',
        'Sing It',
        210_000,
        210_000
      )
    ).toBe(false);
  });

  it('keeps accepting the canonical original even when words merely contain a tag', () => {
    // "Stayin' Alive" embeds "live" — boundary-safe matching must not treat it
    // as a live recording.
    expect(
      validateSearchHit("Stayin' Alive", 'Bee Gees', "Stayin' Alive", 'Bee Gees', 285_000, 285_000)
    ).toBe(true);
  });

  it('accepts requested variants verbatim', () => {
    expect(
      validateSearchHit(
        'Daylight (Live)',
        'Ariana Grande',
        'Daylight (Live)',
        'Ariana Grande',
        260_000,
        260_000
      )
    ).toBe(true);
  });

  it('matches a collab request by any credited artist', () => {
    expect(validateSearchHit('Water', 'Tyla & Gunna', 'Water', 'Tyla', 200_000, 200_000)).toBe(
      true
    );
    expect(
      validateSearchHit('Water', 'Tyla, Gunna & Skillibeng', 'Water', 'Gunna', 200_000, 200_000)
    ).toBe(true);
    expect(
      validateSearchHit('Water', 'Tyla & Gunna', 'Water', 'Trending Mozambique', 200_000, 200_000)
    ).toBe(false);
  });
});

describe('hasForbiddenVariant', () => {
  it('derivative spellings of forbidden tags still match', () => {
    expect(hasForbiddenVariant('Golden Hour', 'Golden Hour (Instrumentals)')).toBe(true);
    expect(hasForbiddenVariant('Rehab', 'Rehab 1 Hour Loop Version')).toBe(true);
    expect(hasForbiddenVariant('Levitating', 'A Tribute to Dua Lipa - Levitating')).toBe(true);
    expect(hasForbiddenVariant("Stayin' Alive", "Stayin' Alive")).toBe(false);
    expect(hasForbiddenVariant('Golden Hour', 'Golden Hour (Album Version)')).toBe(false);
  });

  it('refuses an unrequested remix when saving, but allows a requested one', () => {
    const request = { artist: 'Dua Lipa', durationMs: 203_000 };
    expect(
      validateDownloadHit(
        'Levitating',
        request.artist,
        'Levitating (Remix)',
        request.artist,
        request.durationMs,
        request.durationMs
      )
    ).toBe(false);
    expect(
      validateDownloadHit(
        'Levitating (Remix)',
        request.artist,
        'Levitating (Remix)',
        request.artist,
        request.durationMs,
        request.durationMs
      )
    ).toBe(true);
    // The inverse: asking for the remix must not save the plain studio file.
    expect(
      validateDownloadHit(
        'Levitating (Remix)',
        request.artist,
        'Levitating',
        request.artist,
        request.durationMs,
        request.durationMs
      )
    ).toBe(false);
  });
});

describe('findAudiusSource', () => {
  const audiusTrack = (overrides: Partial<CanonicalTrack> = {}): CanonicalTrack => ({
    id: 'audius:123',
    title: 'Track',
    artists: [{ id: 'a', name: 'Artist', providerIds: {}, genres: [] }],
    durationMs: 200_000,
    providerIds: { audius: '123', audiusPublicId: 'internal-abc' },
    explicit: false,
    ...overrides,
  });

  it('builds the stream URL for a known Audius track', async () => {
    const source = await findAudiusSource(audiusTrack());
    expect(source?.provider).toBe('audius');
    expect(source?.url).toContain('/tracks/internal-abc/stream');
    expect(source?.expectedDurationMs).toBe(200_000);
  });

  it('returns null without an Audius id or when the track is not streamable', async () => {
    expect(await findAudiusSource(audiusTrack({ providerIds: {} }))).toBeNull();
    expect(
      await findAudiusSource(audiusTrack({ providerMetadata: { audiusStreamable: false } }))
    ).toBeNull();
  });
});
