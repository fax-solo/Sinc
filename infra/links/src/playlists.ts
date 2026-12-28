/**
 * Shared playlists. Anyone may create one; the phone that did gets a key, and
 * only that key can change or remove it. Only names and song details are kept.
 */
import type { Account } from './accounts';
import {
  ApiError,
  addressOf,
  byteLength,
  json,
  randomHex,
  randomLetters,
  readJson,
  reserveSpace,
  sameDigest,
  sha256,
  takeLimit,
  text,
  type Env,
} from './util';

const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 500_000;
export const MAX_TRACKS = 500;

export interface SharedPlaylist {
  name: string;
  description?: string;
  by?: string;
  cover?: string;
  tracks: SharedTrack[];
}

export interface SharedTrack {
  id: string;
  title: string;
  artists: string[];
  album?: string;
  durationMs: number;
  artwork?: string;
  isrc?: string;
  explicit?: boolean;
}

/** Picture hosts of the music catalogs. Others could track who opens a link. */
const PICTURE_HOSTS =
  /(^|\.)(dzcdn\.net|mzstatic\.com|ytimg\.com|ggpht\.com|googleusercontent\.com|scdn\.co)$/;

export function catalogPicture(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 600) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && PICTURE_HOSTS.test(url.hostname) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function readTrack(value: unknown): SharedTrack | null {
  const raw = (value ?? {}) as Record<string, unknown>;
  const id = text(raw.id, 120);
  const title = text(raw.title, 200);
  const artists = (Array.isArray(raw.artists) ? raw.artists : [])
    .slice(0, 8)
    .map((name) => text(name, 120))
    .filter(Boolean);
  if (!id || !title || artists.length === 0) return null;
  const duration = Number(raw.durationMs);
  return {
    id,
    title,
    artists,
    album: text(raw.album, 200) || undefined,
    durationMs: Number.isFinite(duration) ? Math.min(Math.max(Math.round(duration), 0), 36e6) : 0,
    artwork: catalogPicture(raw.artwork),
    isrc: /^[A-Z0-9]{12}$/.test(String(raw.isrc)) ? String(raw.isrc) : undefined,
    explicit: raw.explicit === true || undefined,
  };
}

async function readPlaylist(
  request: Request
): Promise<{ list: SharedPlaylist; installId: string }> {
  const body = await readJson(request, MAX_BYTES);
  const tracks = (Array.isArray(body.tracks) ? body.tracks : [])
    .slice(0, MAX_TRACKS)
    .map(readTrack)
    .filter((track): track is SharedTrack => track !== null);
  const name = text(body.name, 80);
  if (!name || tracks.length === 0) {
    throw new ApiError(400, 'empty', 'Add songs before sharing.');
  }
  return {
    list: {
      name,
      description: text(body.description, 300) || undefined,
      by: text(body.by, 40) || undefined,
      cover: catalogPicture(body.cover) ?? tracks.find((track) => track.artwork)?.artwork,
      tracks,
    },
    installId: text(body.installId, 128),
  };
}

export async function createLink(
  request: Request,
  env: Env,
  account: Account | null
): Promise<Response> {
  await takeLimit(env.DB, `share:${addressOf(request)}`, 60, DAY);
  await takeLimit(env.DB, 'share:all', 5000, DAY);
  const { list, installId } = await readPlaylist(request);
  const stored = JSON.stringify(list);
  await reserveSpace(request, env, byteLength(stored));
  const id = randomLetters(10);
  const key = randomHex(24);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO links (id, key_hash, account_id, install_id, name, track_count, body, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      await sha256(key),
      account?.id ?? null,
      installId || null,
      list.name,
      list.tracks.length,
      stored,
      now,
      now
    )
    .run();
  return json({ id, key }, 201);
}

export async function findLink(env: Env, id: string): Promise<SharedPlaylist | null> {
  if (!/^[A-Z0-9]{10}$/.test(id)) return null;
  const row = await env.DB.prepare(
    `SELECT l.body FROM links l LEFT JOIN accounts a ON a.id = l.account_id
     WHERE l.id = ? AND COALESCE(a.blocked, 0) = 0`
  )
    .bind(id)
    .first<{ body: string }>();
  return row ? (JSON.parse(row.body) as SharedPlaylist) : null;
}

export async function handleLink(request: Request, env: Env, id: string): Promise<Response> {
  const gone = new ApiError(404, 'not_found', 'This playlist is no longer shared.');
  if (request.method === 'GET') {
    const list = await findLink(env, id);
    if (!list) throw gone;
    return json(list);
  }
  if (request.method !== 'PUT' && request.method !== 'DELETE') {
    throw new ApiError(405, 'invalid', 'Not allowed.');
  }
  const row = await env.DB.prepare('SELECT key_hash FROM links WHERE id = ?')
    .bind(id)
    .first<{ key_hash: string }>();
  if (!row) throw gone;
  if (!sameDigest(await sha256(request.headers.get('x-link-key') ?? ''), row.key_hash)) {
    throw new ApiError(403, 'not_owner', 'Only the phone that shared this can change it.');
  }
  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM links WHERE id = ?').bind(id).run();
    return json({ ok: true });
  }
  await takeLimit(env.DB, `share:${addressOf(request)}`, 60, DAY);
  const { list } = await readPlaylist(request);
  const stored = JSON.stringify(list);
  await reserveSpace(request, env, byteLength(stored));
  await env.DB.prepare(
    'UPDATE links SET name = ?, track_count = ?, body = ?, updated_at = ? WHERE id = ?'
  )
    .bind(list.name, list.tracks.length, stored, Date.now(), id)
    .run();
  return json({ ok: true });
}
