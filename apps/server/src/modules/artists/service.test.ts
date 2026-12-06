import { beforeEach, describe, expect, it } from 'vitest';
import { ArtistStatisticsService, normalizeArtistId } from './service.js';

const NOW = new Date('2026-12-06T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

interface FakeFollow {
  id: string;
  userId: string;
  artistId: string;
  artistName: string | null;
  createdAt: Date;
}

interface FakeEvent {
  userId: string;
  artistId: string;
  createdAt: Date;
  meaningfulPlay: boolean;
  listenDurationMs: number;
  trackDurationMs: number;
  eventType: string;
}

interface FakeUser {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  email: string;
}

function matchesEvent(row: FakeEvent, where: Record<string, unknown>): boolean {
  if (typeof where.artistId === 'string' && row.artistId !== where.artistId) return false;
  const createdAt = where.createdAt as { gte?: Date } | undefined;
  if (createdAt?.gte && row.createdAt < createdAt.gte) return false;
  if (typeof where.meaningfulPlay === 'boolean' && row.meaningfulPlay !== where.meaningfulPlay) {
    return false;
  }
  const listen = where.listenDurationMs as { gte?: number; gt?: number } | undefined;
  if (listen?.gte !== undefined && row.listenDurationMs < listen.gte) return false;
  if (listen?.gt !== undefined && row.listenDurationMs <= listen.gt) return false;
  const track = where.trackDurationMs as { gt?: number; lt?: number } | undefined;
  if (track?.gt !== undefined && row.trackDurationMs <= track.gt) return false;
  if (track?.lt !== undefined && row.trackDurationMs >= track.lt) return false;
  const eventType = where.eventType as { notIn?: string[] } | undefined;
  if (eventType?.notIn?.includes(row.eventType)) return false;
  return true;
}

class FakeDb {
  follows: FakeFollow[] = [];
  events: FakeEvent[] = [];
  users = new Map<string, FakeUser>();

  addUser(user: FakeUser): void {
    this.users.set(user.id, user);
  }

  artistFollow = {
    count: async ({ where }: { where?: { artistId?: string; userId?: string } } = {}) =>
      this.follows.filter(
        (f) =>
          (!where?.artistId || f.artistId === where.artistId) &&
          (!where?.userId || f.userId === where.userId)
      ).length,

    createMany: async ({
      data,
      skipDuplicates,
    }: {
      data: Array<{ id: string; userId: string; artistId: string; artistName?: string | null }>;
      skipDuplicates?: boolean;
    }) => {
      let count = 0;
      for (const row of data) {
        const exists = this.follows.some(
          (f) => f.userId === row.userId && f.artistId === row.artistId
        );
        if (exists) {
          if (skipDuplicates) continue;
          throw new Error('duplicate follow');
        }
        this.follows.push({
          id: row.id,
          userId: row.userId,
          artistId: row.artistId,
          artistName: row.artistName ?? null,
          createdAt: NOW,
        });
        count += 1;
      }
      return { count };
    },

    deleteMany: async ({ where }: { where: { userId: string; artistId: string } }) => {
      const before = this.follows.length;
      this.follows = this.follows.filter(
        (f) => !(f.userId === where.userId && f.artistId === where.artistId)
      );
      return { count: before - this.follows.length };
    },

    findUnique: async ({
      where,
    }: {
      where: { userId_artistId: { userId: string; artistId: string } };
    }) => {
      const row = this.follows.find(
        (f) =>
          f.userId === where.userId_artistId.userId && f.artistId === where.userId_artistId.artistId
      );
      return row ? { id: row.id } : null;
    },

    findMany: async ({
      where,
      skip = 0,
      take = 20,
    }: {
      where: { artistId: string };
      orderBy?: unknown;
      skip?: number;
      take?: number;
      select?: unknown;
    }) => {
      const rows = this.follows
        .filter((f) => f.artistId === where.artistId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(skip, skip + take);
      return rows.map((row) => ({
        createdAt: row.createdAt,
        // Deliberately includes email to prove the service strips it.
        user: this.users.get(row.userId) ?? {
          id: row.userId,
          username: row.userId,
          displayName: null,
          avatarUrl: null,
          email: 'private@example.com',
        },
      }));
    },
  };

  listeningEventLog = {
    groupBy: async ({ where }: { by: string[]; where: Record<string, unknown> }) => {
      const users = new Set(
        this.events.filter((row) => matchesEvent(row, where)).map((row) => row.userId)
      );
      return Array.from(users, (userId) => ({ userId }));
    },
    findMany: async ({ where }: { where: Record<string, unknown>; select?: unknown }) =>
      this.events
        .filter((row) => matchesEvent(row, where))
        .map((row) => ({
          userId: row.userId,
          listenDurationMs: row.listenDurationMs,
          trackDurationMs: row.trackDurationMs,
        })),
  };
}

function makeService(db: FakeDb): ArtistStatisticsService {
  return new ArtistStatisticsService(
    db as unknown as ConstructorParameters<typeof ArtistStatisticsService>[0],
    () => NOW
  );
}

function event(partial: Partial<FakeEvent> & { userId: string }): FakeEvent {
  return {
    artistId: 'deezer:27',
    createdAt: new Date(NOW.getTime() - DAY),
    meaningfulPlay: true,
    listenDurationMs: 60_000,
    trackDurationMs: 200_000,
    eventType: 'track_completed',
    ...partial,
  };
}

describe('ArtistStatisticsService', () => {
  let db: FakeDb;
  let service: ArtistStatisticsService;

  beforeEach(() => {
    db = new FakeDb();
    service = makeService(db);
  });

  describe('monthly listeners', () => {
    it('counts unique users, not play events', async () => {
      db.events = [
        event({ userId: 'u1' }),
        event({ userId: 'u1', eventType: 'track_replayed' }),
        event({ userId: 'u2' }),
      ];
      await expect(service.countMonthlyListeners('deezer:27')).resolves.toBe(2);
    });

    it('ignores repeated plays and duplicate event submissions from one user', async () => {
      db.events = [event({ userId: 'u1' }), event({ userId: 'u1' }), event({ userId: 'u1' })];
      await expect(service.countMonthlyListeners('deezer:27')).resolves.toBe(1);
    });

    it('uses a rolling 30-day server-side window', async () => {
      db.events = [
        event({ userId: 'inside', createdAt: new Date(NOW.getTime() - 29 * DAY) }),
        event({ userId: 'edge', createdAt: new Date(NOW.getTime() - 30 * DAY + 1) }),
        event({ userId: 'outside', createdAt: new Date(NOW.getTime() - 31 * DAY) }),
      ];
      await expect(service.countMonthlyListeners('deezer:27')).resolves.toBe(2);
    });

    it('ignores failed, skipped and unqualified playback attempts', async () => {
      db.events = [
        event({ userId: 'failed', meaningfulPlay: false }),
        event({ userId: 'zero', listenDurationMs: 0 }),
        event({ userId: 'skipped', eventType: 'track_skipped' }),
        event({ userId: 'too-short', listenDurationMs: 20_000, trackDurationMs: 200_000 }),
        event({ userId: 'valid' }),
      ];
      await expect(service.countMonthlyListeners('deezer:27')).resolves.toBe(1);
    });

    it('qualifies short tracks at 70% of their duration', async () => {
      db.events = [
        event({ userId: 'short-ok', listenDurationMs: 15_000, trackDurationMs: 20_000 }),
        event({ userId: 'short-no', listenDurationMs: 10_000, trackDurationMs: 20_000 }),
      ];
      await expect(service.countMonthlyListeners('deezer:27')).resolves.toBe(1);
    });

    it('never counts another artist', async () => {
      db.events = [event({ userId: 'u1', artistId: 'deezer:99' })];
      await expect(service.countMonthlyListeners('deezer:27')).resolves.toBe(0);
    });
  });

  describe('followers', () => {
    it('follows idempotently and keeps the count consistent', async () => {
      const first = await service.follow('user-1', 'deezer:27', 'Daft Punk');
      expect(first).toEqual({ artistId: 'deezer:27', following: true, followerCount: 1 });

      const duplicate = await service.follow('user-1', 'deezer:27', 'Daft Punk');
      expect(duplicate).toEqual({ artistId: 'deezer:27', following: true, followerCount: 1 });

      const secondUser = await service.follow('user-2', 'deezer:27');
      expect(secondUser.followerCount).toBe(2);

      const state = await service.getFollowState('user-1', 'deezer:27');
      expect(state.following).toBe(true);
      expect(state.followerCount).toBe(2);
    });

    it('unfollows and never goes below zero', async () => {
      await service.follow('user-1', 'deezer:27');
      const afterUnfollow = await service.unfollow('user-1', 'deezer:27');
      expect(afterUnfollow.following).toBe(false);
      expect(afterUnfollow.followerCount).toBe(0);

      const again = await service.unfollow('user-1', 'deezer:27');
      expect(again.followerCount).toBe(0);
    });

    it('paginates the public follower list without leaking private data', async () => {
      db.addUser({
        id: 'user-1',
        username: 'alice',
        displayName: 'Alice',
        avatarUrl: null,
        email: 'alice@private.example',
      });
      await service.follow('user-1', 'deezer:27');

      const page = await service.listFollowers('deezer:27', { page: 1, limit: 1 });
      expect(page.total).toBe(1);
      expect(page.data).toHaveLength(1);
      expect(page.data[0]).toMatchObject({ id: 'user-1', username: 'alice', displayName: 'Alice' });
      expect(JSON.stringify(page.data)).not.toContain('alice@private.example');
    });
  });

  describe('statistics', () => {
    it('returns Sinc-native metrics with explicit sources', async () => {
      await service.follow('user-1', 'deezer:27');
      await service.follow('user-2', 'deezer:27');
      db.events = [event({ userId: 'u1' }), event({ userId: 'u2' }), event({ userId: 'u1' })];

      const stats = await service.getStatistics('deezer:27');
      expect(stats.artistId).toBe('deezer:27');
      expect(stats.updatedAt).toBe(NOW.toISOString());
      expect(stats.metrics).toEqual([
        expect.objectContaining({
          type: 'followers',
          value: 2,
          source: 'sinc',
          confidence: 'verified',
        }),
        expect.objectContaining({
          type: 'monthly_listeners',
          value: 2,
          source: 'sinc',
          period: 'monthly',
          confidence: 'verified',
        }),
      ]);
    });

    it('rejects malformed artist ids', async () => {
      await expect(service.getStatistics('')).rejects.toMatchObject({ name: 'ValidationError' });
      await expect(service.getStatistics('x'.repeat(201))).rejects.toMatchObject({
        name: 'ValidationError',
      });
      expect(normalizeArtistId('  deezer:27  ')).toBe('deezer:27');
      expect(normalizeArtistId('bad\u0000id')).toBeNull();
      expect(normalizeArtistId(42)).toBeNull();
    });
  });
});
