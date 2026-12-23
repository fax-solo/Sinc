import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AuthenticationError, ConflictError, type CanonicalUser } from '@sinc/shared';
import type { User } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { getEnv } from '../../config/env.js';
import { hashPassword, verifyPassword } from './password.js';
import type { TokenService } from './tokens.js';
import { toCanonicalUser } from './serializers.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface AuthResponse {
  user: CanonicalUser;
  tokens: AuthTokens;
}

export interface RegisterInput {
  email: string;
  username: string;
  password: string;
  displayName?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface UpdateProfileInput {
  username?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  settings?: Record<string, unknown>;
}

function parseDuration(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value);
  if (!match) return 60_000;
  const amount = Number(match[1]);
  const unit = match[2] as 's' | 'm' | 'h' | 'd';
  const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  return amount * unitMs;
}

export class AuthService {
  constructor(private readonly tokens: TokenService) {}

  async register(input: RegisterInput, userAgent?: string, ip?: string): Promise<AuthResponse> {
    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          { email: input.email },
          { username: { equals: input.username, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictError('An account with this email or username already exists');
    }

    let user: User;
    try {
      user = await prisma.user.create({
        data: {
          email: input.email,
          username: input.username,
          displayName: input.displayName ?? null,
          passwordHash: await hashPassword(input.password),
        },
      });
    } catch (error) {
      // A concurrent registration can still lose the race against the unique
      // constraint; surface it as a normal conflict instead of a 500.
      if (isUniqueConstraintError(error)) {
        throw new ConflictError('An account with this email or username already exists');
      }
      throw error;
    }

    return this.establishSession(user, userAgent, ip);
  }

  async login(input: LoginInput, userAgent?: string, ip?: string): Promise<AuthResponse> {
    const user = await prisma.user.findUnique({ where: { email: input.email } });
    if (!user || !(await verifyPassword(user.passwordHash, input.password))) {
      throw new AuthenticationError('Invalid email or password');
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return this.establishSession(user, userAgent, ip);
  }

  async refresh(refreshToken: string, userAgent?: string, ip?: string): Promise<AuthResponse> {
    const payload = await this.tokens.verifyRefreshToken(refreshToken);

    const session = await prisma.session.findUnique({ where: { id: payload.sid } });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt < new Date() ||
      session.userId !== payload.sub
    ) {
      throw new AuthenticationError('Invalid or expired refresh token');
    }

    if (session.refreshToken !== this.hashRefreshToken(refreshToken)) {
      await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      throw new AuthenticationError('Invalid or expired refresh token');
    }

    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) {
      throw new AuthenticationError('Invalid or expired refresh token');
    }

    const env = getEnv();
    const accessToken = await this.tokens.createAccessToken(
      user.id,
      session.id,
      user.role as 'user' | 'admin',
      user.status as 'active' | 'suspended'
    );

    // Rotate the refresh token, but degrade gracefully when the rotation
    // write fails (transient DB error): hand back the original still-valid
    // refresh token so the client keeps its session instead of being force
    // logged out by a token that never reached it.
    let rotated = refreshToken;
    try {
      const fresh = await this.tokens.createRefreshToken(user.id, session.id);
      await prisma.session.update({
        where: { id: session.id },
        data: {
          refreshToken: this.hashRefreshToken(fresh),
          expiresAt: new Date(Date.now() + parseDuration(env.JWT_REFRESH_TTL)),
          userAgent: userAgent ?? session.userAgent,
          ipAddress: ip ?? session.ipAddress,
        },
      });
      rotated = fresh;
    } catch (err) {
      console.error('[auth] refresh rotation failed; session kept as-is', err);
    }

    return this.response(user, accessToken, rotated);
  }
  async logout(sessionId: string): Promise<void> {
    await prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async logoutWithRefreshToken(refreshToken: string): Promise<void> {
    const payload = await this.tokens.verifyRefreshToken(refreshToken);
    await this.logout(payload.sid);
  }

  async me(userId: string): Promise<CanonicalUser> {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new AuthenticationError('User not found');
    return toCanonicalUser(user);
  }

  /**
   * Updates the profile of the authenticated user. `userId` must come from the
   * verified access token; this method never reads an owner id from the body.
   */
  async updateProfile(userId: string, input: UpdateProfileInput): Promise<CanonicalUser> {
    const existing = await prisma.user.findUnique({ where: { id: userId } });
    if (!existing) throw new AuthenticationError('User not found');

    if (input.username !== undefined && input.username !== existing.username) {
      // The database unique index is case-sensitive, so "Alex" and "alex"
      // would otherwise both be allowed. Compare case-insensitively here.
      const taken = await prisma.user.findFirst({
        where: { username: { equals: input.username, mode: 'insensitive' } },
        select: { id: true },
      });
      if (taken && taken.id !== userId) {
        throw new ConflictError('That username is already taken');
      }
    }

    const currentSettings =
      existing.settings &&
      typeof existing.settings === 'object' &&
      !Array.isArray(existing.settings)
        ? (existing.settings as Record<string, unknown>)
        : {};
    const mergedSettings =
      input.settings !== undefined ? { ...currentSettings, ...input.settings } : undefined;
    // An empty display name means "no display name", not an empty label.
    const displayName =
      input.displayName === undefined
        ? undefined
        : input.displayName === null || input.displayName.trim() === ''
          ? null
          : input.displayName.trim();

    try {
      const updated = await prisma.user.update({
        where: { id: userId },
        data: {
          ...(input.username !== undefined ? { username: input.username } : {}),
          ...(displayName !== undefined ? { displayName } : {}),
          ...(input.avatarUrl !== undefined ? { avatarUrl: input.avatarUrl } : {}),
          ...(mergedSettings !== undefined
            ? { settings: mergedSettings as Prisma.InputJsonValue }
            : {}),
        },
      });
      return toCanonicalUser(updated);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictError('That username is already taken');
      }
      throw error;
    }
  }

  private async establishSession(
    user: User,
    userAgent?: string,
    ip?: string
  ): Promise<AuthResponse> {
    const env = getEnv();
    const sessionId = randomUUID();
    const accessToken = await this.tokens.createAccessToken(
      user.id,
      sessionId,
      user.role as 'user' | 'admin',
      user.status as 'active' | 'suspended'
    );
    const refreshToken = await this.tokens.createRefreshToken(user.id, sessionId);

    await prisma.session.create({
      data: {
        id: sessionId,
        userId: user.id,
        refreshToken: this.hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + parseDuration(env.JWT_REFRESH_TTL)),
        userAgent,
        ipAddress: ip,
      },
    });

    return this.response(user, accessToken, refreshToken);
  }

  private response(user: User, accessToken: string, refreshToken: string): AuthResponse {
    return {
      user: toCanonicalUser(user),
      tokens: {
        accessToken,
        refreshToken,
        expiresIn: parseDuration(getEnv().JWT_ACCESS_TTL) / 1000,
      },
    };
  }

  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}

/** Prisma P2002 (unique constraint) without importing the runtime namespace. */
function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}
