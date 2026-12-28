import { beforeEach, describe, expect, it, vi } from 'vitest';
import { artistHubService, resetArtistHubState } from './artistHubService';
import { audius } from '../providers/audius';
import { deezer } from '../providers/deezer';
import { itunes } from '../providers/itunes';
import { musicBrainz } from '../providers/musicbrainz';
import { lastFm } from '../providers/lastfm';
import { useLibraryStore } from '../library/libraryStore';
import type { CanonicalAlbum, CanonicalArtist, CanonicalTrack } from '@sinc/shared';

const deezerArtist: CanonicalArtist = {
  id: 'deezer:27',
  name: 'Daft Punk',
  artworkUrl: 'https://e-cdns-images.dzcdn.net/images/artist/27/500x500.jpg',
  providerIds: { deezer: '27' },
  genres: ['Electronic', 'Dance'],
};

const albums: CanonicalAlbum[] = [
  {
    id: 'deezer:101',
    title: 'Discovery',
    artist: deezerArtist,
    trackCount: 14,
    providerIds: { deezer: '101' },
    type: 'album',
    releaseDate: '2001-03-12',
  },
  {
    id: 'deezer:102',
    title: 'One More Time',
    artist: deezerArtist,
    trackCount: 3,
    providerIds: { deezer: '102' },
    type: 'single',
    releaseDate: '2000-11-13',
  },
];

const tracks: CanonicalTrack[] = [
  {
    id: 'deezer:1001',
    title: 'Harder, Better, Faster, Stronger',
    artists: [deezerArtist],
    durationMs: 224000,
    providerIds: { deezer: '1001' },
    explicit: false,
  },
];

function mockDeezerDetail(artistId = '27') {
  return vi.spyOn(deezer, 'lookupArtistDetailed').mockResolvedValue({
    artist: { ...deezerArtist, id: `deezer:${artistId}`, providerIds: { deezer: artistId } },
    fans: 4_500_000,
    link: `https://www.deezer.com/artist/${artistId}`,
    topTracks: tracks,
    discography: {
      albums: [albums[0]!],
      singles: [albums[1]!],
      eps: [],
      compilations: [],
    },
    relatedArtists: [
      { id: 'deezer:88', name: 'Justice', providerIds: { deezer: '88' }, genres: ['Electronic'] },
    ],
    playlists: [
      {
        id: 'deezer:999',
        name: '100% Daft Punk',
        owner: { id: 'deezer:1', name: 'Deezer' },
        isCollaborative: false,
        trackCount: 50,
        providerIds: { deezer: '999' },
        createdAt: '',
        updatedAt: '',
      },
    ],
  });
}

function mockSupportingProviders() {
  vi.spyOn(musicBrainz, 'searchArtist').mockResolvedValue([
    {
      id: '056e4f3e-d505-4dad-8ec1-d04f521cbb56',
      name: 'Daft Punk',
      country: 'FR',
      genres: ['electronic', 'french house'],
      externalLinks: {
        spotify: 'https://open.spotify.com/artist/4tZwfgrHOc3mvqYxwDoOD1',
        musicbrainz: 'https://musicbrainz.org/artist/056e4f3e-d505-4dad-8ec1-d04f521cbb56',
      },
    },
  ]);
  vi.spyOn(musicBrainz, 'lookupArtist').mockResolvedValue({
    id: '056e4f3e-d505-4dad-8ec1-d04f521cbb56',
    name: 'Daft Punk',
    country: 'FR',
    lifeSpan: { begin: '1993', end: '2021', ended: true },
    genres: ['electronic', 'french house'],
    externalLinks: {
      spotify: 'https://open.spotify.com/artist/4tZwfgrHOc3mvqYxwDoOD1',
      deezer: 'https://www.deezer.com/artist/27',
      musicbrainz: 'https://musicbrainz.org/artist/056e4f3e-d505-4dad-8ec1-d04f521cbb56',
    },
  });
  vi.spyOn(lastFm, 'getArtistInfo').mockResolvedValue({
    name: 'Daft Punk',
    listeners: 4_200_000,
    playCount: 210_000_000,
    bioSummary: 'Daft Punk were a French electronic music duo formed in 1993 in Paris.',
    tags: ['electronic', 'dance'],
    similarArtists: ['Justice', 'Kavinsky'],
  });
  vi.spyOn(audius, 'searchArtistProfiles').mockResolvedValue([
    {
      artist: {
        id: 'audius:1',
        name: 'Daft Punk',
        providerIds: { audius: '1' },
        genres: [],
      },
      followers: 120_000,
      trackCount: 42,
      verified: false,
    },
  ]);
}

