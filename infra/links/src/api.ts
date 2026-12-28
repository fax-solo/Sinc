import {
  authenticate,
  changePassword,
  confirmEmail,
  deleteAccount,
  finishReset,
  login,
  logout,
  logoutOthers,
  recover,
  register,
  renewRecoveryCode,
  startEmail,
  startReset,
} from './accounts';
import { isAdmin, openDashboard } from './admin';
import { handleDoc, listDocs } from './docs';
import { mailReady } from './mail';
import { createLink, handleLink } from './playlists';
import { ApiError, json, type Env } from './util';

function decodeKey(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

type Later = (work: Promise<unknown>) => void;

async function route(request: Request, env: Env, path: string, later: Later): Promise<Response> {
  const link = /^links\/([A-Za-z0-9]{1,40})$/.exec(path);
  if (link) return handleLink(request, env, link[1]);
  if (path === 'info') return json({ email: mailReady(env) });
  if (request.method === 'POST') {
    if (path === 'register') return register(request, env);
    if (path === 'login') return login(request, env);
    if (path === 'recover') return recover(request, env);
    if (path === 'reset/start') return startReset(request, env, later);
    if (path === 'reset/finish') return finishReset(request, env);
    if (path === 'links') {
      const account = request.headers.has('authorization')
        ? await authenticate(request, env)
        : null;
      return createLink(request, env, account);
    }
  }
  const account = await authenticate(request, env);
  if (request.method === 'POST') {
    if (path === 'logout') return logout(env, account);
    if (path === 'logout/others') return logoutOthers(env, account);
    if (path === 'password') return changePassword(request, env, account);
    if (path === 'email') return startEmail(request, env, account);
    if (path === 'email/confirm') return confirmEmail(request, env, account);
    if (path === 'recovery') return renewRecoveryCode(request, env, account);
    if (path === 'delete') return deleteAccount(request, env, account);
    if (path === 'dashboard') return openDashboard(env, account);
  }
  if (path === 'me') {
    const admin = await isAdmin(env, account.id);
    // Nobody else hears that there is such a thing.
    return json({ username: account.username, email: account.email, ...(admin && { admin }) });
  }
  if (path === 'docs' && request.method === 'GET') return listDocs(env, account);
  if (path.startsWith('docs/')) {
    return handleDoc(request, env, account, decodeKey(path.slice(5)));
  }
  throw new ApiError(404, 'not_found', 'Not found.');
}

export async function handleApi(
  request: Request,
  env: Env,
  path: string,
  later: Later
): Promise<Response> {
  try {
    return await route(request, env, path, later);
  } catch (error) {
    if (error instanceof ApiError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    // Details stay in the Worker log: they can describe the database.
    console.error(error);
    return json({ code: 'server', message: 'Sinc is having trouble. Try again later.' }, 500);
  }
}
