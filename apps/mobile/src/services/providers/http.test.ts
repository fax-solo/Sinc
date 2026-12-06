import { beforeEach, describe, expect, it, vi } from 'vitest';

const { nativeGet } = vi.hoisted(() => ({ nativeGet: vi.fn() }));

vi.mock('../native', () => ({
  nativeBridge: {
    http: {
      available: () => true,
      get: nativeGet,
    },
  },
}));

import { providerFetchJson } from './http';

describe('provider http bridge', () => {
  beforeEach(() => {
    nativeGet.mockReset();
  });

  it('passes the caller timeout through to the native request', async () => {
    nativeGet.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ ok: true }),
      contentType: 'application/json',
    });

    await expect(
      providerFetchJson('https://example.test/search', undefined, 1234)
    ).resolves.toEqual({ ok: true });
    expect(nativeGet).toHaveBeenCalledWith(
      'https://example.test/search',
      'Sinc/1.0 (music player)',
      undefined,
      1234
    );
  });

  it('surfaces non-2xx responses as provider errors with their status', async () => {
    nativeGet.mockResolvedValueOnce({
      status: 503,
      body: 'busy',
      contentType: 'text/plain',
    });

    await expect(providerFetchJson('https://example.test/search')).rejects.toMatchObject({
      name: 'ProviderError',
      status: 503,
      kind: 'unavailable',
    });
  });

  it('classifies rate limits and auth failures separately', async () => {
    nativeGet.mockResolvedValueOnce({ status: 429, body: 'slow down', contentType: 'text/plain' });
    await expect(providerFetchJson('https://example.test/search')).rejects.toMatchObject({
      kind: 'rate_limited',
    });

    nativeGet.mockResolvedValueOnce({ status: 401, body: 'nope', contentType: 'text/plain' });
    await expect(providerFetchJson('https://example.test/search')).rejects.toMatchObject({
      kind: 'auth_required',
    });
  });

  it('reports malformed JSON as an invalid response instead of a network error', async () => {
    nativeGet.mockResolvedValueOnce({
      status: 200,
      body: '<html>not json</html>',
      contentType: 'text/html',
    });

    await expect(providerFetchJson('https://example.test/search')).rejects.toMatchObject({
      name: 'ProviderError',
      kind: 'invalid_response',
    });
  });

  it('reports an already-aborted caller signal as aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      providerFetchJson('https://example.test/search', { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'ProviderError', kind: 'aborted' });
    expect(nativeGet).not.toHaveBeenCalled();
  });
});
