/**
 * Optional YouTube Data API video search.
 *
 * Disabled unless `config.youtubeApiKey` is configured. Results are
 * `CanonicalVideo` entities and are never merged into audio tracks.
 *
 * Quota: Google grants 100 `search.list` calls per day by default (verified
 * December 2026). Sinc caches each query for 24 hours and keeps a local daily
 * guard so a user cannot unknowingly burn the whole quota.
 */
import type { CanonicalVideo } from '@sinc/shared';
import { config } from '../../app/config';
import { storage } from '../../utils/storage';
import { getProviderCache, setProviderCache, PROVIDER_CACHE_TTL_MS } from './cache';
import { ProviderError, providerFetchJson } from './http';
import { createRateLimiter } from './rateLimit';

const BASE_URL = 'https://www.googleapis.com/youtube/v3';
const QUOTA_STORAGE_KEY = 'sinc.youtubeQuota';
const LOCAL_DAILY_LIMIT = 90;

const limiter = createRateLimiter({ minIntervalMs: 1000 });

interface QuotaState {
  day: string;
  count: number;
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function readQuota(): QuotaState {
  const raw = storage.getString(QUOTA_STORAGE_KEY);
  if (!raw) return { day: todayKey(), count: 0 };
  try {
    const parsed = JSON.parse(raw) as QuotaState;
    if (parsed.day !== todayKey()) return { day: todayKey(), count: 0 };
    return { day: parsed.day, count: typeof parsed.count === 'number' ? parsed.count : 0 };
  } catch {
    return { day: todayKey(), count: 0 };
  }
}

function consumeQuota(): void {
  const state = readQuota();
  if (state.count >= LOCAL_DAILY_LIMIT) {
    throw new ProviderError('YouTube daily search quota is exhausted', 429, 'rate_limited');
  }
  storage.setString(
    QUOTA_STORAGE_KEY,
    JSON.stringify({ day: state.day, count: state.count + 1 } satisfies QuotaState)
  );
}

interface YouTubeSearchItem {
  id?: { videoId?: string };
  snippet?: {
    title?: string;
    channelId?: string;
    channelTitle?: string;
    publishedAt?: string;
    thumbnails?: { medium?: { url?: string }; default?: { url?: string } };
  };
}

export const youtube = {
  isConfigured(): boolean {
    return Boolean(config.youtubeApiKey);
  },

  async searchVideos(query: string, limit = 10): Promise<CanonicalVideo[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    if (!config.youtubeApiKey) {
      throw new ProviderError('YouTube API key is not configured', 401, 'auth_required');
    }

    const key = `videos:${trimmed}:${limit}`;
    const cached = getProviderCache<CanonicalVideo[]>('youtube', key);
    if (cached) return cached.data;

    consumeQuota();
    const url =
      `${BASE_URL}/search?part=snippet&type=video` +
      `&maxResults=${Math.max(1, Math.min(limit, 25))}` +
      `&q=${encodeURIComponent(trimmed)}` +
      `&key=${encodeURIComponent(config.youtubeApiKey)}`;
    const data = await limiter.schedule(() =>
      providerFetchJson<{ items?: YouTubeSearchItem[] }>(
        url,
        { headers: { Accept: 'application/json' } },
        8000
      )
    );

    const videos = (data.items ?? [])
      .map<CanonicalVideo | null>((item) => {
        const videoId = item.id?.videoId;
        if (!videoId) return null;
        return {
          id: `youtube:${videoId}`,
          provider: 'youtube',
          videoId,
          title: item.snippet?.title ?? 'Unknown Video',
          channelId: item.snippet?.channelId ?? '',
          channelTitle: item.snippet?.channelTitle ?? 'Unknown Channel',
          thumbnailUrl:
            item.snippet?.thumbnails?.medium?.url ?? item.snippet?.thumbnails?.default?.url,
          publishedAt: item.snippet?.publishedAt,
        };
      })
      .filter((video): video is CanonicalVideo => video !== null);

    setProviderCache('youtube', key, videos, PROVIDER_CACHE_TTL_MS.youtube, 40);
    return videos;
  },
};
