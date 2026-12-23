import { describe, expect, it } from 'vitest';
import type { ListeningEvent } from '@sinc/shared';
import {
  ACHIEVEMENT_RULES,
  buildAchievementInput,
  computeListeningStreak,
  earnedAchievements,
  evaluateAchievements,
  type ListeningAchievementInput,
} from './achievements';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Fixed midday UTC timestamps keep day bucketing deterministic. */
const day = (offset: number) => Date.UTC(2026, 0, 5 + offset, 12);
const NOW = day(4);

function event(
  timestamp: number,
  eventType: ListeningEvent['eventType'] = 'track_started',
  extra: Partial<ListeningEvent> = {}
): ListeningEvent {
  return {
    id: `e-${timestamp}-${eventType}`,
    trackId: 't1',
    artistName: 'Artist',
    eventType,
    timestamp,
    playbackDurationMs: 180_000,
    trackDurationMs: 200_000,
    completionRatio: 0.9,
    ...extra,
  };
}

function input(overrides: Partial<ListeningAchievementInput> = {}): ListeningAchievementInput {
  return {
    playCount: 0,
    completedPlays: 0,
    listeningMinutes: 0,
    favoriteCount: 0,
    playlistCount: 0,
    artistCount: 0,
    uniqueTracks: 0,
    listeningDays: 0,
    longestStreakDays: 0,
    ...overrides,
  };
}

describe('computeListeningStreak', () => {
  it('returns zeroes with no events', () => {
    expect(computeListeningStreak([], NOW)).toEqual({
      listeningDays: 0,
      currentStreakDays: 0,
      longestStreakDays: 0,
    });
  });

  it('counts consecutive days and the longest run', () => {
    const events = [
      event(day(0)),
      event(day(1)),
      event(day(2)),
      // gap at day 3
      event(day(4)),
    ];
    const streak = computeListeningStreak(events, NOW);
    expect(streak.listeningDays).toBe(4);
    expect(streak.longestStreakDays).toBe(3);
    expect(streak.currentStreakDays).toBe(1);
  });

  it('keeps the current streak when the last activity was yesterday', () => {
    const events = [event(day(2)), event(day(3))];
    const streak = computeListeningStreak(events, NOW);
    expect(streak.currentStreakDays).toBe(2);
  });

  it('drops the current streak when the last activity is older', () => {
    const events = [event(day(0)), event(day(1))];
    const streak = computeListeningStreak(events, NOW);
    expect(streak.currentStreakDays).toBe(0);
    expect(streak.longestStreakDays).toBe(2);
  });

  it('ignores non-play events and duplicate days', () => {
    const events = [
      event(day(0), 'track_liked'),
      event(day(4), 'track_started'),
      event(day(4) + 60_000, 'track_completed'),
    ];
    const streak = computeListeningStreak(events, NOW);
    expect(streak.listeningDays).toBe(1);
    expect(streak.longestStreakDays).toBe(1);
    expect(streak.currentStreakDays).toBe(1);
  });
});

describe('evaluateAchievements', () => {
  it('earns nothing from an empty profile', () => {
    expect(earnedAchievements(input())).toEqual([]);
  });

  it('earns exactly at the target and clamps the ratio', () => {
    const firstListen = evaluateAchievements(input({ playCount: 1 })).find(
      (achievement) => achievement.id === 'first-listen'
    );
    expect(firstListen).toMatchObject({ earned: true, ratio: 1 });

    const over = evaluateAchievements(input({ playCount: 500 })).find(
      (achievement) => achievement.id === 'first-listen'
    );
    expect(over?.ratio).toBe(1);
  });

  it('reports honest progress below a target', () => {
    const progress = evaluateAchievements(input({ favoriteCount: 5 })).find(
      (achievement) => achievement.id === 'collector'
    );
    expect(progress).toMatchObject({ earned: false, progress: 5, ratio: 0.5 });
  });

  it('every rule has a positive target and a unique id', () => {
    const ids = new Set(ACHIEVEMENT_RULES.map((rule) => rule.id));
    expect(ids.size).toBe(ACHIEVEMENT_RULES.length);
    for (const rule of ACHIEVEMENT_RULES) expect(rule.target).toBeGreaterThan(0);
  });

  it('has no achievement based on a rank against other listeners', () => {
    const text = JSON.stringify(ACHIEVEMENT_RULES).toLowerCase();
    expect(text).not.toContain('top 1');
    expect(text).not.toContain('percent');
  });
});

describe('buildAchievementInput', () => {
  it('unions observed tracks and artists without double counting', () => {
    const result = buildAchievementInput({
      insights: { playCount: 4, totalMinutes: 12 },
      events: [
        event(day(3), 'track_started', { trackId: 't1', artistName: 'Artist A' }),
        event(day(3), 'track_completed', { trackId: 't1', artistName: 'Artist A' }),
        event(day(4), 'track_started', { trackId: 't2', artistName: 'artist a' }),
      ],
      playStats: {
        t1: { completedCount: 1 },
        t3: { completedCount: 2 },
      },
      artistPlayStats: { 'Artist B': 3 },
      favoriteCount: 2,
      playlistCount: 1,
      nowMs: NOW,
    });

    expect(result.uniqueTracks).toBe(3); // t1, t3, t2
    expect(result.artistCount).toBe(2); // artist a, artist b
    expect(result.completedPlays).toBe(3); // max(1 event completion, 3 stat completions)
    expect(result.playCount).toBe(4);
    expect(result.listeningMinutes).toBe(12);
    expect(result.longestStreakDays).toBe(2);
  });

  it('never returns negative values', () => {
    const result = buildAchievementInput({
      insights: { playCount: -5, totalMinutes: -1 },
      events: [],
      playStats: { t1: { completedCount: -3 } },
      artistPlayStats: {},
      favoriteCount: -2,
      playlistCount: -1,
      nowMs: NOW,
    });
    expect(result.playCount).toBe(0);
    expect(result.listeningMinutes).toBe(0);
    expect(result.completedPlays).toBe(0);
    expect(result.favoriteCount).toBe(0);
    expect(result.playlistCount).toBe(0);
  });

  it('uses the injected clock for streak computation', () => {
    const result = buildAchievementInput({
      insights: { playCount: 1, totalMinutes: 3 },
      events: [event(day(4))],
      playStats: {},
      artistPlayStats: {},
      favoriteCount: 0,
      playlistCount: 0,
      nowMs: NOW,
    });
    expect(result.listeningDays).toBe(1);
    expect(result.longestStreakDays).toBe(1);
  });
});
