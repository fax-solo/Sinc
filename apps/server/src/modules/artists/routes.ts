import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ArtistFollowStateSchema,
  ArtistStatisticsResponseSchema,
  ValidationError,
} from '@sinc/shared';
import type { TokenService } from '../auth/tokens.js';
import { authGuard, type AuthenticatedRequest } from '../../plugins/guard.js';
import { hasControlChars, type ArtistStatisticsService } from './service.js';

const ArtistParamsSchema = z.object({
  artistId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !hasControlChars(value), 'Artist id contains control characters'),
});

const FollowersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const FollowBodySchema = z.object({
  artistName: z.string().trim().max(200).optional(),
});

function parseArtistId(params: unknown): string {
  const parsed = ArtistParamsSchema.safeParse(params);
  if (!parsed.success) {
    throw new ValidationError('Invalid artist id', parsed.error.flatten());
  }
  return parsed.data.artistId;
}

function parseFollowersQuery(query: unknown): { page: number; limit: number } {
  const parsed = FollowersQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ValidationError('Invalid pagination', parsed.error.flatten());
  }
  return parsed.data;
}

function parseFollowBody(body: unknown): { artistName?: string } {
  const parsed = FollowBodySchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ValidationError('Invalid follow payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerArtistRoutes(
  app: FastifyInstance,
  service: ArtistStatisticsService,
  tokenService: TokenService
): void {
  const guard = authGuard(tokenService);

  // Public aggregate statistics. No user data is exposed.
  app.get('/artists/:artistId/statistics', async (request, reply) => {
    const artistId = parseArtistId(request.params);
    const statistics = await service.getStatistics(artistId);
    reply.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return ArtistStatisticsResponseSchema.parse(statistics);
  });

  // Public, privacy-safe follower list with pagination.
  app.get('/artists/:artistId/followers', async (request, reply) => {
    const artistId = parseArtistId(request.params);
    const { page, limit } = parseFollowersQuery(request.query);
    const { data, total } = await service.listFollowers(artistId, { page, limit });
    reply.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  });

  // Authenticated viewer state; never cached by shared proxies.
  app.get('/artists/:artistId/follow-state', { preHandler: guard }, async (request, reply) => {
    const { userId } = (request as AuthenticatedRequest).auth;
    const artistId = parseArtistId(request.params);
    reply.header('Cache-Control', 'private, no-store');
    return ArtistFollowStateSchema.parse(await service.getFollowState(userId, artistId));
  });

  app.post(
    '/artists/:artistId/follow',
    { preHandler: guard, config: { rateLimit: { max: 30 } } },
    async (request, reply) => {
      const { userId } = (request as AuthenticatedRequest).auth;
      const artistId = parseArtistId(request.params);
      const { artistName } = parseFollowBody(request.body);
      reply.header('Cache-Control', 'private, no-store');
      return ArtistFollowStateSchema.parse(await service.follow(userId, artistId, artistName));
    }
  );

  app.delete(
    '/artists/:artistId/follow',
    { preHandler: guard, config: { rateLimit: { max: 30 } } },
    async (request, reply) => {
      const { userId } = (request as AuthenticatedRequest).auth;
      const artistId = parseArtistId(request.params);
      reply.header('Cache-Control', 'private, no-store');
      return ArtistFollowStateSchema.parse(await service.unfollow(userId, artistId));
    }
  );
}
