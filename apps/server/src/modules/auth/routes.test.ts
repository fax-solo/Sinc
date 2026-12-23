import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { prisma } from '../../lib/prisma.js';

const app = await buildApp();
const suffix = randomUUID().slice(0, 8);
const email = `test-${suffix}@sinc.dev`;
const username = `test_${suffix}`;
const password = 'correct-horse-battery';

const registerBody = { email, username, password, displayName: 'Test User' };

afterAll(async () => {
  // The profile test creates a second account to prove username conflicts.
  await prisma.user
    .deleteMany({ where: { email: { in: [email, `other-${suffix}@sinc.dev`] } } })
    .catch(() => undefined);
  await app.close();
});

describe('auth module', () => {
  it('registers a user and returns tokens', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: registerBody,
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.email).toBe(email);
    expect(body.user.username).toBe(username);
    expect(body.tokens.accessToken).toBeTruthy();
    expect(body.tokens.refreshToken).toBeTruthy();
    expect(body.tokens.expiresIn).toBeGreaterThan(0);
  });

  it('rejects a duplicate registration', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: registerBody,
    });
    expect(res.statusCode).toBe(409);
  });

  it('rejects a login with a wrong password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: 'wrong-password' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('logs in and hits /auth/me with the access token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    expect(login.statusCode).toBe(200);
    const { tokens } = login.json();

    const me = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().email).toBe(email);
  });

  it('blocks /auth/me without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('rejects an access token whose session has expired', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    const { tokens } = login.json();
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) throw new Error('test user missing');

    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const me = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    });
    expect(me.statusCode).toBe(401);
  });

  it('refreshes tokens and rejects the rotated refresh token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    const { tokens } = login.json();

    const refresh = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: tokens.refreshToken },
    });
    expect(refresh.statusCode).toBe(200);
    const rotated = refresh.json().tokens.refreshToken;
    expect(rotated).not.toBe(tokens.refreshToken);

    const reuse = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: tokens.refreshToken },
    });
    expect(reuse.statusCode).toBe(401);
  });

  it('logs out and then rejects the refresh token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    const { tokens } = login.json();

    const logout = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      payload: { refreshToken: tokens.refreshToken },
    });
    expect(logout.statusCode).toBe(200);

    const refresh = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: tokens.refreshToken },
    });
    expect(refresh.statusCode).toBe(401);
  });

  it('updates your own profile and ignores a client-supplied user id', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    const { tokens } = login.json();

    const res = await app.inject({
      method: 'PATCH',
      url: '/auth/me',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      payload: {
        userId: 'attacker-controlled-id',
        username: `me_${suffix}`,
        displayName: 'Updated Name',
        settings: { bio: 'Hello from the test', accentColor: '#1ED760' },
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.id).not.toBe('attacker-controlled-id');
    expect(body.username).toBe(`me_${suffix}`);
    expect(body.displayName).toBe('Updated Name');
    expect(body.settings.bio).toBe('Hello from the test');
  });

  it('rejects a malformed profile update', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    const { tokens } = login.json();

    const res = await app.inject({
      method: 'PATCH',
      url: '/auth/me',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      payload: { username: 'not a valid handle!' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects taking another account username, ignoring case', async () => {
    const otherEmail = `other-${suffix}@sinc.dev`;
    const otherUsername = `other_${suffix}`;
    const registerOther = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: otherEmail, username: otherUsername, password },
    });
    expect(registerOther.statusCode).toBe(201);

    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    const { tokens } = login.json();

    const res = await app.inject({
      method: 'PATCH',
      url: '/auth/me',
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      payload: { username: otherUsername.toUpperCase() },
    });
    expect(res.statusCode).toBe(409);

    await prisma.user.deleteMany({ where: { email: otherEmail } });
  });

  it('rejects registration with a case-variant of an existing username', async () => {
    const baseUsername = `case_${suffix}`;
    const firstEmail = `case-a-${suffix}@sinc.dev`;
    const variantEmail = `case-b-${suffix}@sinc.dev`;

    const first = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: firstEmail, username: baseUsername, password },
    });
    expect(first.statusCode).toBe(201);

    const variant = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: variantEmail, username: baseUsername.toUpperCase(), password },
    });
    expect(variant.statusCode).toBe(409);

    await prisma.user.deleteMany({ where: { email: { in: [firstEmail, variantEmail] } } });
  });

  it('rejects profile updates without a valid token', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/auth/me',
      headers: { authorization: 'Bearer not-a-real-token' },
      payload: { displayName: 'Nope' },
    });
    expect(res.statusCode).toBe(401);
  });
});
