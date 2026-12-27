/** Who is signed in on this phone. Everything else in Sinc works without it. */
import { create } from 'zustand';
import { storage, STORAGE_KEYS } from '../../utils/storage';

export interface AccountSession {
  id: string;
  username: string;
  token: string;
  /** Confirmed address for password codes. */
  email: string | null;
  /** May open the dashboard. The server decides again on every use. */
  admin?: boolean;
}

interface AccountState {
  id: string | null;
  username: string | null;
  token: string | null;
  email: string | null;
  admin: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  /** Why the last sync did not finish, or why the account was signed out. */
  notice: string | null;
}

const signedOut = { id: null, username: null, token: null, email: null, admin: false };
const stored = storage.getObject<AccountSession>(STORAGE_KEYS.ACCOUNT);

export const useAccountStore = create<AccountState>()(() => ({
  ...signedOut,
  ...(stored?.token ? stored : null),
  syncing: false,
  lastSyncAt: storage.getObject<number>(STORAGE_KEYS.ACCOUNT_SYNCED_AT),
  notice: null,
}));

export function setSession(session: AccountSession | null, notice: string | null = null): void {
  if (session) storage.setObject(STORAGE_KEYS.ACCOUNT, session);
  else storage.remove(STORAGE_KEYS.ACCOUNT);
  useAccountStore.setState({ ...signedOut, ...session, notice });
}

export function setSyncedAt(at: number | null): void {
  storage.setObject(STORAGE_KEYS.ACCOUNT_SYNCED_AT, at);
  useAccountStore.setState({ lastSyncAt: at });
}
