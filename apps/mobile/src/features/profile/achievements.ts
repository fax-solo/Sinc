/**
 * Achievement rules for the profile screen.
 *
 * Every achievement is earned from data the app actually recorded on the
 * device. Nothing here is seeded, estimated or hardcoded into a profile: a
 * badge appears only when its rule's target is met.
 */
import type { ListeningEvent } from '@sinc/shared';

export interface ListeningAchievementInput {
  /** Started + replayed tracks. */
  playCount: number;
  /** Finished tracks. */
  completedPlays: number;
  /** Verified listening minutes (never estimated). */
  listeningMinutes: number;
  favoriteCount: number;
  playlistCount: number;
  /** Distinct artists with at least one recorded play. */
  artistCount: number;
  /** Distinct tracks with at least one recorded play. */
  uniqueTracks: number;
  /** Distinct days with listening activity. */
  listeningDays: number;
  longestStreakDays: number;
}

export type AchievementMetric = keyof ListeningAchievementInput;

export type AchievementIcon =
  | 'note'
  | 'flame'
  | 'time'
  | 'headset'
  | 'heart'
  | 'list'
  | 'compass'
  | 'albums'
  | 'trophy';

export interface AchievementRule {
  id: string;
  title: string;
  description: string;
  icon: AchievementIcon;
  metric: AchievementMetric;
  target: number;
}

export interface AchievementProgress extends AchievementRule {
  progress: number;
  /** 0..1, clamped. */
  ratio: number;
  earned: boolean;
}

/**
 * Ordered from easiest to hardest. Only metrics that the app can prove are
 * used; there is deliberately no "top % listener" rule because the device
 * cannot know other listeners.
 */
