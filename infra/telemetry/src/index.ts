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
 *   POST /admin/logout
 *   GET  /admin/installs    list installs (session)
 *   GET  /admin/stats       totals and charts (session)
 *   POST /admin/block       block/unblock one install (session)
 *   GET  /admin/online      accounts and shared playlists (session)
 *   POST /admin/account/block, /admin/account/delete, /admin/link/delete (session)
 *   GET  /health
 */
import { hasSession, signedOutCookie, signIn } from './adminSession';
import type { D1Database, D1PreparedStatement } from './d1';
import { DASHBOARD_HTML } from './dashboard';
import { blockAccount, deleteAccount, deleteLink, listOnline } from './online';

export interface Env {
  DB: D1Database;
  /** Accounts and shared playlists; without it the dashboard only shows installs. */
  ONLINE?: D1Database;
  ADMIN_TOKEN?: string;
}

interface InstallRow {
  install_id: string;
  username: string | null;
  app_version: string | null;
  first_seen: number;
  last_seen: number;
  blocked: number;
  block_reason: string | null;
  event_count: number;
}

const MAX_EVENTS = 50;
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
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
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
  if (request.method === 'POST' && !sameOrigin(request, url)) {
    return json({ error: 'Forbidden' }, 403);
  }
  if (route === 'POST /admin/login') return handleLogin(request, env);
  if (route === 'POST /admin/logout') return handleLogout();
  if (!(await hasSession(request, env.ADMIN_TOKEN))) return json({ error: 'Unauthorized' }, 401);
  if (route === 'GET /admin/installs') return handleInstalls(env);
  if (route === 'GET /admin/stats') return handleStats(env);
  if (route === 'POST /admin/block') return handleBlock(request, env);
  if (env.ONLINE) return handleOnline(request, route, env.ONLINE, env.DB);
  return json({ error: 'Not found' }, 404);
}

async function handleOnline(
  request: Request,
  route: string,
  online: D1Database,
  installs: D1Database
): Promise<Response> {
  if (route === 'GET /admin/online') return json(await listOnline(online));
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const id = text(body?.id, 64);
  if (!id) return json({ error: 'invalid id' }, 400);
  if (route === 'POST /admin/account/block') {
    const blocked = body?.blocked === true;
    await blockAccount(online, installs, id, blocked, blocked ? text(body?.reason, 200) : null);
  } else if (route === 'POST /admin/account/delete') await deleteAccount(online, id);
  else if (route === 'POST /admin/link/delete') await deleteLink(online, id);
  else return json({ error: 'Not found' }, 404);
  return json({ ok: true });
}

async function handleEvents(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return json({ error: 'invalid JSON' }, 400);
  const installId = text(body.installId, 128);
  if (!installId || installId.length < 8) return json({ error: 'invalid installId' }, 400);

  const username = text(body.username, 64);
  const appVersion = text(body.appVersion, 32);
  const rawEvents = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS) : [];
  const now = Date.now();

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

async function handleInstalls(env: Env): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT i.install_id, i.username, i.app_version, i.first_seen, i.last_seen,
            i.blocked, i.block_reason,
            (SELECT COUNT(*) FROM events e WHERE e.install_id = i.install_id) AS event_count
     FROM installs i
     ORDER BY i.last_seen DESC
     LIMIT 500`
  ).all<InstallRow>();
  return json({ installs: rows.results ?? [] });
}

interface DayCountRow {
  day: string;
  count: number;
}

interface DayKindRow {
  day: string;
  kind: string;
  count: number;
}

interface VersionRow {
  version: string;
  count: number;
}

async function handleStats(env: Env): Promise<Response> {
  const now = Date.now();
  const since = now - 30 * 24 * 60 * 60 * 1000;
  const activeSince = now - 7 * 24 * 60 * 60 * 1000;

  const [totals, installsByDay, eventsByDay, versions, kinds] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS installs,
              COALESCE(SUM(CASE WHEN blocked = 1 THEN 1 ELSE 0 END), 0) AS blocked,
              COALESCE(SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END), 0) AS active
       FROM installs`
    )
      .bind(activeSince)
      .first<{ installs: number; blocked: number; active: number }>(),
    env.DB.prepare(
      `SELECT date(first_seen / 1000, 'unixepoch') AS day, COUNT(*) AS count
       FROM installs WHERE first_seen >= ? GROUP BY day ORDER BY day`
    )
      .bind(since)
      .all<DayCountRow>(),
    env.DB.prepare(
      `SELECT date(at / 1000, 'unixepoch') AS day, kind, COUNT(*) AS count
       FROM events WHERE at >= ? GROUP BY day, kind ORDER BY day`
    )
      .bind(since)
      .all<DayKindRow>(),
    env.DB.prepare(
      `SELECT COALESCE(app_version, 'unknown') AS version, COUNT(*) AS count
       FROM installs GROUP BY version ORDER BY count DESC LIMIT 8`
    ).all<VersionRow>(),
    env.DB.prepare(`SELECT kind, COUNT(*) AS count FROM events GROUP BY kind`).all<{
      kind: string;
      count: number;
    }>(),
  ]);

  return json({
    totals: {
      installs: totals?.installs ?? 0,
      blocked: totals?.blocked ?? 0,
      active: totals?.active ?? 0,
    },
    installsByDay: installsByDay.results ?? [],
    eventsByDay: eventsByDay.results ?? [],
    versions: versions.results ?? [],
    kinds: kinds.results ?? [],
  });
}

async function handleBlock(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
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
      // Details stay in the Worker log: they can describe the database.
      console.error(error);
      return json({ error: 'Server error' }, 500);
    }
  },
};
