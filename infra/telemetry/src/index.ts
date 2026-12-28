/**
 * Sinc install diagnostics endpoint.
 *
 * Cloudflare Worker + D1: no VPS, free tier. Every online install reports here;
 * the app tells people so in a notice and in Settings.
 *
 * Routes:
 *   POST /events            app sync (install id, username, version, events)
 *   GET  /status            blocklist verdict for one install id
 *   GET  /admin             dashboard page (its data needs a signed-in session)
 *   POST /admin/login       exchange ADMIN_TOKEN for a session cookie
 *   POST /admin/ticket      exchange a one-time ticket from an admin's app
 *   POST /admin/logout
 *   GET  /admin/installs    list installs (session)
 *   GET  /admin/install     one install with its last events (session)
 *   GET  /admin/stats       totals and charts (session)
 *   POST /admin/block       block/unblock one install (session)
 *   GET  /admin/online      accounts and shared playlists (session)
 *   GET  /admin/link        songs of one shared playlist (session)
 *   POST /admin/account/block, /admin/account/delete, /admin/link/delete (session)
 *   GET  /health
 *
 * "session" is the cookie of the page, or the account of an admin's app.
 */
import { addressOf, ApiError, readJson, takeLimit } from '../../links/src/util';
import { hasAppSession, hasSession, redeemTicket, signedOutCookie, signIn } from './adminSession';
import type { D1Database, D1PreparedStatement } from './d1';
import { DASHBOARD_HTML } from './dashboard';
import {
  blockAccount,
  deleteAccount,
  deleteLink,
  isAdminAccount,
  listOnline,
  readLink,
} from './online';
import { listInstalls, readInstall, readStats, timeZoneOf } from './stats';

export interface Env {
  DB: D1Database;
  /** Accounts and shared playlists; without it the dashboard only shows installs. */
  ONLINE?: D1Database;
  ADMIN_TOKEN?: string;
}

const MAX_EVENTS = 50;
/** Fifty events are about 6 KB; everything else is smaller. */
const MAX_BODY_BYTES = 32_768;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Nobody signs in here, so anyone could send made-up phones. Counted in things
 * stored: the free database takes 100,000 writes a day, shared with accounts,
 * and one event is up to four of them. A phone usually sends two things a day.
 */
const DAILY_PER_ADDRESS = 600;
const DAILY_IN_ALL = 8000;
const EVENT_KINDS = new Set(['install', 'open', 'update']);

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/** Null when it is not an object, or too big. */
function readBody(request: Request): Promise<Record<string, unknown> | null> {
  return readJson(request, MAX_BODY_BYTES).catch(() => null);
}

/** Trims and bounds an optional string; empty becomes null. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Other sites can neither read the dashboard nor act through it. */
function sameOrigin(request: Request, url: URL): boolean {
  return request.headers.get('origin') === url.origin;
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  const attempt = text(body?.token, 512) ?? '';
  const result = await signIn(request, env.DB, env.ADMIN_TOKEN, attempt);
  if (!result.ok) {
    return json(
      { error: result.status === 429 ? 'Too many tries. Wait 15 minutes.' : 'Wrong token' },
      result.status
    );
  }
  const response = json({ ok: true });
  response.headers.set('set-cookie', result.cookie);
  return response;
}

async function handleTicket(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  const ticket = text(body?.ticket, 64) ?? '';
  const cookie = env.ONLINE && (await redeemTicket(env.ONLINE, env.ADMIN_TOKEN, ticket));
  if (!cookie) return json({ error: 'That link has expired. Open it from Sinc again.' }, 401);
  const response = json({ ok: true });
  response.headers.set('set-cookie', cookie);
  return response;
}

function handleLogout(): Response {
  const response = json({ ok: true });
  response.headers.set('set-cookie', signedOutCookie);
  return response;
}

function dashboard(): Response {
  const nonce = crypto.randomUUID();
  return new Response(DASHBOARD_HTML.replaceAll('__NONCE__', nonce), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy':
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
        "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex',
    },
  });
}

async function handleAdmin(request: Request, url: URL, env: Env): Promise<Response> {
  const route = `${request.method} ${url.pathname}`;
  if (route === 'GET /admin') return dashboard();
  const fromApp = await hasAppSession(request, env.ONLINE);
  if (request.method === 'POST' && !fromApp && !sameOrigin(request, url)) {
    return json({ error: 'Forbidden' }, 403);
  }
  if (route === 'POST /admin/login') return handleLogin(request, env);
  if (route === 'POST /admin/ticket') return handleTicket(request, env);
  if (route === 'POST /admin/logout') return handleLogout();
  if (!fromApp && !(await hasSession(request, env.ADMIN_TOKEN, env.ONLINE)))
    return json({ error: 'Unauthorized' }, 401);
  if (route === 'GET /admin/installs') return json({ installs: await listInstalls(env.DB) });
  if (route === 'GET /admin/install') {
    const id = text(url.searchParams.get('id'), 128);
    return id
      ? json(await readInstall(env.DB, env.ONLINE, id))
      : json({ error: 'invalid id' }, 400);
  }
  if (route === 'GET /admin/stats') {
    await env.DB.prepare('DELETE FROM limits WHERE since < ?')
      .bind(Date.now() - 2 * DAY_MS)
      .run();
    return json(await readStats(env.DB, timeZoneOf(url.searchParams.get('tz'))));
  }
  if (route === 'POST /admin/block') return handleBlock(request, env);
  if (env.ONLINE) return handleOnline(request, url, route, env.ONLINE, env.DB);
  return json({ error: 'Not found' }, 404);
}

