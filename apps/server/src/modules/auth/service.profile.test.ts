import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '@sinc/shared';
import { AuthService } from './service.js';
import type { TokenService } from './tokens.js';

const { mockUserFindUnique, mockUserFindFirst, mockUserUpdate } = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockUserFindFirst: vi.fn(),
  mockUserUpdate: vi.fn(),
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    user: {
      findUnique: mockUserFindUnique,
      findFirst: mockUserFindFirst,
      update: mockUserUpdate,
    },
  },
}));

const tokens = {} as TokenService;

function dbUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'alex@sinc.dev',
    emailVerified: false,
    username: 'alex',
    passwordHash: 'hash',
    displayName: null,
    avatarUrl: null,
    role: 'user',
    status: 'active',
    settings: { theme: 'dark', bio: 'old bio' },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    lastLoginAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  mockUserFindUnique.mockReset();
  mockUserFindFirst.mockReset();
  mockUserUpdate.mockReset();
  mockUserFindUnique.mockResolvedValue(dbUser());
  mockUserUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
    dbUser(data)
  );
});

describe('AuthService.updateProfile', () => {
  it('updates the row of the authenticated user only', async () => {
    const service = new AuthService(tokens);
    const result = await service.updateProfile('user-1', { username: 'newname' });

    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'user-1' } })
    );
    expect(result.username).toBe('newname');
  });

  it('rejects a username owned by another account, ignoring case', async () => {
    mockUserFindFirst.mockResolvedValue({ id: 'user-2' });
    const service = new AuthService(tokens);

    await expect(service.updateProfile('user-1', { username: 'ALEX' })).rejects.toBeInstanceOf(
      ConflictError
    );
    expect(mockUserFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { username: { equals: 'ALEX', mode: 'insensitive' } },
      })
    );
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('allows changing the case of your own username', async () => {
    mockUserFindFirst.mockResolvedValue({ id: 'user-1' });
    mockUserUpdate.mockResolvedValue(dbUser({ username: 'Alex' }));
    const service = new AuthService(tokens);

    const result = await service.updateProfile('user-1', { username: 'Alex' });
    expect(result.username).toBe('Alex');
    expect(mockUserUpdate).toHaveBeenCalled();
  });

  it('stores an empty display name as null', async () => {
    const service = new AuthService(tokens);
    await service.updateProfile('user-1', { displayName: '   ' });

    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ displayName: null }) })
    );
  });

  it('merges settings instead of replacing them', async () => {
    const service = new AuthService(tokens);
    await service.updateProfile('user-1', { settings: { bio: 'new bio' } });

    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ settings: { theme: 'dark', bio: 'new bio' } }),
      })
    );
  });

  it('does not write fields that were not supplied', async () => {
    const service = new AuthService(tokens);
    await service.updateProfile('user-1', {});

    const data = mockUserUpdate.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).not.toHaveProperty('username');
    expect(data).not.toHaveProperty('displayName');
    expect(data).not.toHaveProperty('avatarUrl');
    expect(data).not.toHaveProperty('settings');
  });

  it('maps a unique-constraint race to a conflict', async () => {
    mockUserUpdate.mockRejectedValue({ code: 'P2002' });
    const service = new AuthService(tokens);

    await expect(service.updateProfile('user-1', { username: 'taken' })).rejects.toBeInstanceOf(
      ConflictError
    );
  });

  it('rejects a missing user', async () => {
    mockUserFindUnique.mockResolvedValue(null);
    const service = new AuthService(tokens);

    await expect(service.updateProfile('gone', { username: 'newname' })).rejects.toThrow(
      'User not found'
    );
  });
});
