import { describe, expect, it } from 'vitest';
import type { ListeningEvent } from '@sinc/shared';
import {
  buildJourneySummary,
  buildListeningTrend,
  buildProfileStats,
  describeIdentity,
  describeListeningTrend,
  formatCompactCount,
  formatListeningTime,
} from './profilePresentation';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 0, 15, 12);

function insights(
  overrides: Partial<Parameters<typeof buildJourneySummary>[0]> = {}
): Parameters<typeof buildJourneySummary>[0] {
  return {
    playCount: 0,
    completionRate: 0,
    topArtists: [],
    topGenres: [],
    recentlyDiscoveredArtists: [],
    ...overrides,
  };
}

function terminalEvent(
  timestamp: number,
  playbackDurationMs: number,
  eventType: ListeningEvent['eventType'] = 'track_completed'
): Pick<ListeningEvent, 'timestamp' | 'eventType' | 'playbackDurationMs'> {
  return { timestamp, eventType, playbackDurationMs };
}

describe('formatListeningTime', () => {
  it('formats real minute values', () => {
    expect(formatListeningTime(0)).toBe('0m');
    expect(formatListeningTime(59)).toBe('59m');
    expect(formatListeningTime(60)).toBe('1h');
    expect(formatListeningTime(125)).toBe('2h 5m');
    expect(formatListeningTime(6000)).toBe('100h');
  });

  it('clamps invalid values instead of printing them', () => {
    expect(formatListeningTime(-10)).toBe('0m');
    expect(formatListeningTime(Number.NaN)).toBe('0m');
  });
});

describe('formatCompactCount', () => {
  it('compacts thousands and millions', () => {
    expect(formatCompactCount(0)).toBe('0');
    expect(formatCompactCount(999)).toBe('999');
    expect(formatCompactCount(1000)).toBe('1k');
    expect(formatCompactCount(1200)).toBe('1.2k');
    expect(formatCompactCount(15_000)).toBe('15k');
    expect(formatCompactCount(1_500_000)).toBe('1.5M');
  });
});

describe('buildProfileStats', () => {
  it('shows zeroes on a brand-new profile', () => {
    const stats = buildProfileStats({
      insights: { totalMinutes: 0, playCount: 0 },
      likedCount: 0,
    });
    expect(stats[0]).toMatchObject({ value: '0m', label: 'Listening' });
    expect(stats[1].value).toBe('0');
    expect(stats[2].value).toBe('0');
  });

  it('shows recorded listening time', () => {
    const stats = buildProfileStats({
      insights: { totalMinutes: 125, playCount: 42 },
      likedCount: 9,
    });
    expect(stats[0]).toMatchObject({ value: '2h 5m', label: 'Listening' });
    expect(stats[1].value).toBe('42');
    expect(stats[2].value).toBe('9');
  });

  it('marks time unavailable when plays exist without recorded duration', () => {
    const stats = buildProfileStats({
      insights: { totalMinutes: 0, playCount: 30 },
      likedCount: 3,
    });
    expect(stats[0]).toMatchObject({ value: '–', label: 'Listening' });
    expect(stats[1].value).toBe('30');
  });
});

describe('buildJourneySummary', () => {
  it('reports an empty journey honestly', () => {
    const journey = buildJourneySummary(insights());
    expect(journey).toMatchObject({
      hasData: false,
      topArtist: null,
      topGenre: null,
      completionLabel: null,
    });
  });

  it('summarizes real listening data', () => {
    const journey = buildJourneySummary(
      insights({
        playCount: 10,
        completionRate: 0.456,
        topArtists: [{ name: 'FAX', minutes: 65, playCount: 4 }],
        topGenres: [{ name: 'Rock', minutes: 30, playCount: 5 }],
        recentlyDiscoveredArtists: [{ name: 'New Band', firstPlayedAt: NOW }],
      })
    );
    expect(journey.hasData).toBe(true);
    expect(journey.topArtist).toBe('FAX');
    expect(journey.topArtistDetail).toBe('1h 5m · 4 plays');
    expect(journey.topGenre).toBe('Rock');
    expect(journey.completionLabel).toBe('46% finished');
    expect(journey.discoveredArtist).toBe('New Band');
  });
});

