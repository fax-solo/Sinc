/** Creating, entering and leaving an account. Screens call these and show errors. */
import { normalizeUsername, useProfileStore } from '../../features/profile/profileStore';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { useTelemetryStore } from '../telemetry/installLedger';
import { accountKey } from './accountKey';
import { setSession, setSyncedAt, useAccountStore } from './accountStore';
import { syncNow, waitForSync } from './accountSync';
import { onlineJson, OnlineError } from './onlineApi';

interface SignedIn {
  id: string;
  username: string;
  token: string;
  recoveryCode?: string;
}

interface Me {
  email: string | null;
  admin?: boolean;
}

const installId = () => useTelemetryStore.getState().installId;

async function enter(path: string, username: string, password: string, extra: object = {}) {
  const name = normalizeUsername(username);
  const key = await accountKey(name, password);
  const result = await onlineJson<SignedIn>(path, {
    method: 'POST',
    body: { username: name, key, installId: installId(), ...extra },
  });
  const me = await onlineJson<Me>('me', { token: result.token }).catch(() => null);
  setSession({
    id: result.id,
    username: result.username,
    token: result.token,
    email: me?.email ?? null,
    admin: me?.admin === true,
  });
  setSyncedAt(null);
  useProfileStore.getState().updateProfile({ username: result.username });
  void syncNow();
  return result.recoveryCode ?? null;
}

/** Returns the recovery code. It exists nowhere else, so it has to be shown. */
export async function createAccount(username: string, password: string): Promise<string> {
  return (await enter('register', username, password)) ?? '';
}

export async function signIn(username: string, password: string): Promise<void> {
  await enter('login', username, password);
}

/** Returns the new recovery code; the old one stops working. */
export async function recoverWithCode(
  username: string,
  code: string,
  password: string
): Promise<string> {
  return (await enter('recover', username, password, { code })) ?? '';
}

export async function emailAvailable(): Promise<boolean> {
  return onlineJson<{ email: boolean }>('info').then(
    (info) => info.email === true,
    () => false
  );
}

export async function sendResetCode(username: string): Promise<void> {
  await onlineJson('reset/start', {
    method: 'POST',
    body: { username: normalizeUsername(username) },
  });
}

export async function resetWithEmailCode(
  username: string,
  code: string,
  password: string
): Promise<void> {
  await enter('reset/finish', username, password, { code });
}

function session() {
  const { id, username, token, email, admin } = useAccountStore.getState();
  if (!id || !username || !token) throw new OnlineError('signed_out', 'Sign in again.');
  return { id, username, token, email, admin };
}

/** Another phone may have changed the email, and the server may have changed the role. */
export async function refreshAccount(): Promise<void> {
  const { id, username, token } = useAccountStore.getState();
  if (!id || !username || !token) return;
  const me = await onlineJson<Me>('me', { token }).catch(() => null);
  if (me && useAccountStore.getState().token === token) {
    setSession(
      { id, username, token, email: me.email, admin: me.admin === true },
      useAccountStore.getState().notice
    );
  }
}

/** Sends a code to the address. The password is needed to replace one that is set. */
export async function sendEmailCode(email: string, password?: string): Promise<void> {
  const { username, token } = session();
  const key = password ? await accountKey(username, password) : undefined;
  await onlineJson('email', { method: 'POST', token, body: { email: email.trim(), key } });
}

export async function confirmEmailCode(code: string): Promise<void> {
  const current = session();
  const { email } = await onlineJson<{ email: string }>('email/confirm', {
    method: 'POST',
    token: current.token,
    body: { code },
  });
  setSession({ ...current, email });
}

export async function changePassword(current: string, next: string): Promise<void> {
  const active = session();
  // The old session ends with the old password.
  await waitForSync();
  const [key, newKey] = [
    await accountKey(active.username, current),
    await accountKey(active.username, next),
  ];
  const { token } = await onlineJson<{ token: string }>('password', {
    method: 'POST',
    token: active.token,
    body: { key, newKey, installId: installId() },
  });
  setSession({ ...active, token });
}

/** Saves the last changes first. The library stays on this phone. */
export async function signOut(): Promise<void> {
  const { token } = session();
  await syncNow();
  await onlineJson('logout', { method: 'POST', token }).catch(() => undefined);
  setSession(null);
  setSyncedAt(null);
}

/** Ends the sessions of every other phone, for example one that was lost. */
export async function signOutOthers(): Promise<void> {
  await onlineJson('logout/others', { method: 'POST', token: session().token });
}

/** Removes the account and what it saved. The library stays on this phone. */
export async function deleteAccount(password: string): Promise<void> {
  const { username, token } = session();
  await waitForSync();
  const key = await accountKey(username, password);
  await onlineJson('delete', { method: 'POST', token, body: { key } });
  setSession(null);
  setSyncedAt(null);
  storage.remove(STORAGE_KEYS.ACCOUNT_SYNC);
  storage.remove(STORAGE_KEYS.ACCOUNT_DELETED);
  // Otherwise the next app start would report the name again.
  useProfileStore.getState().updateProfile({ username: '' });
}

/** Whose playlists are on this phone, if somebody signed in before. */
export function lastAccountName(): string | null {
  return storage.getObject<{ username?: string }>(STORAGE_KEYS.ACCOUNT_SYNC)?.username ?? null;
}

/** Returns a new recovery code; the old one stops working. */
export async function renewRecoveryCode(password: string): Promise<string> {
  const { username, token } = session();
  const key = await accountKey(username, password);
  const { recoveryCode } = await onlineJson<{ recoveryCode: string }>('recovery', {
    method: 'POST',
    token,
    body: { key },
  });
  return recoveryCode;
}