describe('artistHubService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetArtistHubState();
  });

  it('aggregates multi-provider metadata into a comprehensive ArtistDetail profile', async () => {
    mockDeezerDetail();
    mockSupportingProviders();

    const detail = await artistHubService.getArtistDetail('deezer:27', 'Daft Punk', {
      forceRefresh: true,
    });

    expect(detail.artist.name).toBe('Daft Punk');
    expect(detail.artist.providerIds['deezer']).toBe('27');
    expect(detail.artist.providerIds['musicbrainz']).toBe('056e4f3e-d505-4dad-8ec1-d04f521cbb56');
    expect(detail.artist.providerIds['audius']).toBe('1');

    // Verified Spotify link from MusicBrainz
    expect(detail.externalLinks.spotify).toBe(
      'https://open.spotify.com/artist/4tZwfgrHOc3mvqYxwDoOD1'
    );
    expect(detail.externalLinks.deezer).toBe('https://www.deezer.com/artist/27');

    // Legacy statistics stay for old consumers...
    expect(detail.statistics.deezerFans).toBe(4_500_000);
    expect(detail.statistics.lastFmListeners).toBe(4_200_000);
    expect(detail.statistics.audiusFollowers).toBe(120_000);
    expect(detail.statistics.sourceProviders).toContain('Deezer');
    expect(detail.statistics.sourceProviders).toContain('MusicBrainz');
    expect(detail.statistics.sourceProviders).toContain('Audius');
    expect(detail.statistics.sourceProviders).toContain('Last.fm');

    // ...and normalized metrics keep their provider.
    const metrics = detail.statistics.metrics;
    expect(metrics).toContainEqual(
      expect.objectContaining({ type: 'fans', value: 4_500_000, source: 'deezer' })
    );
    expect(metrics).toContainEqual(
      expect.objectContaining({ type: 'followers', value: 120_000, source: 'audius' })
    );
    expect(metrics).toContainEqual(
      expect.objectContaining({ type: 'total_listeners', value: 4_200_000, source: 'lastfm' })
    );
    // No provider metric is ever relabeled as monthly listeners.
    expect(metrics.some((metric) => metric.type === 'monthly_listeners')).toBe(false);

    // Discography categorized
    expect(detail.discography.albums).toHaveLength(1);
    expect(detail.discography.albums[0]?.title).toBe('Discovery');
    expect(detail.discography.singles).toHaveLength(1);

    // Similar artists and playlists. Last.fm's Kavinsky is new; Justice is
    // returned by both Deezer and Last.fm and must appear only once.
    expect(detail.relatedArtists).toHaveLength(2);
    expect(detail.relatedArtists.map((artist) => artist.name)).toEqual(
      expect.arrayContaining(['Justice', 'Kavinsky'])
    );
    expect(detail.relatedArtists.filter((artist) => artist.name === 'Justice')).toHaveLength(1);
    expect(detail.playlists.some((p) => p.name === '100% Daft Punk')).toBe(true);
  });

  it('associates local library playlists containing the artist', async () => {
    const artistName = 'Radiohead';
    useLibraryStore.setState({
      playlists: [
        {
          id: 'local_pl_1',
          name: 'My 90s Alternative',
          description: 'Best of 90s',
          coverArtworkUrl: undefined,
          tracks: [
            {
              id: 'itunes:9001',
              title: 'Karma Police',
              artists: [{ id: 'itunes:1', name: 'Radiohead', providerIds: {}, genres: [] }],
              durationMs: 260000,
              providerIds: {},
              explicit: false,
            },
          ],
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    });

    vi.spyOn(itunes, 'lookupArtist').mockResolvedValue(null);
    vi.spyOn(deezer, 'searchArtists').mockResolvedValue([]);
    vi.spyOn(musicBrainz, 'searchArtist').mockResolvedValue([]);
    vi.spyOn(lastFm, 'getArtistInfo').mockResolvedValue(null);
    vi.spyOn(audius, 'searchArtistProfiles').mockResolvedValue([]);

    const detail = await artistHubService.getArtistDetail('itunes:1', artistName, {
      forceRefresh: true,
    });

    expect(detail.playlists.some((p) => p.name === 'My 90s Alternative')).toBe(true);
    expect(detail.statistics.metrics).toEqual([]);
  });

  it('isolates provider failures and keeps the metrics that did resolve', async () => {
    mockDeezerDetail('500');
    vi.spyOn(musicBrainz, 'searchArtist').mockRejectedValue(new Error('musicbrainz down'));
    vi.spyOn(lastFm, 'getArtistInfo').mockRejectedValue(new Error('lastfm down'));
    vi.spyOn(audius, 'searchArtistProfiles').mockRejectedValue(new Error('audius down'));

    const detail = await artistHubService.getArtistDetail('deezer:500', 'Daft Punk', {
      forceRefresh: true,
    });

    expect(detail.artist.name).toBe('Daft Punk');
    expect(detail.statistics.metrics).toEqual([
      expect.objectContaining({ type: 'fans', value: 4_500_000, source: 'deezer' }),
    ]);
    expect(detail.statistics.lastFmListeners).toBeUndefined();
    expect(detail.statistics.audiusFollowers).toBeUndefined();
  });

  it('serves the cached profile on the next call without re-fetching', async () => {
    const lookup = mockDeezerDetail('600');
    mockSupportingProviders();

    const first = await artistHubService.getArtistDetail('deezer:600', 'Daft Punk');
    const second = await artistHubService.getArtistDetail('deezer:600', 'Daft Punk');

    expect(second).toBe(first);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('hands out the catalog page while the slow sources are still at it', async () => {
    mockDeezerDetail('650');
    mockSupportingProviders();
    let answer: (found: []) => void = () => undefined;
    vi.spyOn(musicBrainz, 'searchArtist').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );

    const first = vi.fn();
    const whole = artistHubService.getArtistDetail('deezer:650', 'Daft Punk', { onEarly: first });
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    expect(first.mock.calls[0][0].topTracks).toHaveLength(1);
    expect(first.mock.calls[0][0].statistics.sourceProviders).toEqual(['Deezer']);

    // Somebody who joins later gets it at once.
    const late = vi.fn();
    const same = artistHubService.getArtistDetail('deezer:650', 'Daft Punk', { onEarly: late });
    expect(late).toHaveBeenCalledTimes(1);

    answer([]);
    expect((await whole).statistics.sourceProviders).toContain('Last.fm');
    expect(await same).toBe(await whole);
  });

  it('keeps the saved page when nothing answers', async () => {
    mockDeezerDetail('660');
    mockSupportingProviders();
    const saved = await artistHubService.getArtistDetail('deezer:660', 'Daft Punk');

    vi.spyOn(deezer, 'lookupArtistDetailed').mockResolvedValue(null);
    vi.spyOn(musicBrainz, 'searchArtist').mockRejectedValue(new Error('offline'));
    vi.spyOn(lastFm, 'getArtistInfo').mockRejectedValue(new Error('offline'));
    vi.spyOn(audius, 'searchArtistProfiles').mockRejectedValue(new Error('offline'));
    await expect(
      artistHubService.getArtistDetail('deezer:660', 'Daft Punk', { forceRefresh: true })
    ).rejects.toThrow('Check your connection');
    expect(artistHubService.peekArtistDetail('deezer:660')).toBe(saved);
  });

  it('deduplicates concurrent requests for the same artist', async () => {
    const lookup = mockDeezerDetail('700');
    mockSupportingProviders();

    const [a, b] = await Promise.all([
      artistHubService.getArtistDetail('deezer:700', 'Daft Punk'),
      artistHubService.getArtistDetail('deezer:700', 'Daft Punk'),
    ]);

    expect(a).toBe(b);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('cancels only the caller, not the shared aggregation', async () => {
    mockDeezerDetail('800');
    mockSupportingProviders();

    const controller = new AbortController();
    controller.abort();
    await expect(
      artistHubService.getArtistDetail('deezer:800', 'Daft Punk', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });

    // The shared request still completes and lands in the cache.
    const detail = await artistHubService.getArtistDetail('deezer:800', 'Daft Punk');
    expect(detail.artist.name).toBe('Daft Punk');
  });
});
