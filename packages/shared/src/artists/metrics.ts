/**
 * Normalized artist statistics.
 *
 * Every metric keeps the provider that reported it. Metrics are never merged
 * across providers: a Deezer "fan" is not a Sinc follower and a Last.fm
 * listener is not a monthly listener. Unknown values are omitted, never
 * substituted with zero.
 */
import type { ArtistMetric, ArtistMetricType } from '../types/index.js';

export const ARTIST_METRIC_TYPES: readonly ArtistMetricType[] = [
  'followers',
  'fans',
  'monthly_listeners',
  'total_listeners',
  'play_count',
  'popularity',
] as const;

export interface ArtistMetricsInput {
  /** Deezer `nb_fan` — provider calls these "fans". */
  deezerFans?: number | null;
  deezerArtistId?: string | null;
  /** Last.fm all-time listeners (requires the optional free API key). */
  lastFmListeners?: number | null;
  /** Last.fm all-time scrobbles. */
  lastFmPlayCount?: number | null;
  /** Audius user `follower_count`. */
  audiusFollowers?: number | null;
  audiusArtistId?: string | null;
  /** Sinc-native followers, only when an authenticated backend supplied them. */
  sincFollowers?: number | null;
  /** Sinc-native monthly listeners from the server aggregation. */
  sincMonthlyListeners?: number | null;
  /** ISO timestamp shared by every metric in this batch. */
  fetchedAt?: string;
}

/** A metric value must be a finite, non-negative number. */
export function isValidMetricValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function metric(
  type: ArtistMetricType,
  value: number | null | undefined,
  source: string,
  fetchedAt: string,
  extra: Pick<ArtistMetric, 'period' | 'confidence' | 'providerArtistId'> = {}
): ArtistMetric | null {
  if (!isValidMetricValue(value)) return null;
  return {
    type,
    value,
    source,
    fetchedAt,
    confidence: 'provider_reported',
    ...extra,
  };
}

/**
 * Builds the normalized metric list from whatever providers returned.
 * Missing and invalid values simply produce no metric.
 */
export function buildArtistMetrics(
  input: ArtistMetricsInput,
  now: Date = new Date()
): ArtistMetric[] {
  const fetchedAt = input.fetchedAt ?? now.toISOString();
  const metrics: Array<ArtistMetric | null> = [
    metric('fans', input.deezerFans, 'deezer', fetchedAt, {
      providerArtistId: input.deezerArtistId ?? undefined,
    }),
    metric('total_listeners', input.lastFmListeners, 'lastfm', fetchedAt, {
      period: 'all_time',
    }),
    metric('play_count', input.lastFmPlayCount, 'lastfm', fetchedAt, {
      period: 'all_time',
    }),
    metric('followers', input.audiusFollowers, 'audius', fetchedAt, {
      providerArtistId: input.audiusArtistId ?? undefined,
    }),
    metric('followers', input.sincFollowers, 'sinc', fetchedAt, {
      confidence: 'verified',
    }),
    metric('monthly_listeners', input.sincMonthlyListeners, 'sinc', fetchedAt, {
      period: 'monthly',
      confidence: 'verified',
    }),
  ];
  return metrics.filter((entry): entry is ArtistMetric => entry !== null);
}

/** Stable identity of a metric: the same type from two providers is distinct. */
export function metricKey(metric: Pick<ArtistMetric, 'type' | 'source' | 'period'>): string {
  return `${metric.type}:${metric.source}:${metric.period ?? 'unspecified'}`;
}

/**
 * Merges metric lists, keeping one metric per (type, source, period). Later
 * lists win, so a fresh provider response replaces its own stale entry
 * without ever replacing another provider's metric.
 */
export function mergeArtistMetrics(...lists: ArtistMetric[][]): ArtistMetric[] {
  const merged = new Map<string, ArtistMetric>();
  for (const list of lists) {
    for (const entry of list) {
      if (!isValidMetricValue(entry.value) || !entry.source) continue;
      merged.set(metricKey(entry), entry);
    }
  }
  return Array.from(merged.values());
}

const COMPACT_UNITS = [
  { threshold: 1_000_000_000, suffix: 'B' },
  { threshold: 1_000_000, suffix: 'M' },
  { threshold: 1_000, suffix: 'K' },
] as const;

/**
 * Compact, deterministic count formatting used for every statistic:
 * 1,200 -> 1.2K, 12,500 -> 12.5K, 1,200,000 -> 1.2M.
 * Values below 1,000 use the locale's grouping. Invalid values render empty
 * so an unknown metric is never shown as "0".
 */
export function formatCompactNumber(value: number, locale?: string): string {
  if (!isValidMetricValue(value)) return '';
  for (const unit of COMPACT_UNITS) {
    if (value >= unit.threshold) {
      const scaled = value / unit.threshold;
      const rounded = Math.round(scaled * 10) / 10;
      const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
      return `${text}${unit.suffix}`;
    }
  }
  return locale ? value.toLocaleString(locale) : value.toLocaleString();
}
