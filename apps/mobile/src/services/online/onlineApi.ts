/** Sinc's own online service (infra/links): accounts, saved data, shared playlists. */
import { config } from '../../app/config';

const TIMEOUT_MS = 20_000;

/** `code` comes from the server, or is 'offline' when it could not be reached. */
export class OnlineError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'OnlineError';
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  token?: string | null;
  /** An object is sent as JSON; a string is sent as it is. */
  body?: unknown;
  headers?: Record<string, string>;
}

export function isOnlineConfigured(): boolean {
  return config.onlineEndpoint.length > 0;
}

export async function onlineRequest(path: string, options: RequestOptions = {}): Promise<string> {
  if (!isOnlineConfigured()) {
    throw new OnlineError('offline', 'Online features are off in this build.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { body, token } = options;
    const response = await fetch(`${config.onlineEndpoint}/${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (response.ok) return text;
    let code = 'server';
    let message = 'Sinc is having trouble. Try again later.';
    try {
      const error = JSON.parse(text) as { code?: unknown; message?: unknown };
      if (typeof error.code === 'string') code = error.code;
      if (typeof error.message === 'string') message = error.message;
    } catch {
      // Not from our service, for example an error page on the way.
    }
    throw new OnlineError(code, message);
  } catch (error) {
    if (error instanceof OnlineError) throw error;
    throw new OnlineError('offline', 'No connection. Check your internet and try again.');
  } finally {
    clearTimeout(timer);
  }
}

export async function onlineJson<T>(path: string, options?: RequestOptions): Promise<T> {
  const text = await onlineRequest(path, options);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new OnlineError('server', 'Sinc is having trouble. Try again later.');
  }
}
