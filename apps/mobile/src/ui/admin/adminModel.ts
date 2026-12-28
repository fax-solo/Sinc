/** The dashboard's arithmetic and wording, apart from how it looks. */
import type { AdminAccount, AdminPhone, DayCount } from '../../services/online/adminApi';

export const DAY = 86_400_000;

export const many = (count: number, one: string) =>
  `${count.toLocaleString()} ${one}${count === 1 ? '' : 's'}`;

export const percent = (part: number, whole: number) =>
  whole ? `${Math.round((part / whole) * 100)}%` : '–';

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

export function dateOf(time: number | Date): string {
  const date = new Date(time);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export const shortDate = (date: Date) => `${date.getDate()} ${MONTHS[date.getMonth()]}`;

export function momentOf(time: number): string {
  const date = new Date(time);
  return `${shortDate(date)}, ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function ago(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ago`;
  const days = Math.floor(minutes / 1440);
  if (days >= 30) return dateOf(time);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export interface DayPoint {
  date: Date;
  value: number;
}

/** Every day of the range, also the ones the server has nothing for. */
export function lastDays(rows: readonly DayCount[], days: number, now = new Date()): DayPoint[] {
  const counts = new Map(rows.map((row) => [row.day, row.count]));
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1 - index));
    const key = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part) => String(part).padStart(2, '0'))
      .join('-');
    return { date, value: counts.get(key) ?? 0 };
  });
}

/** The top of the scale: a round number whose half is whole too. */
export function chartTop(max: number): number {
  if (max <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 4, 6, 8, 10].find((times) => times * step >= max) ?? 10) * step;
}

export function newestVersion(phones: readonly AdminPhone[]): string | null {
  const parts = (version: string) => version.split('.').map((part) => Number(part) || 0);
  const newer = (a: string, b: string) => {
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < 3; i += 1) {
      const difference = (x[i] ?? 0) - (y[i] ?? 0);
      if (difference !== 0) return difference > 0;
    }
    return false;
  };
  return phones.reduce<string | null>(
    (best, { app_version: version }) =>
      version && (!best || newer(version, best)) ? version : best,
    null
  );
}

export type AdminFilter = 'all' | 'week' | 'new' | 'blocked' | 'admin';

export function passes(item: AdminAccount | AdminPhone, filter: AdminFilter, now = Date.now()) {
  if (filter === 'week') return item.last_seen >= now - 7 * DAY;
  if (filter === 'new') return 'first_seen' in item && item.first_seen >= now - 7 * DAY;
  if (filter === 'blocked') return Boolean(item.blocked);
  if (filter === 'admin') return 'admin' in item && Boolean(item.admin);
  return true;
}

export const phoneText = (phone: AdminPhone) =>
  [
    phone.username,
    phone.app_version,
    phone.model,
    phone.os_version && `android ${phone.os_version}`,
    phone.install_id,
  ]
    .filter(Boolean)
    .join(' ');

/** "android 13" must not find every phone with a 13 in its id. */
export function search<T>(items: readonly T[], query: string, textOf: (item: T) => string): T[] {
  const phrase = query.trim().toLowerCase();
  if (!phrase) return [...items];
  const texts = items.map((item) => textOf(item).toLowerCase());
  const whole = texts.some((text) => text.includes(phrase));
  const words = whole ? [phrase] : phrase.split(/\s+/);
  return items.filter((_, index) => words.every((word) => texts[index]!.includes(word)));
}