export const ACHIEVEMENT_RULES: AchievementRule[] = [
  {
    id: 'first-listen',
    title: 'First Listen',
    description: 'Play your first track',
    icon: 'note',
    metric: 'playCount',
    target: 1,
  },
  {
    id: 'one-hour',
    title: 'One Hour In',
    description: 'Listen for one hour',
    icon: 'time',
    metric: 'listeningMinutes',
    target: 60,
  },
  {
    id: 'ten-plays',
    title: 'Getting Started',
    description: 'Play 10 tracks',
    icon: 'headset',
    metric: 'playCount',
    target: 10,
  },
  {
    id: 'first-favorite',
    title: 'First Favorite',
    description: 'Like a song',
    icon: 'heart',
    metric: 'favoriteCount',
    target: 1,
  },
  {
    id: 'three-day-streak',
    title: 'Three Days Running',
    description: 'Listen three days in a row',
    icon: 'flame',
    metric: 'longestStreakDays',
    target: 3,
  },
  {
    id: 'fifty-plays',
    title: 'Regular Listener',
    description: 'Play 50 tracks',
    icon: 'headset',
    metric: 'playCount',
    target: 50,
  },
  {
    id: 'ten-hours',
    title: 'Ten Hours In',
    description: 'Listen for ten hours',
    icon: 'time',
    metric: 'listeningMinutes',
    target: 600,
  },
  {
    id: 'collector',
    title: 'Collector',
    description: 'Like 10 songs',
    icon: 'heart',
    metric: 'favoriteCount',
    target: 10,
  },
  {
    id: 'curator',
    title: 'Curator',
    description: 'Create 3 playlists',
    icon: 'list',
    metric: 'playlistCount',
    target: 3,
  },
  {
    id: 'explorer',
    title: 'Explorer',
    description: 'Listen to 10 different artists',
    icon: 'compass',
    metric: 'artistCount',
    target: 10,
  },
  {
    id: 'week-streak',
    title: 'A Week of Music',
    description: 'Listen seven days in a row',
    icon: 'flame',
    metric: 'longestStreakDays',
    target: 7,
  },
  {
    id: 'crate-digger',
    title: 'Crate Digger',
    description: 'Play 100 different tracks',
    icon: 'albums',
    metric: 'uniqueTracks',
    target: 100,
  },
  {
    id: 'finisher',
    title: 'Full Play',
    description: 'Finish 25 tracks',
    icon: 'trophy',
    metric: 'completedPlays',
    target: 25,
  },
  {
    id: 'hundred-hours',
    title: 'Hundred Hours',
    description: 'Listen for 100 hours',
    icon: 'time',
    metric: 'listeningMinutes',
    target: 6000,
  },
  {
    id: 'month-streak',
    title: 'A Month of Music',
    description: 'Listen thirty days in a row',
    icon: 'flame',
    metric: 'longestStreakDays',
    target: 30,
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function isPlayEvent(event: Pick<ListeningEvent, 'eventType'>): boolean {
  return (
    event.eventType === 'track_started' ||
    event.eventType === 'track_completed' ||
    event.eventType === 'track_replayed'
  );
}

export interface ListeningStreak {
  listeningDays: number;
  /** Consecutive days ending today or yesterday (UTC calendar days). */
  currentStreakDays: number;
  longestStreakDays: number;
}

/**
 * Derives streaks from real event timestamps. Days are UTC calendar days so
 * the result is deterministic on every device; no day is ever assumed.
 */
export function computeListeningStreak(
  events: ReadonlyArray<Pick<ListeningEvent, 'timestamp' | 'eventType'>>,
  nowMs = Date.now()
): ListeningStreak {
  const dayNumbers = [
    ...new Set(
      events.filter((event) => isPlayEvent(event)).map((event) => Math.floor(event.timestamp / DAY_MS))
    ),
  ].sort((a, b) => a - b);

  if (dayNumbers.length === 0) {
    return { listeningDays: 0, currentStreakDays: 0, longestStreakDays: 0 };
  }

  let longest = 1;
  let run = 1;
  for (let i = 1; i < dayNumbers.length; i += 1) {
    if (dayNumbers[i] === dayNumbers[i - 1] + 1) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 1;
    }
  }

  const today = Math.floor(nowMs / DAY_MS);
  const last = dayNumbers[dayNumbers.length - 1];
  let current = 0;
  if (last === today || last === today - 1) {
    current = 1;
    for (let i = dayNumbers.length - 1; i > 0; i -= 1) {
      if (dayNumbers[i - 1] === dayNumbers[i] - 1) current += 1;
      else break;
    }
  }

  return {
    listeningDays: dayNumbers.length,
    currentStreakDays: current,
    longestStreakDays: longest,
  };
}

export function evaluateAchievements(
  input: ListeningAchievementInput
): AchievementProgress[] {
  return ACHIEVEMENT_RULES.map((rule) => {
    const raw = input[rule.metric];
    const progress = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    const ratio = rule.target > 0 ? Math.min(1, progress / rule.target) : 0;
    return {
      ...rule,
      progress,
      ratio,
      earned: progress >= rule.target,
    };
  });
}

export function earnedAchievements(input: ListeningAchievementInput): AchievementProgress[] {
  return evaluateAchievements(input).filter((achievement) => achievement.earned);
}

/**
 * Assembles the rule input from real on-device signals. Counts that can be
 * observed in two places (events and play stats) are unioned for track/artist
 * identity and maxed for completions, so a play is never counted twice.
 */
export function buildAchievementInput(args: {
  insights: { playCount: number; totalMinutes: number };
  events: ReadonlyArray<
    Pick<ListeningEvent, 'timestamp' | 'eventType' | 'trackId' | 'artistName'>
  >;
  playStats: Record<string, { completedCount: number }>;
  artistPlayStats: Record<string, number>;
  favoriteCount: number;
  playlistCount: number;
  nowMs?: number;
}): ListeningAchievementInput {
  const streak = computeListeningStreak(args.events, args.nowMs ?? Date.now());
  const trackIds = new Set(Object.keys(args.playStats));
  const artistNames = new Set(
    Object.keys(args.artistPlayStats)
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
  let completedEvents = 0;

  for (const event of args.events) {
    if (event.trackId) trackIds.add(event.trackId);
    if (event.artistName?.trim()) artistNames.add(event.artistName.trim().toLowerCase());
    if (event.eventType === 'track_completed') completedEvents += 1;
  }

  const completedFromStats = Object.values(args.playStats).reduce(
    (total, stat) => total + Math.max(0, stat.completedCount),
    0
  );

  return {
    playCount: Math.max(0, Math.round(args.insights.playCount)),
    completedPlays: Math.max(completedEvents, completedFromStats),
    listeningMinutes: Math.max(0, Math.round(args.insights.totalMinutes)),
    favoriteCount: Math.max(0, args.favoriteCount),
    playlistCount: Math.max(0, args.playlistCount),
    artistCount: artistNames.size,
    uniqueTracks: trackIds.size,
    listeningDays: streak.listeningDays,
    longestStreakDays: streak.longestStreakDays,
  };
}
