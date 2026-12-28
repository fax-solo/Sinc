import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtistDetail } from '@sinc/shared';

const { spotify, facts, search, lookup, songPlays } = vi.hoisted(() => ({
  spotify: vi.fn(),
  facts: vi.fn(),
  search: vi.fn(),
  lookup: vi.fn(),
  songPlays: vi.fn(),
}));
vi.mock('../providers/spotifyArtist', () => ({ lookupSpotifyArtist: spotify }));
vi.mock('../providers/wikidata', () => ({ lookupArtistFacts: facts }));
vi.mock('../providers/ytmusicArtist', () => ({ youtubeArtists: { search, lookup, songPlays } }));

import { artistInsights, isSamePerson, playsBySong } from './artistInsights';

const RIGHT = 'a'.repeat(22);
const WRONG = 'b'.repeat(22);
let next = 0;

function detail(name = 'Elissa', titles = ['Ayshalak'], spotifyLink?: string): ArtistDetail {
  next += 1;
  return {
    artist: { id: `deezer:${next}`, name, providerIds: { deezer: String(next) }, genres: [] },
    topTracks: titles.map((title, index) => ({ id: `t${index}`, title })),
    discography: { albums: [], singles: [], eps: [], compilations: [] },
    externalLinks: spotifyLink ? { spotify: `https://open.spotify.com/artist/${spotifyLink}` } : {},
  } as unknown as ArtistDetail;
}

const page = (id: string, titles: string[], name = 'Elissa') => ({ id, name, titles });

describe('artistInsights', () => {
  beforeEach(() => {
    vi.useRealTimers();
    for (const mock of [spotify, facts, search, lookup, songPlays]) mock.mockReset();
    facts.mockResolvedValue([]);
  });

  it('trusts the page that is filed under the Deezer id', async () => {
    const person = { certain: true, spotifyId: RIGHT, genres: [] };
    facts.mockResolvedValue([person]);
    spotify.mockResolvedValue(page(RIGHT, []));
    expect(await artistInsights.profile(detail())).toEqual({
      facts: person,
      spotify: page(RIGHT, []),
    });
  });

  it('passes over somebody else with the same name, facts included', async () => {
    facts.mockResolvedValue([
      { certain: false, spotifyId: WRONG, genres: [], hometown: 'Elsewhere' },
      { certain: false, spotifyId: RIGHT, genres: [], hometown: 'Beirut' },
    ]);
    spotify.mockImplementation(async (id: string) =>
      page(id, id === RIGHT ? ['Ayshalak'] : ['Another Song'])
    );
    const found = await artistInsights.profile(detail());
    expect(found.spotify?.id).toBe(RIGHT);
    expect(found.facts?.hometown).toBe('Beirut');

    spotify.mockResolvedValue(page(WRONG, ['Another Song']));
    expect(await artistInsights.profile(detail())).toEqual({});
  });

  it('uses the link of MusicBrainz even while Wikidata is down', async () => {
    facts.mockRejectedValue(new Error('down'));
    spotify.mockResolvedValue(page(RIGHT, ['Ayshalak']));
    expect((await artistInsights.profile(detail('Elissa', ['Ayshalak'], RIGHT))).spotify?.id).toBe(
      RIGHT
    );
    await expect(artistInsights.profile(detail())).rejects.toThrow('down');
  });

  it('remembers the answer, and keeps it when a refresh fails', async () => {
    const artist = detail();
    facts.mockResolvedValue([{ certain: true, spotifyId: RIGHT, genres: [] }]);
    spotify.mockResolvedValue(page(RIGHT, []));
    await artistInsights.profile(artist);
    await artistInsights.profile(artist);
    expect(facts).toHaveBeenCalledTimes(1);

    spotify.mockRejectedValue(new Error('down'));
    const refreshed = await artistInsights.profile(artist, { forceRefresh: true });
    expect(refreshed.spotify?.id).toBe(RIGHT);
    facts.mockRejectedValue(new Error('offline'));
    expect((await artistInsights.profile(artist, { forceRefresh: true })).spotify?.id).toBe(RIGHT);
  });

  it('finds the channel by name and by its songs', async () => {
    search.mockResolvedValue([
      { channelId: 'UCother', name: 'Elissa' },
      { channelId: 'UCright', name: 'ELISSA' },
      { channelId: 'UCthird', name: 'Elissa Band' },
    ]);
    lookup.mockImplementation(async (channelId: string) => ({
      channelId,
      ...page('', channelId === 'UCright' ? ['Ayshalak (Live)'] : ['Unrelated']),
    }));
    expect(await artistInsights.youtube(detail())).toMatchObject({ channelId: 'UCright' });

    lookup.mockResolvedValue({ channelId: 'UCother', ...page('', ['Unrelated']) });
    expect(await artistInsights.youtube(detail())).toBeNull();
  });

  it('asks once for the long list of plays, and not without one', async () => {
    songPlays.mockResolvedValue([{ title: 'A', playCount: 5 }]);
    const channel = { channelId: 'UCplays', topSongs: [], allSongs: { browseId: 'VL1' } };
    await artistInsights.songPlays(channel as never);
    expect(await artistInsights.songPlays(channel as never)).toEqual([
      { title: 'A', playCount: 5 },
    ]);
    expect(songPlays).toHaveBeenCalledTimes(1);
    expect(
      await artistInsights.songPlays({ ...channel, channelId: 'UCx', allSongs: undefined } as never)
    ).toEqual([]);
  });
});

describe('isSamePerson', () => {
  it('needs a shared song for the same name', () => {
    expect(isSamePerson('Elissa', ['Ayshalak'], page('', ['Ayshalak (feat. X)']))).toBe(true);
    expect(isSamePerson('Elissa', ['Ayshalak'], page('', []))).toBe(false);
  });

  it('needs two for a name in another script, and never accepts another name', () => {
    const arabic = page('', ['Tamally Maak', 'Nour El Ein'], 'عمرو دياب');
    expect(isSamePerson('Amr Diab', ['Tamally Maak', 'Nour El Ein'], arabic)).toBe(true);
    expect(isSamePerson('Amr Diab', ['Tamally Maak'], arabic)).toBe(false);
    const partner = page('', ['One', 'Two'], '21 Savage');
    expect(isSamePerson('Drake', ['One', 'Two'], partner)).toBe(false);
  });
});

describe('playsBySong', () => {
  const tracks = detail('The Weeknd', [
    'Starboy',
    'Save Your Tears',
    'Save Your Tears (Remix)',
    'Unknown',
  ]).topTracks;

  it('names the source and never gives a remix the plays of the original', () => {
    const plays = playsBySong(
      tracks,
      [{ title: 'Starboy', playCount: 49 }],
      [
        { title: 'Starboy (feat. Daft Punk)', playCount: 42 },
        { title: 'Save Your Tears', playCount: 35 },
      ]
    );
    expect(plays.get('t0')).toEqual({ count: 49, source: 'Spotify' });
    expect(plays.get('t1')).toEqual({ count: 35, source: 'YouTube Music' });
    expect(plays.has('t2')).toBe(false);
    expect(plays.has('t3')).toBe(false);
  });
});
