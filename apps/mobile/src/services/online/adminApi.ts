/**
 * What an admin sees and can do: the dashboard of infra/telemetry. The server
 * checks the account on every request; nothing here is kept on the phone.
 */
import { config } from '../../app/config';
import { useAccountStore } from './accountStore';
import { OnlineError } from './onlineApi';

const TIMEOUT_MS = 20_000;

export interface DayCount {
  day: string;
  count: number;
}

export interface LabelCount {
  label: string;
  count: number;
}

export interface AdminStats {
  totals: {
    installs: number;
    blocked: number;
    activeDay: number;
    active: number;
    activeMonth: number;
    newWeek: number;
    newWeekBefore: number;
    older: number;
    returned: number;
  };
  installsByDay: DayCount[];
  activeByDay: DayCount[];
  versions: LabelCount[];
  kinds: LabelCount[];
  models: LabelCount[];
  systems: LabelCount[];
  recent: Array<{
    kind: string;
    at: number;
    app_version: string | null;
    install_id: string;
    username: string | null;
  }>;
}

export interface AdminPhone {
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

export interface AdminAccount {
  id: string;
  username: string;
  has_email: number;
  created_at: number;
  last_seen: number;
  blocked: number;
  block_reason: string | null;
  bytes: number;
  playlists: number;
  phones: number;
  links: number;
  admin: number;
}

export interface AdminLink {
  id: string;
  name: string;
  track_count: number;
  username: string | null;
  updated_at: number;
}

export interface AdminOnline {
  accounts: AdminAccount[];
  links: AdminLink[];
  totals: { accounts: number; newWeek: number; active: number; links: number; bytes: number };
  accountsByDay: DayCount[];
}

export interface AdminData {
  stats: AdminStats;
  phones: AdminPhone[];
  online: AdminOnline;
}

export interface PhoneHistory {
  events: Array<{ kind: string; at: number; app_version: string | null }>;
  opens: number;
  accounts: string[];
}

export interface LinkSongs {
  description: string;
  songs: Array<{ title: string; artist: string }>;
}

async function admin<T>(path: string, body?: unknown): Promise<T> {
  const { token } = useAccountStore.getState();
  if (!token) throw new OnlineError('signed_out', 'Sign in again.');
  if (!config.adminEndpoint) {
    throw new OnlineError('offline', 'The dashboard is off in this build.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${config.adminEndpoint}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? null : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const answer = (await response.json().catch(() => null)) as (T & { error?: unknown }) | null;
    if (response.ok && answer) return answer;
    if (response.status === 401 || response.status === 403) {
      throw new OnlineError('not_admin', 'The server does not accept this account as an admin.');
    }
    throw new OnlineError(
      'server',
      typeof answer?.error === 'string' ? answer.error : 'The dashboard is having trouble.'
    );
  } catch (error) {
    if (error instanceof OnlineError) throw error;
    throw new OnlineError('offline', 'No connection. Check your internet and try again.');
  } finally {
    clearTimeout(timer);
  }
}

export async function loadAdmin(): Promise<AdminData> {
  // Days start at midnight here, not in London.
  const zone = `?tz=${-new Date().getTimezoneOffset()}`;
  const [stats, { installs }, online] = await Promise.all([
    admin<AdminStats>(`stats${zone}`),
    admin<{ installs: AdminPhone[] }>('installs'),
    admin<AdminOnline>(`online${zone}`),
  ]);
  return { stats, phones: installs, online };
}

export const loadPhone = (id: string) =>
  admin<PhoneHistory>(`install?id=${encodeURIComponent(id)}`);

export const loadLink = (id: string) => admin<LinkSongs>(`link?id=${encodeURIComponent(id)}`);

export const blockPhone = (installId: string, blocked: boolean, reason?: string) =>
  admin<unknown>('block', { installId, blocked, reason });

export const blockAccount = (id: string, blocked: boolean, reason?: string) =>
  admin<unknown>('account/block', { id, blocked, reason });

export const removeAccount = (id: string) => admin<unknown>('account/delete', { id });

export const removeLink = (id: string) => admin<unknown>('link/delete', { id });
