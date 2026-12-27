/**
 * Accounts and shared playlists in the dashboard. They live in the database of
 * infra/links, bound here as ONLINE. What accounts saved is never shown.
 */
import type { D1Database } from './d1';

export interface AccountRow {
  id: string;
  username: string;
  has_email: number;
  created_at: number;
  last_seen: number;
  blocked: number;
  block_reason: string | null;
  bytes: number;
  playlists: number;
}

export interface LinkRow {
  id: string;
  name: string;
  track_count: number;
  username: string | null;
  install_id: string | null;
  updated_at: number;
}

export async function listOnline(online: D1Database) {
  const [accounts, links] = await Promise.all([
    online
      .prepare(
        `SELECT a.id, a.username, a.email IS NOT NULL AS has_email, a.created_at, a.last_seen,
                a.blocked, a.block_reason, COALESCE(d.bytes, 0) AS bytes,
                COALESCE(d.playlists, 0) AS playlists
         FROM (SELECT * FROM accounts ORDER BY last_seen DESC LIMIT 500) a
         LEFT JOIN (SELECT account_id, SUM(bytes) AS bytes,
                           SUM(key LIKE 'playlist:%' AND body IS NOT NULL) AS playlists
                    FROM docs GROUP BY account_id) d ON d.account_id = a.id
         ORDER BY a.last_seen DESC`
      )
      .all<AccountRow>(),
    online
      .prepare(
        `SELECT l.id, l.name, l.track_count, a.username, l.install_id, l.updated_at
         FROM links l LEFT JOIN accounts a ON a.id = l.account_id
         ORDER BY l.updated_at DESC LIMIT 200`
      )
      .all<LinkRow>(),
  ]);
  return { accounts: accounts.results ?? [], links: links.results ?? [] };
}

/**
 * Also blocks the phones signed in to the account, so a new account does not get
 * around it. Sessions stay: that is how the app learns the reason.
 */
export async function blockAccount(
  online: D1Database,
  installs: D1Database,
  id: string,
  blocked: boolean,
  reason: string | null
): Promise<void> {
  const flag = blocked ? 1 : 0;
  await online
    .prepare('UPDATE accounts SET blocked = ?, block_reason = ? WHERE id = ?')
    .bind(flag, reason, id)
    .run();
  const phones = await online
    .prepare(
      `SELECT DISTINCT install_id FROM sessions
       WHERE account_id = ? AND install_id IS NOT NULL LIMIT 50`
    )
    .bind(id)
    .all<{ install_id: string }>();
  const statements = (phones.results ?? []).map((phone) =>
    installs
      .prepare('UPDATE installs SET blocked = ?, block_reason = ? WHERE install_id = ?')
      .bind(flag, reason, phone.install_id)
  );
  if (statements.length > 0) await installs.batch(statements);
}

export async function deleteAccount(online: D1Database, id: string): Promise<void> {
  await online.batch([
    ...['docs', 'links', 'sessions', 'email_codes'].map((table) =>
      online.prepare(`DELETE FROM ${table} WHERE account_id = ?`).bind(id)
    ),
    online.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
  ]);
}

export async function deleteLink(online: D1Database, id: string): Promise<void> {
  await online.prepare('DELETE FROM links WHERE id = ?').bind(id).run();
}
