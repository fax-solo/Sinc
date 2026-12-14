import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError, LoginSchema, RefreshSchema, RegisterSchema } from '@sinc/shared';

const UpdateProfileSchema = z.object({
  username: z.string().trim().min(2).max(32).optional(),
  displayName: z.string().trim().max(40).nullable().optional(),
  avatarUrl: z
    .string()
    .trim()
    .url()
    .refine((value) => /^https?:\/\//i.test(value), 'Avatar URL must use http or https')
    .nullable()
    .optional(),
  settings: z
    .object({
      bio: z.string().trim().max(100).optional(),
      badge: z.string().trim().max(24).optional(),
      avatarId: z.string().trim().max(40).optional(),
      accentColor: z
        .string()
        .trim()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
    })
    .partial()
    .optional(),
});
import type { AuthService } from './service.js';
import type { TokenService } from './tokens.js';
import { authGuard } from '../../plugins/guard.js';
import type { AuthenticatedRequest } from '../../plugins/guard.js';
import { DemoService } from './demo.js';

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
  }
  return parsed.data;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService,
  tokenService: TokenService,
  opts: { demoEnabled?: boolean } = {}
): void {
  const guard = authGuard(tokenService);

  app.post('/auth/register', { config: { rateLimit: { max: 10 } } }, async (request, reply) => {
    const data = parseBody(RegisterSchema, request.body);
    const result = await authService.register(data, request.headers['user-agent'], request.ip);
    return reply.status(201).send(result);
  });

  if (opts.demoEnabled) {
    const demo = new DemoService(authService);
    app.post('/auth/demo', { config: { rateLimit: { max: 20 } } }, async () => demo.login());
  }

  app.post('/auth/login', { config: { rateLimit: { max: 20 } } }, async (request) => {
    const data = parseBody(LoginSchema, request.body);
    return authService.login(data, request.headers['user-agent'], request.ip);
  });

  app.post('/auth/refresh', { config: { rateLimit: { max: 30 } } }, async (request) => {
    const data = parseBody(RefreshSchema, request.body);
    return authService.refresh(data.refreshToken, request.headers['user-agent'], request.ip);
  });

  app.post('/auth/logout', async (request) => {
    const data = parseBody(RefreshSchema, request.body);
    await authService.logoutWithRefreshToken(data.refreshToken);
    return { success: true };
  });

  app.get('/auth/me', { preHandler: guard }, async (request) => {
    const { userId } = (request as AuthenticatedRequest).auth;
    return authService.me(userId);
  });

  app.patch('/auth/me', { preHandler: guard }, async (request) => {
    const { userId } = (request as AuthenticatedRequest).auth;
    const data = parseBody(UpdateProfileSchema, request.body);
    return authService.updateProfile(userId, data);
  });
}
