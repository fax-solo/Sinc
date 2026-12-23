/**
 * Pure presentation helpers for the profile surface. Keeping the formatting
 * and empty-state decisions here (instead of in JSX) makes them testable and
 * guarantees the screen never invents a number it does not have.
 */
import type { ListeningEvent, ListeningInsights } from '@sinc/shared';

export function formatListeningTime(totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes)) return '0m';
  const minutes = Math.max(0, Math.round(totalMinutes));
  if (minutes === 0) return '0m';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  if (hours >= 100) return `${hours}h`;
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

export function formatCompactCount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const count = Math.max(0, Math.round(value));
  if (count < 1000) return `${count}`;
  if (count < 1_000_000) {
    const thousands = count / 1000;
    return `${thousands >= 10 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`;
  }
  const millions = count / 1_000_000;
  return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`;
}

export type ProfileStatIcon = 'headset' | 'play' | 'heart';

export interface ProfileStat {
  key: 'listening' | 'plays' | 'liked';
  icon: ProfileStatIcon;
  label: string;
  value: string;
  /** Spoken description for accessibility and screen readers. */
  accessibilityLabel: string;
}

export interface ProfileStatsInput {
  insights: Pick<ListeningInsights, 'totalMinutes' | 'playCount'>;
  likedCount: number;
}

/**
 * Builds the stat row from recorded data only. When plays exist but no
 * duration was ever recorded, listening time is shown as unavailable (`–`)
 * instead of being estimated from the play count.
 */
export function buildProfileStats({ insights, likedCount }: ProfileStatsInput): ProfileStat[] {
  const hasDuration = insights.totalMinutes > 0;
  const hasPlays = insights.playCount > 0;
  const listeningValue = hasDuration
    ? formatListeningTime(insights.totalMinutes)
    : hasPlays
      ? '–'
      : '0m';
  const listeningLabel = 'Listening';

  return [
    {
      key: 'listening',
      icon: 'headset',
      label: listeningLabel,
      value: listeningValue,
      accessibilityLabel: hasDuration
        ? `${formatListeningTime(insights.totalMinutes)} of listening time`
        : hasPlays
          ? 'Listening time is not tracked yet'
          : 'No listening time yet',
    },
    {
      key: 'plays',
      icon: 'play',
      label: 'Plays',
      value: formatCompactCount(insights.playCount),
      accessibilityLabel: `${insights.playCount} plays`,
    },
    {
      key: 'liked',
      icon: 'heart',
      label: 'Liked',
      value: formatCompactCount(likedCount),
      accessibilityLabel: `${likedCount} liked songs`,
    },
  ];
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface ListeningTrendBucket {
  weekStartMs: number;
  minutes: number;
}

export interface ListeningTrend {
  buckets: ListeningTrendBucket[];
  hasData: boolean;
  /** Week-over-week change, only when the previous week had listening data. */
  trendPercent: number | null;
}

/**
 * Weekly verified listening time from recorded terminal playback events.
 * Weeks with no recorded duration stay at zero: the chart never interpolates
 * or invents activity.
 */
export function buildListeningTrend(
  events: ReadonlyArray<
    Pick<ListeningEvent, 'timestamp' | 'eventType' | 'playbackDurationMs'>
  >,
  nowMs = Date.now(),
  weeks = 6
): ListeningTrend {
  const weekCount = Math.max(2, Math.min(12, Math.floor(weeks)));
  const start = nowMs - weekCount * WEEK_MS;
  const totals = new Array<number>(weekCount).fill(0);

  for (const event of events) {
    if (!Number.isFinite(event.timestamp) || event.timestamp < start || event.timestamp > nowMs) {
      continue;
    }
    if (event.eventType !== 'track_completed' && event.eventType !== 'track_skipped') continue;
    const duration = Number.isFinite(event.playbackDurationMs)
      ? Math.max(0, event.playbackDurationMs)
      : 0;
    if (duration <= 0) continue;
    const index = Math.min(weekCount - 1, Math.floor((event.timestamp - start) / WEEK_MS));
    totals[index] += duration / 60_000;
  }

  const buckets = totals.map((minutes, index) => ({
    weekStartMs: start + index * WEEK_MS,
    minutes: Math.round(minutes),
  }));
  const current = buckets[buckets.length - 1]?.minutes ?? 0;
  const previous = buckets[buckets.length - 2]?.minutes ?? 0;

  return {
    buckets,
    hasData: buckets.some((bucket) => bucket.minutes > 0),
    trendPercent: previous > 0 ? Math.round(((current - previous) / previous) * 100) : null,
  };
}

export function describeListeningTrend(trend: ListeningTrend): string {
  if (!trend.hasData) return 'No listening recorded yet';
  if (trend.trendPercent === null) return 'Not enough history to compare yet';
  if (trend.trendPercent === 0) return 'About the same as last week';
  return trend.trendPercent > 0
    ? `${trend.trendPercent}% more listening than last week`
    : `${Math.abs(trend.trendPercent)}% less listening than last week`;
}

export interface JourneySummary {
  hasData: boolean;
  topArtist: string | null;
  topArtistDetail: string | null;
  topGenre: string | null;
  completionLabel: string | null;
  discoveredArtist: string | null;
}

/** Condenses real listening insights into the Music Journey card. */
export function buildJourneySummary(
  insights: Pick<
    ListeningInsights,
    'playCount' | 'completionRate' | 'topArtists' | 'topGenres' | 'recentlyDiscoveredArtists'
  >
): JourneySummary {
  const hasData = insights.playCount > 0 || insights.topArtists.length > 0;
  const topArtist = insights.topArtists[0];
  const topGenre = insights.topGenres[0];

  return {
    hasData,
    topArtist: topArtist?.name ?? null,
    topArtistDetail: topArtist
      ? `${formatListeningTime(topArtist.minutes)} · ${topArtist.playCount} ${
          topArtist.playCount === 1 ? 'play' : 'plays'
        }`
      : null,
    topGenre: topGenre?.name ?? null,
    completionLabel:
      insights.playCount > 0 ? `${Math.round(insights.completionRate * 100)}% finished` : null,
    discoveredArtist: insights.recentlyDiscoveredArtists[0]?.name ?? null,
  };
}

export interface IdentitySummary {
  /** Primary line: display name when set, else the handle, else a prompt. */
  title: string;
  /** Secondary line (`@handle`) or null when no username exists yet. */
  handle: string | null;
  hasUsername: boolean;
}

export function describeIdentity(profile: {
  username: string;
  displayName: string;
}): IdentitySummary {
  const username = profile.username.trim();
  const displayName = profile.displayName.trim();
  const hasUsername = username.length > 0;
  const title = displayName || username || 'Your profile';
  return {
    title,
    handle: hasUsername ? `@${username}` : null,
    hasUsername,
  };
}
