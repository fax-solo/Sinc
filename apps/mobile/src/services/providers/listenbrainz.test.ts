import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Http from './http';

const { fetchJsonMock } = vi.hoisted(() => ({ fetchJsonMock: vi.fn() }));

vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof Http>();
  return { ...actual, providerFetchJson: fetchJsonMock };
});

import { coverArtUrl, listenBrainz, resetListenBrainzState } from './listenbrainz';
import { clearAllProviderCaches } from './cache';
import { resetAllRateLimiters } from './rateLimit';

const rows = [
  {
    recording_mbid: 'rec-low',
    recording_name: 'Low',
    artist_credit_name: 'A',
    score: 10,
    caa_release_mbid: 'rel-low',
  },
  {
    recording_mbid: 'rec-high',
    recording_name: 'High',
    artist_credit_name: 'B',
    release_name: 'Album',
    release_mbid: 'rel-high',
    caa_release_mbid: 'rel-high',
    score: 99,
  },
  { recording_name: 'Missing MBID', score: 50 },
];

describe('listenbrainz adapter', () => {
  beforeEach(() => {
    fetchJsonMock.mockReset();
    clearAllProviderCaches();
    resetListenBrainzState();
    resetAllRateLimiters();
  });

  it('normalizes, sorts and limits similar recordings by score', async () => {
    fetchJsonMock.mockResolvedValue(rows);

    const results = await listenBrainz.getSimilarRecordings('rec-seed', 1);

    expect(results).toHaveLength(1);
    expect(results[0]?.recordingMbid).toBe('rec-high');
    expect(results[0]?.artistName).toBe('B');
    expect(results[0]?.coverArtReleaseMbid).toBe('rel-high');
  });

  it('never sends an Authorization header or user token', async () => {
    fetchJsonMock.mockResolvedValue([]);
    await listenBrainz.getSimilarRecordings('rec-seed');

    const [url, init] = fetchJsonMock.mock.calls[0] ?? [];
    expect(String(url)).toContain('labs.api.listenbrainz.org/similar-recordings/json');
    expect(String(url)).toContain('recording_mbids=rec-seed');
    const headers = (init as { headers?: Record<string, string> }).headers ?? {};
    expect(headers.Authorization).toBeUndefined();
    expect(headers['User-Agent']).toContain('Sinc');
  });

  it('caches repeated requests', async () => {
    fetchJsonMock.mockResolvedValue(rows);
    await listenBrainz.getSimilarRecordings('rec-seed', 5);
    await listenBrainz.getSimilarRecordings('rec-seed', 5);
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });

  it('rejects an unexpected payload instead of returning empty results', async () => {
    fetchJsonMock.mockResolvedValue({ not: 'an array' });
    await expect(listenBrainz.getSimilarRecordings('rec-seed')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'invalid_response',
    });
  });

  it('builds a Cover Art Archive thumbnail only when the release is known', () => {
    expect(
      coverArtUrl({
        recordingMbid: 'r',
        recordingName: 'n',
        artistName: 'a',
        coverArtReleaseMbid: 'release-1',
        score: 1,
      })
    ).toBe('https://coverartarchive.org/release/release-1/front-250');
    expect(
      coverArtUrl({
        recordingMbid: 'r',
        recordingName: 'n',
        artistName: 'a',
        score: 1,
      })
    ).toBeUndefined();
  });
});
