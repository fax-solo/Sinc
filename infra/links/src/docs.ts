/**
 * What an account saves, one document per thing. The Worker never looks inside:
 * the app merges, this side only refuses to overwrite a version the phone has
 * not seen (409), so one phone cannot undo another.
 */
import type { Account } from './accounts';
import { ApiError, byteLength, json, readText, reserveSpace, type Env } from './util';

const KEY = /^(profile|avatar|likes|follows|playlist:[A-Za-z0-9_-]{1,80})$/;
export const MAX_DOC_BYTES = 1_500_000;
const MAX_DOCS = 500;
const MAX_ACCOUNT_BYTES = 10_000_000;
/** With the deleted ones. After that the oldest deletions are forgotten. */
const MAX_ROWS = 2000;
const FORGET_AT_ONCE = 500;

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

async function save(
  env: Env,
  account: Account,
  key: string,
  base: number,
  body: string | null,
  bytes: number
) {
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
  if (request.method === 'DELETE') {
    const seen = baseRev(request);
    // Nobody can have seen something that was never saved.
    if (seen === 0) throw conflict();
    await reserveSpace(request, env, 0);
    return save(env, account, key, seen, null, 0);
  }
  if (request.method !== 'PUT') throw new ApiError(405, 'invalid', 'Not allowed.');

  const base = baseRev(request);
  const body = await readText(request, MAX_DOC_BYTES);
  const bytes = byteLength(body);
  const used = await env.DB.prepare(
    `SELECT COUNT(*) AS rows, COUNT(CASE WHEN key <> ?2 THEN body END) AS docs,
            COALESCE(SUM(CASE WHEN key <> ?2 THEN bytes END), 0) AS others,
            COALESCE(SUM(CASE WHEN key = ?2 THEN bytes END), 0) AS mine
     FROM docs WHERE account_id = ?1`
  )
    .bind(account.id, key)
    .first<{ rows: number; docs: number; others: number; mine: number }>();
  if ((used?.docs ?? 0) >= MAX_DOCS || (used?.others ?? 0) + bytes > MAX_ACCOUNT_BYTES) {
    throw new ApiError(413, 'account_full', 'Your account is full.');
  }
  await reserveSpace(request, env, bytes - (used?.mine ?? 0));
  if ((used?.rows ?? 0) >= MAX_ROWS) await forgetOldDeletions(env, account);
  return save(env, account, key, base, body, bytes);
}

async function forgetOldDeletions(env: Env, account: Account): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM docs WHERE rowid IN (
       SELECT rowid FROM docs WHERE account_id = ? AND body IS NULL ORDER BY updated_at LIMIT ?)`
  )
    .bind(account.id, FORGET_AT_ONCE)
    .run();
}
