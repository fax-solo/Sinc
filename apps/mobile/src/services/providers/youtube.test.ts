import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Http from './http';

const { fetchJsonMock } = vi.hoisted(() => ({ fetchJsonMock: vi.fn() }));

vi.mock('./http', async (importOriginal) => {
  const actual = await importOriginal<typeof Http>();
  return { ...actual, providerFetchJson: fetchJsonMock };
});

import { youtube } from './youtube';
import { config } from '../../app/config';
import { storage } from '../../utils/storage';
import { clearAllProviderCaches } from './cache';
import { resetAllRateLimiters } from './rateLimit';

const mutableConfig = config as { youtubeApiKey: string };

const videoPayload = {
  items: [
    {
      id: { videoId: 'vid-1' },
      snippet: {
        title: 'Blinding Lights (Official Video)',
        channelId: 'chan-1',
        channelTitle: 'The Weeknd',
        publishedAt: '2020-01-01T00:00:00Z',
        thumbnails: { medium: { url: 'https://cdn/thumb.jpg' } },
      },
    },
    { id: {}, snippet: { title: 'No video id' } },
  ],
};

describe('youtube adapter', () => {
  beforeEach(() => {
    fetchJsonMock.mockReset();
    mutableConfig.youtubeApiKey = '';
    storage.clear();
    clearAllProviderCaches();
    resetAllRateLimiters();
  });

  it('is disabled without an API key and reports AUTH_REQUIRED instead of empty results', async () => {
    expect(youtube.isConfigured()).toBe(false);
    await expect(youtube.searchVideos('blinding lights')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'auth_required',
    });
    expect(fetchJsonMock).not.toHaveBeenCalled();
  });

  it('maps results to CanonicalVideo without touching audio tracks', async () => {
    mutableConfig.youtubeApiKey = 'test-key';
    fetchJsonMock.mockResolvedValue(videoPayload);

    const videos = await youtube.searchVideos('blinding lights', 5);

    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({
      id: 'youtube:vid-1',
      provider: 'youtube',
      videoId: 'vid-1',
      channelId: 'chan-1',
      channelTitle: 'The Weeknd',
      thumbnailUrl: 'https://cdn/thumb.jpg',
    });
    expect(String(fetchJsonMock.mock.calls[0]?.[0])).toContain('type=video');
  });

  it('caches repeated video searches', async () => {
    mutableConfig.youtubeApiKey = 'test-key';
    fetchJsonMock.mockResolvedValue(videoPayload);
    await youtube.searchVideos('blinding lights');
    await youtube.searchVideos('blinding lights');
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });

  it('enforces the local daily quota guard', async () => {
    mutableConfig.youtubeApiKey = 'test-key';
    const day = new Date().toISOString().slice(0, 10);
    storage.setString('sinc.youtubeQuota', JSON.stringify({ day, count: 90 }));

    await expect(youtube.searchVideos('blinding lights')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'rate_limited',
    });
    expect(fetchJsonMock).not.toHaveBeenCalled();
  });
});
