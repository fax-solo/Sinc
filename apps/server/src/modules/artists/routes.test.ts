import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { prisma } from '../../lib/prisma.js';

const app = await buildApp();
const suffix = randomUUID().slice(0, 8);
const email = `artist-routes-${suffix}@sinc.dev`;
const password = 'correct-horse-battery';
const artistId = `deezer:test-${suffix}`;

let token = '';

function auth(): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function artistUrl(path = ''): string {
  return `/artists/${encodeURIComponent(artistId)}${path}`;
}

describe('artist routes', () => {
  beforeAll(async () => {
    const registered = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email, username: `artist_${suffix}`, password, displayName: 'Artist Tester' },
    });
    expect(registered.statusCode).toBe(201);

    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });
    expect(login.statusCode).toBe(200);
    token = login.json().tokens.accessToken as string;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email } }).catch(() => undefined);
    await app.close();
  });

  it('serves public Sinc-native statistics with cache headers', async () => {
    const res = await app.inject({ method: 'GET', url: artistUrl('/statistics') });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.artistId).toBe(artistId);
    expect(body.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'followers', source: 'sinc' }),
        expect.objectContaining({
          type: 'monthly_listeners',
          source: 'sinc',
          period: 'monthly',
        }),
      ])
    );
    expect(res.headers['cache-control']).toContain('max-age=60');
  });

  it('requires authentication to follow or read follow state', async () => {
    const follow = await app.inject({
      method: 'POST',
      url: artistUrl('/follow'),
      payload: { artistName: 'Test Artist' },
    });
    expect(follow.statusCode).toBe(401);

    const state = await app.inject({ method: 'GET', url: artistUrl('/follow-state') });
    expect(state.statusCode).toBe(401);

    const unfollow = await app.inject({ method: 'DELETE', url: artistUrl('/follow') });
    expect(unfollow.statusCode).toBe(401);
  });

  it('follows idempotently, lists privacy-safe followers and unfollows', async () => {
    const first = await app.inject({
      method: 'POST',
      url: artistUrl('/follow'),
      headers: auth(),
      payload: { artistName: 'Test Artist' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ following: true, followerCount: 1 });

    const duplicate = await app.inject({
      method: 'POST',
      url: artistUrl('/follow'),
      headers: auth(),
      payload: { artistName: 'Test Artist' },
    });
    expect(duplicate.json()).toMatchObject({ following: true, followerCount: 1 });

    const state = await app.inject({
      method: 'GET',
      url: artistUrl('/follow-state'),
      headers: auth(),
    });
    expect(state.json()).toMatchObject({ following: true, followerCount: 1 });
    expect(state.headers['cache-control']).toContain('no-store');

    const followers = await app.inject({
      method: 'GET',
      url: artistUrl('/followers?page=1&limit=1'),
    });
    expect(followers.statusCode).toBe(200);
    const list = followers.json();
    expect(list.meta).toMatchObject({ page: 1, limit: 1, total: 1, totalPages: 1 });
    expect(list.data[0]).toMatchObject({ username: `artist_${suffix}` });
    expect(JSON.stringify(list.data)).not.toContain(email);

    const stats = await app.inject({ method: 'GET', url: artistUrl('/statistics') });
    const followersMetric = stats
      .json()
      .metrics.find((metric: { type: string }) => metric.type === 'followers');
    expect(followersMetric.value).toBe(1);

    const removed = await app.inject({
      method: 'DELETE',
      url: artistUrl('/follow'),
      headers: auth(),
    });
    expect(removed.json()).toMatchObject({ following: false, followerCount: 0 });
  });

  it('validates artist ids and pagination', async () => {
    const controlChar = await app.inject({
      method: 'GET',
      url: `/artists/${encodeURIComponent('bad\u0000id')}/statistics`,
    });
    expect(controlChar.statusCode).toBe(400);

    // Fastify rejects over-long path params before the handler (414).
    const longId = await app.inject({
      method: 'GET',
      url: `/artists/${'x'.repeat(201)}/statistics`,
    });
    expect(longId.statusCode).toBe(414);

    const badLimit = await app.inject({
      method: 'GET',
      url: artistUrl('/followers?limit=51'),
    });
    expect(badLimit.statusCode).toBe(400);

    const badPage = await app.inject({
      method: 'GET',
      url: artistUrl('/followers?page=0'),
    });
    expect(badPage.statusCode).toBe(400);
  });

  it('rejects malformed follow bodies', async () => {
    const res = await app.inject({
      method: 'POST',
      url: artistUrl('/follow'),
      headers: auth(),
      payload: { artistName: 'x'.repeat(201) },
    });
    expect(res.statusCode).toBe(400);
  });
});
