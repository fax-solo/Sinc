/**
 * Sinc-native artist statistics.
 *
 * Followers come from the ArtistFollow table (one row per user + canonical
 * artist). Monthly listeners are derived from already-collected, idempotent
 * listening events: distinct users with at least one qualifying play in the
 * rolling 30-day window. Repeated plays by the same user never increase the
 * count, and the window uses the server-side `createdAt`, not a client clock.
 *
 * No individual listening history is exposed by this service.
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  ArtistStatisticsResponseSchema,
  ArtistFollowStateSchema,
  ValidationError,
  buildArtistMetrics,
  type ArtistFollowerSummary,
  type ArtistFollowState,
  type ArtistStatisticsResponse,
} from '@sinc/shared';
import { prisma as defaultPrisma } from '../../lib/prisma.js';

/** Rolling window for monthly listeners. */
export const MONTHLY_LISTENER_WINDOW_DAYS = 30;
export const MONTHLY_LISTENER_WINDOW_MS = MONTHLY_LISTENER_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Minimum continuous playback for a standard track (matches the play policy). */
export const MIN_QUALIFYING_LISTEN_MS = 30_000;
/** Short tracks qualify at 70% of their duration (matches the play policy). */
export const SHORT_TRACK_QUALIFY_RATIO = 0.7;
/** A short track is anything under 30 seconds. */
export const SHORT_TRACK_MAX_MS = 30_000;

type ArtistDb = Pick<PrismaClient, 'artistFollow' | 'listeningEventLog'>;

const CONTROL_MAX_CODE = 0x1f;
const DELETE_CODE = 0x7f;

/** True when the string contains NUL, other C0 controls or DEL. */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= CONTROL_MAX_CODE || code === DELETE_CODE) return true;
  }
  return false;
}

function stripControlChars(value: string): string {
  let output = '';
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code > CONTROL_MAX_CODE && code !== DELETE_CODE) output += char;
  }
  return output;
}

/** Trims and validates a canonical artist id; provider prefixes are preserved. */
export function normalizeArtistId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  if (!id || id.length > 200 || hasControlChars(id)) return null;
  return id;
}

function normalizeArtistName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const name = stripControlChars(raw).trim();
  return name ? name.slice(0, 200) : undefined;
}

export interface FollowersPage {
  data: ArtistFollowerSummary[];
  total: number;
}

export class ArtistStatisticsService {
  constructor(
    private readonly db: ArtistDb = defaultPrisma,
    private readonly now: () => Date = () => new Date()
  ) {}

  private requireArtistId(raw: unknown): string {
    const id = normalizeArtistId(raw);
    if (!id) throw new ValidationError('Invalid artist id');
    return id;
  }

  async getStatistics(artistId: string): Promise<ArtistStatisticsResponse> {
    const id = this.requireArtistId(artistId);
    const [followerCount, monthlyListeners] = await Promise.all([
      this.db.artistFollow.count({ where: { artistId: id } }),
      this.countMonthlyListeners(id),
    ]);
    const updatedAt = this.now().toISOString();
    const metrics = buildArtistMetrics(
      {
        sincFollowers: followerCount,
        sincMonthlyListeners: monthlyListeners,
        fetchedAt: updatedAt,
      },
      new Date(updatedAt)
    );
    return ArtistStatisticsResponseSchema.parse({ artistId: id, metrics, updatedAt });
  }

  /**
   * Distinct authenticated users who qualified a play of this artist in the
   * rolling window. Standard tracks need >= 30 s; short tracks need >= 70% of
   * their duration. Only rows the server already stored are counted.
   */
  async countMonthlyListeners(artistId: string): Promise<number> {
    const id = this.requireArtistId(artistId);
    const since = new Date(this.now().getTime() - MONTHLY_LISTENER_WINDOW_MS);

    const baseWhere = {
      artistId: id,
      createdAt: { gte: since },
      meaningfulPlay: true,
      listenDurationMs: { gt: 0 },
      eventType: { notIn: ['track_skipped'] },
    };

    const [standardUsers, shortTrackRows] = await Promise.all([
      this.db.listeningEventLog.groupBy({
        by: ['userId'],
        where: { ...baseWhere, listenDurationMs: { gte: MIN_QUALIFYING_LISTEN_MS } },
      }),
      this.db.listeningEventLog.findMany({
        where: {
          ...baseWhere,
          trackDurationMs: { gt: 0, lt: SHORT_TRACK_MAX_MS },
        },
        select: { userId: true, listenDurationMs: true, trackDurationMs: true },
      }),
    ]);

    const uniqueUsers = new Set(standardUsers.map((row) => row.userId));
    for (const row of shortTrackRows) {
      if (row.listenDurationMs >= row.trackDurationMs * SHORT_TRACK_QUALIFY_RATIO) {
        uniqueUsers.add(row.userId);
      }
    }
    return uniqueUsers.size;
  }

  async getFollowState(userId: string, artistId: string): Promise<ArtistFollowState> {
    const id = this.requireArtistId(artistId);
    const [row, followerCount] = await Promise.all([
      this.db.artistFollow.findUnique({
        where: { userId_artistId: { userId, artistId: id } },
        select: { id: true },
      }),
      this.db.artistFollow.count({ where: { artistId: id } }),
    ]);
    return ArtistFollowStateSchema.parse({
      artistId: id,
      following: Boolean(row),
      followerCount,
    });
  }

  /**
   * Idempotent follow. The unique (userId, artistId) constraint plus
   * skipDuplicates makes retries and double taps harmless.
   */
  async follow(userId: string, artistId: string, artistName?: string): Promise<ArtistFollowState> {
    const id = this.requireArtistId(artistId);
    await this.db.artistFollow.createMany({
      data: [
        {
          id: randomUUID(),
          userId,
          artistId: id,
          artistName: normalizeArtistName(artistName) ?? null,
        },
      ],
      skipDuplicates: true,
    });
    return this.getFollowState(userId, id);
  }

  async unfollow(userId: string, artistId: string): Promise<ArtistFollowState> {
    const id = this.requireArtistId(artistId);
    await this.db.artistFollow.deleteMany({ where: { userId, artistId: id } });
    return this.getFollowState(userId, id);
  }

  /** Public follower list with privacy-safe fields only (no email/history). */
  async listFollowers(
    artistId: string,
    options: { page?: number; limit?: number } = {}
  ): Promise<FollowersPage> {
    const id = this.requireArtistId(artistId);
    const page = Math.max(1, Math.min(options.page ?? 1, 10_000));
    const limit = Math.max(1, Math.min(options.limit ?? 20, 50));

    const [rows, total] = await Promise.all([
      this.db.artistFollow.findMany({
        where: { artistId: id },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          createdAt: true,
          user: {
            select: { id: true, username: true, displayName: true, avatarUrl: true },
          },
        },
      }),
      this.db.artistFollow.count({ where: { artistId: id } }),
    ]);

    return {
      data: rows.map((row) => ({
        id: row.user.id,
        username: row.user.username,
        displayName: row.user.displayName ?? undefined,
        avatarUrl: row.user.avatarUrl ?? undefined,
        followedAt: row.createdAt.toISOString(),
      })),
      total,
    };
  }
}
