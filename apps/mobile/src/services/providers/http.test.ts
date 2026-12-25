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

import { deezer } from './deezer';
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
      1234,
      undefined
    );
  });

  it('forwards every other header, so Authorization reaches Spotify', async () => {
    nativeGet.mockResolvedValueOnce({ status: 200, body: '{}' });

    await providerFetchJson('https://example.test/private', {
      headers: {
        Authorization: 'Bearer token',
        'app-platform': 'WebPlayer',
        Accept: 'application/json',
        'User-Agent': 'UA',
      },
    });

    const call = nativeGet.mock.calls[0]!;
    expect(call.slice(1, 3)).toEqual(['UA', 'application/json']);
    expect(call[4]).toEqual({ Authorization: 'Bearer token', 'app-platform': 'WebPlayer' });
  });

  it('asks Deezer for English names', async () => {
    nativeGet.mockResolvedValueOnce({ status: 200, body: '{"data":[]}' });

    await deezer.searchTracks('queen', 5);

    expect(nativeGet.mock.calls[0]![4]).toMatchObject({
      'Accept-Language': expect.stringContaining('en'),
    });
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
