/**
 * What an account saves, one document per thing. The Worker never looks inside:
 * the app merges, this side only refuses to overwrite a version the phone has
 * not seen (409), so one phone cannot undo another.
 */
import type { Account } from './accounts';
import { ApiError, json, readText, type Env } from './util';

const KEY = /^(profile|avatar|likes|follows|playlist:[A-Za-z0-9_-]{1,80})$/;
export const MAX_DOC_BYTES = 1_500_000;
const MAX_DOCS = 500;
const MAX_ACCOUNT_BYTES = 10_000_000;

export async function listDocs(env: Env, account: Account): Promise<Response> {
  const rows = await env.DB.prepare(
    'SELECT key, rev, body IS NULL AS deleted FROM docs WHERE account_id = ?'
  )
    .bind(account.id)
    .all<{ key: string; rev: number; deleted: number }>();
  return json({
    docs: (rows.results ?? []).map((row) => ({ ...row, deleted: row.deleted === 1 })),
  });
}

function baseRev(request: Request): number {
  const rev = Number(request.headers.get('x-base-rev'));
  if (!Number.isInteger(rev) || rev < 0) {
    throw new ApiError(400, 'invalid', 'The request could not be read.');
  }
  return rev;
}

const conflict = () => new ApiError(409, 'conflict', 'Another phone saved this first.');

async function save(env: Env, account: Account, key: string, base: number, body: string | null) {
  const bytes = body === null ? 0 : new TextEncoder().encode(body).length;
  const now = Date.now();
  const row =
    base === 0
      ? await env.DB.prepare(
          `INSERT INTO docs (account_id, key, rev, body, bytes, updated_at)
           VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING rev`
        )
          .bind(account.id, key, body, bytes, now)
          .first<{ rev: number }>()
      : await env.DB.prepare(
          `UPDATE docs SET rev = rev + 1, body = ?, bytes = ?, updated_at = ?
           WHERE account_id = ? AND key = ? AND rev = ? RETURNING rev`
        )
          .bind(body, bytes, now, account.id, key, base)
          .first<{ rev: number }>();
  if (!row) throw conflict();
  return json({ rev: row.rev });
}

export async function handleDoc(
  request: Request,
  env: Env,
  account: Account,
  key: string
): Promise<Response> {
  if (!KEY.test(key)) throw new ApiError(404, 'not_found', 'Not found.');
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT rev, body FROM docs WHERE account_id = ? AND key = ?')
      .bind(account.id, key)
      .first<{ rev: number; body: string | null }>();
    if (!row || row.body === null) throw new ApiError(404, 'not_found', 'Not found.');
    return json(row);
  }
  if (request.method === 'DELETE') return save(env, account, key, baseRev(request), null);
  if (request.method !== 'PUT') throw new ApiError(405, 'invalid', 'Not allowed.');

  const base = baseRev(request);
  const body = await readText(request, MAX_DOC_BYTES);
  const used = await env.DB.prepare(
    `SELECT COUNT(*) AS docs, COALESCE(SUM(bytes), 0) AS bytes FROM docs
     WHERE account_id = ? AND key <> ? AND body IS NOT NULL`
  )
    .bind(account.id, key)
    .first<{ docs: number; bytes: number }>();
  if ((used?.docs ?? 0) >= MAX_DOCS || (used?.bytes ?? 0) + body.length > MAX_ACCOUNT_BYTES) {
    throw new ApiError(413, 'account_full', 'Your account is full.');
  }
  return save(env, account, key, base, body);
}
