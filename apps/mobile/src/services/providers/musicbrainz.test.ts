import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Http from './http';
import type { CanonicalTrack } from '@sinc/shared';

const { fetchJsonMock } = vi.hoisted(() => ({ fetchJsonMock: vi.fn() }));

vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof Http>();
  return { ...actual, providerFetchJson: fetchJsonMock };
});

import {
  applyMusicBrainzRecording,
  musicBrainz,
  resetMusicBrainzState,
  type MusicBrainzRecording,
} from './musicbrainz';
import { ProviderError } from './http';
import { clearAllProviderCaches } from './cache';
import { resetAllRateLimiters } from './rateLimit';

function recordingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    title: 'Blinding Lights',
    length: 200_000,
    video: false,
    isrcs: ['USUM71924612'],
    'artist-credit': [{ name: 'The Weeknd', artist: { id: 'artist-1', name: 'The Weeknd' } }],
    releases: [
      {
        id: 'rel-1',
        title: 'After Hours',
        status: 'Official',
        date: '2020-03-20',
        'track-count': 14,
        'release-group': { id: 'rg-1', title: 'After Hours', 'primary-type': 'Album' },
      },
    ],
    ...overrides,
  };
}

describe('musicbrainz adapter', () => {
  beforeEach(() => {
    fetchJsonMock.mockReset();
    clearAllProviderCaches();
    resetMusicBrainzState();
    resetAllRateLimiters();
  });

  it('normalizes recording search results and preserves MBIDs/ISRCs', async () => {
    fetchJsonMock.mockResolvedValue({ recordings: [recordingRow()] });

    const [recording] = await musicBrainz.searchRecordings('recording:"Blinding Lights"', 5);

    expect(recording?.id).toBe('rec-1');
    expect(recording?.title).toBe('Blinding Lights');
    expect(recording?.lengthMs).toBe(200_000);
    expect(recording?.isrcs).toEqual(['USUM71924612']);
    expect(recording?.artistName).toBe('The Weeknd');
    expect(recording?.releases[0]?.releaseGroupId).toBe('rg-1');
  });

  it('sends the required User-Agent and uses fmt=json', async () => {
    fetchJsonMock.mockResolvedValue({ artists: [] });
    await musicBrainz.searchArtists('Nova');

    const [url, init] = fetchJsonMock.mock.calls[0] ?? [];
    expect(String(url)).toContain('fmt=json');
    expect(init).toMatchObject({
      headers: expect.objectContaining({ 'User-Agent': expect.stringContaining('Sinc') }),
    });
  });

  it('normalizes artist search results', async () => {
    fetchJsonMock.mockResolvedValue({
      artists: [
        {
          id: 'artist-1',
          name: 'The Weeknd',
          'sort-name': 'Weeknd, The',
          country: 'CA',
          aliases: [{ name: 'The Weekend' }],
          tags: [{ name: 'rnb' }],
        },
      ],
    });

    const [artist] = await musicBrainz.searchArtists('weeknd');
    expect(artist?.id).toBe('artist-1');
    expect(artist?.country).toBe('CA');
    expect(artist?.aliases).toContain('The Weekend');
    expect(artist?.genres).toContain('rnb');
    expect(artist?.externalLinks.musicbrainz).toContain('artist-1');
  });

  it('normalizes release search results', async () => {
    fetchJsonMock.mockResolvedValue({
      releases: [
        {
          id: 'rel-1',
          title: 'After Hours',
          status: 'Official',
          date: '2020-03-20',
          country: 'US',
          'track-count': 14,
          'artist-credit': [{ name: 'The Weeknd' }],
          'release-group': { id: 'rg-1', title: 'After Hours' },
        },
      ],
    });

    const [release] = await musicBrainz.searchReleases('After Hours');
    expect(release?.id).toBe('rel-1');
    expect(release?.artistName).toBe('The Weeknd');
    expect(release?.releaseGroupId).toBe('rg-1');
  });

  it('looks recordings up by ISRC', async () => {
    fetchJsonMock.mockResolvedValue({ recordings: [recordingRow()] });
    const recordings = await musicBrainz.lookupByIsrc('usum71924612');
    expect(recordings).toHaveLength(1);
    expect(String(fetchJsonMock.mock.calls[0]?.[0])).toContain('/isrc/USUM71924612');
  });

  it('caches repeated requests', async () => {
    fetchJsonMock.mockResolvedValue({ artists: [] });
    await musicBrainz.searchArtists('Nova');
    await musicBrainz.searchArtists('Nova');
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent identical requests', async () => {
    let resolveFetch: ((value: unknown) => void) | undefined;
    fetchJsonMock.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    );

    const first = musicBrainz.searchArtists('Nova');
    const second = musicBrainz.searchArtists('Nova');
    resolveFetch?.({ artists: [] });

    await expect(first).resolves.toEqual([]);
    await expect(second).resolves.toEqual([]);
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });

  it('retries HTTP 503 with backoff', async () => {
    fetchJsonMock
      .mockRejectedValueOnce(new ProviderError('busy', 503, 'unavailable'))
      .mockResolvedValueOnce({ artists: [] });

    await expect(musicBrainz.searchArtists('Nova')).resolves.toEqual([]);
    expect(fetchJsonMock).toHaveBeenCalledTimes(2);
  }, 10_000);

  it('prefers an ISRC match with the same title and artist when resolving a track', async () => {
    fetchJsonMock.mockResolvedValue({
      recordings: [
        recordingRow({ id: 'other', title: 'Different Song' }),
        recordingRow({ id: 'match' }),
      ],
    });

    const track: CanonicalTrack = {
      id: 'deezer:1',
      title: 'Blinding Lights',
      artists: [{ id: 'a', name: 'The Weeknd', providerIds: {}, genres: [] }],
      durationMs: 200_000,
      providerIds: { deezer: '1' },
      isrc: 'USUM71924612',
      explicit: false,
    };

    const resolved = await musicBrainz.resolveRecording(track);
    expect(resolved?.id).toBe('match');
  });

  it('merges MB identity onto an existing track without creating playback', () => {
    const track: CanonicalTrack = {
      id: 'itunes:1',
      title: 'Blinding Lights',
      artists: [{ id: 'a', name: 'The Weeknd', providerIds: {}, genres: [] }],
      durationMs: 200_000,
      providerIds: { itunes: '1' },
      explicit: false,
    };
    const recording: MusicBrainzRecording = {
      id: 'rec-1',
      title: 'Blinding Lights',
      video: false,
      isrcs: ['USUM71924612'],
      artistName: 'The Weeknd',
      artists: [{ name: 'The Weeknd' }],
      releases: [
        { id: 'rel-1', title: 'After Hours', artistName: 'The Weeknd', releaseGroupId: 'rg-1' },
      ],
    };

    const enriched = applyMusicBrainzRecording(track, recording);
    expect(enriched.providerIds.musicbrainz).toBe('rec-1');
    expect(enriched.providerIds.musicbrainzReleaseGroup).toBe('rg-1');
    expect(enriched.isrc).toBe('USUM71924612');
    expect(enriched.providerIds.itunes).toBe('1');
    expect(enriched.previewUrl).toBeUndefined();
  });
});
