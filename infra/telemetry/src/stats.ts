/** What the dashboard shows about installs: totals, days, phones and recent events. */
import type { D1Database } from './d1';

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest range of the charts. */
const CHART_DAYS = 90;

interface Totals {
  installs: number;
  blocked: number;
  activeDay: number;
  active: number;
  activeMonth: number;
  newWeek: number;
  newWeekBefore: number;
  /** Installs older than a week, and how many of those were used this week. */
  older: number;
  returned: number;
}

interface Count {
  label: string;
  count: number;
}

interface Day {
  day: string;
  count: number;
}

export interface InstallRow {
  install_id: string;
  username: string | null;
  app_version: string | null;
  first_seen: number;
  last_seen: number;
  blocked: number;
  block_reason: string | null;
  model: string | null;
  os_version: string | null;
}

/** Minutes the viewer is ahead of UTC, so a day starts at their midnight. */
export function timeZoneOf(value: string | null): number {
  const minutes = Number(value);
  return Number.isInteger(minutes) && Math.abs(minutes) <= 14 * 60 ? minutes : 0;
}

export async function readStats(db: D1Database, zoneMinutes: number, now = Date.now()) {
  const shift = zoneMinutes * 60;
  const since = now - CHART_DAYS * DAY_MS;
  const top = (column: string) =>
    db
      .prepare(
        `SELECT ${column} AS label, COUNT(*) AS count FROM devices
         WHERE ${column} IS NOT NULL GROUP BY label ORDER BY count DESC, label LIMIT 6`
      )
      .all<Count>();

  const [totals, installsByDay, activeByDay, versions, kinds, models, systems, recent] =
    await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS installs,
                  COALESCE(SUM(blocked = 1), 0) AS blocked,
                  COALESCE(SUM(last_seen >= ?1), 0) AS activeDay,
                  COALESCE(SUM(last_seen >= ?2), 0) AS active,
                  COALESCE(SUM(last_seen >= ?3), 0) AS activeMonth,
                  COALESCE(SUM(first_seen >= ?2), 0) AS newWeek,
                  COALESCE(SUM(first_seen >= ?4 AND first_seen < ?2), 0) AS newWeekBefore,
                  COALESCE(SUM(first_seen < ?2), 0) AS older,
                  COALESCE(SUM(first_seen < ?2 AND last_seen >= ?2), 0) AS returned
           FROM installs`
        )
        .bind(now - DAY_MS, now - 7 * DAY_MS, now - 30 * DAY_MS, now - 14 * DAY_MS)
        .first<Totals>(),
      db
        .prepare(
          `SELECT date(first_seen / 1000 + ?, 'unixepoch') AS day, COUNT(*) AS count
           FROM installs WHERE first_seen >= ? GROUP BY day ORDER BY day`
        )
        .bind(shift, since)
        .all<Day>(),
      db
        .prepare(
          `SELECT date(at / 1000 + ?, 'unixepoch') AS day, COUNT(DISTINCT install_id) AS count
           FROM events WHERE at >= ? GROUP BY day ORDER BY day`
        )
        .bind(shift, since)
        .all<Day>(),
      db
        .prepare(
          `SELECT COALESCE(app_version, 'unknown') AS label, COUNT(*) AS count
           FROM installs GROUP BY label ORDER BY count DESC, label DESC LIMIT 6`
        )
        .all<Count>(),
      db
        .prepare('SELECT kind AS label, COUNT(*) AS count FROM events WHERE at >= ? GROUP BY kind')
        .bind(now - 7 * DAY_MS)
        .all<Count>(),
      top('model'),
      top('os_version'),
      // A phone with a wrong clock must not stay on top forever.
      db
        .prepare(
          `SELECT e.kind, e.at, e.app_version, e.install_id, i.username
           FROM events e JOIN installs i ON i.install_id = e.install_id
           WHERE e.at <= ? ORDER BY e.at DESC LIMIT 12`
        )
        .bind(now + DAY_MS)
        .all(),
    ]);

  const none: Totals = {
    installs: 0,
    blocked: 0,
    activeDay: 0,
    active: 0,
    activeMonth: 0,
    newWeek: 0,
    newWeekBefore: 0,
    older: 0,
    returned: 0,
  };
  return {
    totals: totals ?? none,
    installsByDay: installsByDay.results ?? [],
    activeByDay: activeByDay.results ?? [],
    versions: versions.results ?? [],
    kinds: kinds.results ?? [],
    models: models.results ?? [],
    systems: systems.results ?? [],
    recent: recent.results ?? [],
  };
}

export async function listInstalls(db: D1Database): Promise<InstallRow[]> {
  const rows = await db
    .prepare(
      `SELECT i.install_id, i.username, i.app_version, i.first_seen, i.last_seen,
              i.blocked, i.block_reason, d.model, d.os_version
       FROM installs i LEFT JOIN devices d ON d.install_id = i.install_id
       ORDER BY i.last_seen DESC LIMIT 500`
    )
    .all<InstallRow>();
  return rows.results ?? [];
}

/** One phone: what it reported last, and the accounts signed in on it. */
export async function readInstall(db: D1Database, online: D1Database | undefined, id: string) {
  const [events, total, accounts] = await Promise.all([
    db
      .prepare(
        'SELECT kind, at, app_version FROM events WHERE install_id = ? ORDER BY at DESC LIMIT 20'
      )
      .bind(id)
      .all(),
    db
      .prepare(`SELECT COUNT(*) AS opens FROM events WHERE install_id = ? AND kind = 'open'`)
      .bind(id)
      .first<{ opens: number }>(),
    online
      ? online
          .prepare(
            `SELECT DISTINCT a.username FROM sessions s JOIN accounts a ON a.id = s.account_id
             WHERE s.install_id = ? ORDER BY a.username LIMIT 10`
          )
          .bind(id)
          .all<{ username: string }>()
      : null,
  ]);
  return {
    events: events.results ?? [],
    opens: total?.opens ?? 0,
    accounts: (accounts?.results ?? []).map((account) => account.username),
  };
}