async function handleOnline(
  request: Request,
  url: URL,
  route: string,
  online: D1Database,
  installs: D1Database
): Promise<Response> {
  if (route === 'GET /admin/online') {
    return json(await listOnline(online, timeZoneOf(url.searchParams.get('tz'))));
  }
  if (route === 'GET /admin/link') {
    const link = await readLink(online, text(url.searchParams.get('id'), 64) ?? '');
    return link ? json(link) : json({ error: 'This link is gone.' }, 404);
  }
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const body = await readBody(request);
  const id = text(body?.id, 64);
  if (!id) return json({ error: 'invalid id' }, 400);
  if (route.startsWith('POST /admin/account/') && (await isAdminAccount(online, id))) {
    return json({ error: 'An admin account cannot be blocked or deleted here.' }, 409);
  }
  if (route === 'POST /admin/account/block') {
    const blocked = body?.blocked === true;
    await blockAccount(online, installs, id, blocked, blocked ? text(body?.reason, 200) : null);
  } else if (route === 'POST /admin/account/delete') await deleteAccount(online, installs, id);
  else if (route === 'POST /admin/link/delete') await deleteLink(online, id);
  else return json({ error: 'Not found' }, 404);
  return json({ ok: true });
}

async function handleEvents(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  if (!body) return json({ error: 'invalid JSON' }, 400);
  const installId = text(body.installId, 128);
  if (!installId || installId.length < 8) return json({ error: 'invalid installId' }, 400);

  const username = text(body.username, 64);
  const appVersion = text(body.appVersion, 32);
  const rawEvents = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS) : [];
  const now = Date.now();
  const cost = 1 + rawEvents.length;
  // Refused phones keep their events and try again later.
  await takeLimit(env.DB, `events:${addressOf(request)}`, DAILY_PER_ADDRESS, DAY_MS, cost);
  await takeLimit(env.DB, 'events:all', DAILY_IN_ALL, DAY_MS, cost);

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO installs (install_id, username, app_version, first_seen, last_seen, blocked, block_reason)
       VALUES (?, ?, ?, ?, ?, 0, NULL)
       ON CONFLICT(install_id) DO UPDATE SET
         username = COALESCE(excluded.username, installs.username),
         app_version = COALESCE(excluded.app_version, installs.app_version),
         last_seen = excluded.last_seen`
    ).bind(installId, username, appVersion, now, now),
  ];

  // Sent since 0.5.8. A separate table, so older databases only gain something.
  const device = (body.device ?? {}) as Record<string, unknown>;
  const model = text(device.model, 64);
  const system = text(device.os, 16);
  if (model || system) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO devices (install_id, model, os_version) VALUES (?, ?, ?)
         ON CONFLICT(install_id) DO UPDATE SET
           model = excluded.model, os_version = excluded.os_version`
      ).bind(installId, model, system)
    );
  }

  for (const raw of rawEvents) {
    const event = (raw ?? {}) as Record<string, unknown>;
    const id = text(event.id, 64);
    const kind = text(event.kind, 16);
    if (!id || !kind || !EVENT_KINDS.has(kind)) continue;
    const at =
      typeof event.at === 'number' && Number.isFinite(event.at) ? Math.round(event.at) : now;
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO events (id, install_id, kind, app_version, at, received_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(id, installId, kind, text(event.appVersion, 32), at, now)
    );
  }

  await env.DB.batch(statements);
  return json({ ok: true });
}

async function handleStatus(url: URL, env: Env): Promise<Response> {
  const installId = text(url.searchParams.get('installId'), 128);
  if (!installId) return json({ blocked: false });
  const row = await env.DB.prepare(
    'SELECT blocked, block_reason FROM installs WHERE install_id = ?'
  )
    .bind(installId)
    .first<{ blocked: number; block_reason: string | null }>();
  return json({
    blocked: row?.blocked === 1,
    ...(row?.block_reason ? { reason: row.block_reason } : {}),
  });
}

async function handleBlock(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request);
  const installId = text(body?.installId, 128);
  if (!installId) return json({ error: 'invalid installId' }, 400);
  const blocked = body?.blocked === true;
  const reason = blocked ? text(body?.reason, 200) : null;
  await env.DB.prepare('UPDATE installs SET blocked = ?, block_reason = ? WHERE install_id = ?')
    .bind(blocked ? 1 : 0, reason, installId)
    .run();
  return json({ ok: true });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (request.method === 'POST' && url.pathname === '/events') {
        return await handleEvents(request, env);
      }
      if (request.method === 'GET' && url.pathname === '/status') {
        return await handleStatus(url, env);
      }
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
        return await handleAdmin(request, url, env);
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        return json({ ok: true });
      }
      return json({ error: 'Not found' }, 404);
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message }, error.status);
      // Details stay in the Worker log: they can describe the database.
      console.error(error);
      return json({ error: 'Server error' }, 500);
    }
  },
};
