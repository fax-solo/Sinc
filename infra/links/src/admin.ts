/**
 * The way from an admin's app into the dashboard page (infra/telemetry), for apps up
 * to 0.5.9. Later ones show the dashboard themselves.
 *
 * Admins are listed in their own table, which no request can change. To anyone
 * else this route answers like one that does not exist.
 */
import type { Account } from './accounts';
import { ApiError, json, randomHex, sha256, type Env } from './util';

const TICKET_LIFETIME = 60_000;

export async function isAdmin(env: Env, accountId: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT 1 AS yes FROM admins WHERE account_id = ?')
    .bind(accountId)
    .first();
  return row !== null;
}

/** A link that opens the dashboard signed in. It works once, for a minute. */
export async function openDashboard(env: Env, account: Account): Promise<Response> {
  if (!env.ADMIN_URL || !(await isAdmin(env, account.id))) {
    throw new ApiError(404, 'not_found', 'Not found.');
  }
  const ticket = randomHex(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM admin_tickets WHERE account_id = ? OR expires < ?').bind(
      account.id,
      now
    ),
    env.DB.prepare(
      'INSERT INTO admin_tickets (ticket_hash, account_id, expires) VALUES (?, ?, ?)'
    ).bind(await sha256(ticket), account.id, now + TICKET_LIFETIME),
  ]);
  // After the #, so it is never part of a request and stays out of logs.
  return json({ url: `${env.ADMIN_URL}#${ticket}` });
}
