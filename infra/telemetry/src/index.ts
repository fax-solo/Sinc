/**
 * Sinc install diagnostics endpoint.
 *
 * Cloudflare Worker + D1: no VPS, free tier. The app is fully offline and
 * only calls this when the user enables "Install diagnostics" AND the app
 * build has a telemetry endpoint configured.
 *
 * Routes:
 *   POST /events            app sync (install id, username, version, events)
 *   GET  /status            blocklist verdict for one install id
 *   GET  /admin             dashboard page (data calls need the admin token)
 *   GET  /admin/installs    list installs (Bearer ADMIN_TOKEN)
 *   POST /admin/block      block/unblock one install (Bearer ADMIN_TOKEN)
 *   GET  /health
 */
import { DASHBOARD_HTML } from './dashboard';

interface D1Result<T> {
  results?: T[];
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run(): Promise<unknown>;
  all<T = unknown>(): Promise<D1Result<T>>;
  first<T = unknown>(): Promise<T | null>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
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

function authorized(request: Request, env: Env): boolean {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get('authorization') ?? '';
  return header === `Bearer ${env.ADMIN_TOKEN}`;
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

async function handleInstalls(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ error: 'Unauthorized' }, 401);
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

async function handleStats(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ error: 'Unauthorized' }, 401);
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
  if (!authorized(request, env)) return json({ error: 'Unauthorized' }, 401);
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
      if (request.method === 'GET' && url.pathname === '/admin') {
        return new Response(DASHBOARD_HTML, {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      if (request.method === 'GET' && url.pathname === '/admin/installs') {
        return await handleInstalls(request, env);
      }
      if (request.method === 'GET' && url.pathname === '/admin/stats') {
        return await handleStats(request, env);
      }
      if (request.method === 'POST' && url.pathname === '/admin/block') {
        return await handleBlock(request, env);
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        return json({ ok: true });
      }
      return json({ error: 'Not found' }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Server error';
      return json({ error: message }, 500);
    }
  },
};
