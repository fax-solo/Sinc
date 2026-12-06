import { describe, expect, it } from 'vitest';
import {
  buildArtistMetrics,
  formatCompactNumber,
  isValidMetricValue,
  mergeArtistMetrics,
  metricKey,
} from './metrics.js';
import {
  ArtistMetricSchema,
  ArtistStatisticsResponseSchema,
  ArtistStatisticsSchema,
} from '../schemas/index.js';

const FETCHED_AT = '2026-12-06T00:00:00.000Z';

describe('buildArtistMetrics', () => {
  it('maps each provider to its own source and type', () => {
    const metrics = buildArtistMetrics({
      deezerFans: 4_500_000,
      deezerArtistId: '27',
      lastFmListeners: 4_200_000,
      lastFmPlayCount: 210_000_000,
      audiusFollowers: 12_500,
      audiusArtistId: 'audius-1',
      fetchedAt: FETCHED_AT,
    });

    expect(metrics).toEqual([
      {
        type: 'fans',
        value: 4_500_000,
        source: 'deezer',
        providerArtistId: '27',
        fetchedAt: FETCHED_AT,
        confidence: 'provider_reported',
      },
      {
        type: 'total_listeners',
        value: 4_200_000,
        source: 'lastfm',
        fetchedAt: FETCHED_AT,
        period: 'all_time',
        confidence: 'provider_reported',
      },
      {
        type: 'play_count',
        value: 210_000_000,
        source: 'lastfm',
        fetchedAt: FETCHED_AT,
        period: 'all_time',
        confidence: 'provider_reported',
      },
      {
        type: 'followers',
        value: 12_500,
        source: 'audius',
        providerArtistId: 'audius-1',
        fetchedAt: FETCHED_AT,
        confidence: 'provider_reported',
      },
    ]);
  });

  it('never invents a monthly listener metric from provider fans or listeners', () => {
    const metrics = buildArtistMetrics({
      deezerFans: 1000,
      lastFmListeners: 2000,
      fetchedAt: FETCHED_AT,
    });
    expect(metrics.some((metric) => metric.type === 'monthly_listeners')).toBe(false);
  });

  it('marks Sinc-native metrics as verified and monthly', () => {
    const metrics = buildArtistMetrics({
      sincFollowers: 120,
      sincMonthlyListeners: 340,
      fetchedAt: FETCHED_AT,
    });
    expect(metrics).toContainEqual({
      type: 'followers',
      value: 120,
      source: 'sinc',
      fetchedAt: FETCHED_AT,
      confidence: 'verified',
    });
    expect(metrics).toContainEqual({
      type: 'monthly_listeners',
      value: 340,
      source: 'sinc',
      fetchedAt: FETCHED_AT,
      period: 'monthly',
      confidence: 'verified',
    });
  });

  it('omits missing, negative, NaN and infinite values', () => {
    const metrics = buildArtistMetrics({
      deezerFans: undefined,
      lastFmListeners: -5,
      lastFmPlayCount: Number.NaN,
      audiusFollowers: Number.POSITIVE_INFINITY,
      sincFollowers: null,
      fetchedAt: FETCHED_AT,
    });
    expect(metrics).toEqual([]);
  });

  it('keeps zero as a real reported value', () => {
    const metrics = buildArtistMetrics({ audiusFollowers: 0, fetchedAt: FETCHED_AT });
    expect(metrics).toHaveLength(1);
    expect(metrics[0]?.value).toBe(0);
  });
});

describe('mergeArtistMetrics', () => {
  it('replaces the same source but preserves other providers', () => {
    const oldDeezer = buildArtistMetrics({ deezerFans: 10, fetchedAt: FETCHED_AT })[0]!;
    const newDeezer = { ...oldDeezer, value: 20 };
    const lastfm = buildArtistMetrics({ lastFmListeners: 99, fetchedAt: FETCHED_AT })[0]!;

    const merged = mergeArtistMetrics([oldDeezer, lastfm], [newDeezer]);
    expect(merged).toHaveLength(2);
    expect(merged.find((m) => m.source === 'deezer')?.value).toBe(20);
    expect(merged.find((m) => m.source === 'lastfm')?.value).toBe(99);
  });

  it('treats the same type from different providers as distinct metrics', () => {
    const audius = buildArtistMetrics({ audiusFollowers: 5, fetchedAt: FETCHED_AT })[0]!;
    const sinc = buildArtistMetrics({ sincFollowers: 7, fetchedAt: FETCHED_AT })[0]!;
    expect(metricKey(audius)).not.toBe(metricKey(sinc));
    expect(mergeArtistMetrics([audius], [sinc])).toHaveLength(2);
  });
});

describe('formatCompactNumber', () => {
  it('formats consistently at every magnitude', () => {
    expect(formatCompactNumber(999)).toBe('999');
    expect(formatCompactNumber(1_200)).toBe('1.2K');
    expect(formatCompactNumber(12_500)).toBe('12.5K');
    expect(formatCompactNumber(1_200_000)).toBe('1.2M');
    expect(formatCompactNumber(8_400_000)).toBe('8.4M');
    expect(formatCompactNumber(1_200_000_000)).toBe('1.2B');
  });

  it('drops trailing .0', () => {
    expect(formatCompactNumber(1_000)).toBe('1K');
    expect(formatCompactNumber(2_000_000)).toBe('2M');
  });

  it('renders empty for invalid values instead of zero', () => {
    expect(formatCompactNumber(Number.NaN)).toBe('');
    expect(formatCompactNumber(-1)).toBe('');
    expect(formatCompactNumber(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('validates metric values', () => {
    expect(isValidMetricValue(0)).toBe(true);
    expect(isValidMetricValue(-1)).toBe(false);
    expect(isValidMetricValue(Number.NaN)).toBe(false);
    expect(isValidMetricValue('12')).toBe(false);
  });
});

describe('artist statistics schemas', () => {
  const validMetric = {
    type: 'fans',
    value: 4_500_000,
    source: 'deezer',
    providerArtistId: '27',
    fetchedAt: FETCHED_AT,
    confidence: 'provider_reported',
  };

  it('accepts a source-aware metric', () => {
    expect(ArtistMetricSchema.parse(validMetric)).toEqual(validMetric);
  });

  it('rejects negative, non-finite and unknown metric values', () => {
    expect(ArtistMetricSchema.safeParse({ ...validMetric, value: -1 }).success).toBe(false);
    expect(ArtistMetricSchema.safeParse({ ...validMetric, value: Number.NaN }).success).toBe(false);
    expect(ArtistMetricSchema.safeParse({ ...validMetric, type: 'streams' }).success).toBe(false);
    expect(ArtistMetricSchema.safeParse({ ...validMetric, source: '' }).success).toBe(false);
  });

  it('supports an empty metric list', () => {
    const parsed = ArtistStatisticsSchema.parse({
      metrics: [],
      sourceProviders: [],
    });
    expect(parsed.metrics).toEqual([]);
  });

  it('validates the statistics response envelope', () => {
    const response = {
      artistId: 'deezer:27',
      metrics: [validMetric],
      updatedAt: FETCHED_AT,
    };
    expect(ArtistStatisticsResponseSchema.parse(response)).toEqual(response);
    expect(ArtistStatisticsResponseSchema.safeParse({ ...response, artistId: '' }).success).toBe(
      false
    );
  });
});