describe('describeIdentity', () => {
  it('handles a profile without a username', () => {
    expect(describeIdentity({ username: '', displayName: '' })).toEqual({
      title: 'Your profile',
      handle: null,
      hasUsername: false,
    });
  });

  it('prefers the display name but always keeps the handle', () => {
    expect(describeIdentity({ username: 'fax_solo', displayName: 'FAX solo' })).toEqual({
      title: 'FAX solo',
      handle: '@fax_solo',
      hasUsername: true,
    });
    expect(describeIdentity({ username: 'fax_solo', displayName: '' })).toEqual({
      title: 'fax_solo',
      handle: '@fax_solo',
      hasUsername: true,
    });
  });

  it('preserves a very long username for the UI to truncate', () => {
    const long = 'a'.repeat(80);
    const identity = describeIdentity({ username: long, displayName: '' });
    expect(identity.handle).toBe(`@${long}`);
    expect(identity.title).toBe(long);
  });
});

describe('buildListeningTrend', () => {
  it('has no data without events', () => {
    const trend = buildListeningTrend([], NOW);
    expect(trend.hasData).toBe(false);
    expect(trend.trendPercent).toBeNull();
    expect(trend.buckets).toHaveLength(6);
    expect(describeListeningTrend(trend)).toBe('No listening recorded yet');
  });

  it('computes week-over-week change from real durations', () => {
    const previousWeek = NOW - 1.5 * WEEK_MS;
    const currentWeek = NOW - 0.5 * WEEK_MS;
    const trend = buildListeningTrend(
      [
        terminalEvent(previousWeek, 10 * 60_000),
        terminalEvent(currentWeek, 20 * 60_000),
      ],
      NOW
    );
    expect(trend.hasData).toBe(true);
    expect(trend.trendPercent).toBe(100);
    expect(describeListeningTrend(trend)).toBe('100% more listening than last week');
  });

  it('ignores non-terminal events and events outside the window', () => {
    const trend = buildListeningTrend(
      [
        terminalEvent(NOW - 0.5 * WEEK_MS, 30 * 60_000, 'track_started'),
        terminalEvent(NOW - 30 * WEEK_MS, 30 * 60_000),
      ],
      NOW
    );
    expect(trend.hasData).toBe(false);
  });

  it('does not invent a percentage when the previous week is empty', () => {
    const trend = buildListeningTrend([terminalEvent(NOW - 0.5 * WEEK_MS, 20 * 60_000)], NOW);
    expect(trend.hasData).toBe(true);
    expect(trend.trendPercent).toBeNull();
    expect(describeListeningTrend(trend)).toBe('Not enough history to compare yet');
  });

  it('describes a flat week without claiming growth', () => {
    const trend = buildListeningTrend(
      [
        terminalEvent(NOW - 1.5 * WEEK_MS, 5 * 60_000),
        terminalEvent(NOW - 0.5 * WEEK_MS, 5 * 60_000),
      ],
      NOW
    );
    expect(trend.trendPercent).toBe(0);
    expect(describeListeningTrend(trend)).toBe('About the same as last week');
  });

  it('describes a decline honestly', () => {
    const trend = buildListeningTrend(
      [
        terminalEvent(NOW - 1.5 * WEEK_MS, 10 * 60_000),
        terminalEvent(NOW - 0.5 * WEEK_MS, 5 * 60_000),
      ],
      NOW
    );
    expect(trend.trendPercent).toBe(-50);
    expect(describeListeningTrend(trend)).toBe('50% less listening than last week');
  });

  it('clamps the number of buckets', () => {
    expect(buildListeningTrend([], NOW, 1).buckets).toHaveLength(2);
    expect(buildListeningTrend([], NOW, 99).buckets).toHaveLength(12);
  });
});
