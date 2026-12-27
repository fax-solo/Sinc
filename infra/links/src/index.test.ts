import { afterEach, expect, it, vi } from 'vitest';
import worker, { openInApp } from './index';
import type { Env } from './util';

const HOST = 'https://sinc.example.workers.dev';
const get = (path: string) => worker.fetch(new Request(HOST + path), {} as Env);
const catalog = (data: unknown) => {
  const mock = vi.fn(async (_url: string) => Response.json(data));
  vi.stubGlobal('fetch', mock);
  return mock;
};
afterEach(() => vi.unstubAllGlobals());

it('shows a song with its cover and a button that opens the app', async () => {
  const mock = catalog({
    title: 'One More Time',
    artist: { name: 'Daft Punk' },
    album: { cover_xl: 'https://img.test/c.jpg' },
  });
  const html = await (await get('/song/deezer%3A3135553')).text();
  expect(mock.mock.calls[0][0]).toBe('https://api.deezer.com/track/3135553');
  expect(html).toContain('One More Time');
  expect(html).toContain('Daft Punk');
  expect(html).toContain('og:image" content="https://img.test/c.jpg"');
  expect(html).toContain('intent://song/deezer%3A3135553#Intent;scheme=sinc;package=com.sinc.app;');
});

it('escapes catalog names', async () => {
  catalog({ name: '<script>alert(1)</script>"' });
  const html = await (await get('/artist/deezer%3A1')).text();
  expect(html).not.toContain('<script>');
});

it('still opens the app when the catalog does not answer or know the id', async () => {
  const mock = vi.fn(async () => {
    throw new Error('offline');
  });
  vi.stubGlobal('fetch', mock);
  const response = await get('/album/itunes%3A5');
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('An album on Sinc');
  mock.mockClear();
  expect((await get('/playlist/ytmusic%3APL1')).status).toBe(200);
  expect((await get('/song/deezer%3A1%2F..%2Fuser')).status).toBe(200);
  expect(mock).not.toHaveBeenCalled();
});

it('never repeats words from the link on the page', async () => {
  const response = await get('/search?query=Send%20money%20now');
  const html = await response.text();
  expect(html).not.toContain('Send money now');
  expect(html).toContain('intent://search?query=Send%20money%20now#Intent');
});

it('cannot be made to add its own parts to the app link', () => {
  expect(openInApp(`search?query=${encodeURIComponent('#Intent;package=evil;end')}`)).not.toContain(
    'package=evil'
  );
});

it('answers wrong links with a page, and verifies the app', async () => {
  for (const path of ['/nope/1', '/song', '/song/%E0%A4%A', '/song/a/b', '/constructor/1']) {
    expect((await get(path)).status, path).toBe(404);
  }
  const [entry] = (await (await get('/.well-known/assetlinks.json')).json()) as [
    { target: { package_name: string; sha256_cert_fingerprints: string[] } },
  ];
  expect(entry.target.package_name).toBe('com.sinc.app');
  expect(entry.target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});
