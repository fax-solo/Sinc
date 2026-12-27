/**
 * Sinc online: the pages behind shared links, and the app's API under /api.
 *
 * Android opens these links in the app when it is installed (assetlinks.json).
 * Everyone else sees what was shared and where to get Sinc. Names and covers
 * come from the music catalog, or from a playlist that can be removed in the
 * dashboard; never from the link itself.
 */
import { handleApi } from './api';
import { findLink } from './playlists';
import type { Env } from './util';

const PACKAGE = 'com.sinc.app';
/** Signing certificate of the released APKs. */
const RELEASE_CERT_SHA256 =
  '2A:DE:BD:D9:37:4E:65:EE:4C:A5:31:4E:82:B3:E4:7D:C1:BC:F0:46:9D:D6:46:EC:21:C3:E6:68:A1:13:67:6B';
const DOWNLOAD_URL = 'https://github.com/fax-solo/Sinc/releases/latest';
const LOOKUP_TIMEOUT_MS = 4000;
const DAY_SECONDS = 86_400;
const MAX_ID = 200;
const MAX_QUERY = 200;

type Kind = 'song' | 'album' | 'artist' | 'playlist';

interface Card {
  title: string;
  subtitle: string;
  image?: string;
}

const FALLBACK: Record<Kind, Card> = {
  song: { title: 'A song on Sinc', subtitle: 'Someone shared a song with you' },
  album: { title: 'An album on Sinc', subtitle: 'Someone shared an album with you' },
  artist: { title: 'An artist on Sinc', subtitle: 'Someone shared an artist with you' },
  playlist: { title: 'A playlist on Sinc', subtitle: 'Someone shared a playlist with you' },
};
const HOME: Card = { title: 'Sinc', subtitle: 'Music, lyrics and downloads in one app' };

function isKind(value: string): value is Kind {
  return Object.prototype.hasOwnProperty.call(FALLBACK, value);
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : '';
}

function httpsImage(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('https://') ? value : undefined;
}

async function getJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const init = {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      // Deezer otherwise translates names for the server's country.
      headers: { 'accept-language': 'en' },
      cf: { cacheTtl: DAY_SECONDS, cacheEverything: true },
    };
    const response = await fetch(url, init as RequestInit);
    return response.ok ? ((await response.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function named(value: unknown): string {
  return text((value as { name?: unknown } | null | undefined)?.name);
}

async function deezerCard(kind: Kind, id: string): Promise<Card | null> {
  const data = await getJson(`https://api.deezer.com/${kind === 'song' ? 'track' : kind}/${id}`);
  const title = text(data?.title ?? data?.name);
  if (!data || !title) return null;
  const album = data.album as Record<string, unknown> | undefined;
  const subtitle = {
    song: named(data.artist),
    album: named(data.artist),
    artist: 'Artist',
    playlist: 'Playlist',
  }[kind];
  return {
    title,
    subtitle,
    image: httpsImage(kind === 'song' ? album?.cover_xl : (data.cover_xl ?? data.picture_xl)),
  };
}

async function itunesCard(kind: Kind, id: string): Promise<Card | null> {
  if (kind === 'playlist') return null;
  const data = await getJson(`https://itunes.apple.com/lookup?id=${id}`);
  const item = (data?.results as Array<Record<string, unknown>> | undefined)?.[0];
  if (!item) return null;
  const artist = text(item.artistName);
  const title =
    kind === 'song' ? text(item.trackName) : kind === 'album' ? text(item.collectionName) : artist;
  if (!title) return null;
  const small = httpsImage(item.artworkUrl100);
  return {
    title,
    subtitle: kind === 'artist' ? 'Artist' : artist,
    image: small?.replace('100x100', '600x600'),
  };
}

async function sharedCard(env: Env, id: string): Promise<Card | null> {
  const list = await findLink(env, id).catch(() => null);
  if (!list) return null;
  const songs = `${list.tracks.length} song${list.tracks.length === 1 ? '' : 's'}`;
  return {
    title: list.name,
    subtitle: list.by ? `Playlist by ${list.by} · ${songs}` : `Playlist · ${songs}`,
    image: list.cover,
  };
}

async function lookup(env: Env, kind: Kind, id: string): Promise<Card | null> {
  if (kind === 'playlist' && id.startsWith('shared:')) return sharedCard(env, id.slice(7));
  const match = /^(deezer|itunes):(\d{1,20})$/.exec(id);
  if (!match) return null;
  return match[1] === 'deezer' ? deezerCard(kind, match[2]) : itunesCard(kind, match[2]);
}

/** Opens the app, or the download page when it is missing. `path` must be URL-encoded. */
export function openInApp(path: string): string {
  return (
    `intent://${path}#Intent;scheme=sinc;package=${PACKAGE};` +
    `S.browser_fallback_url=${encodeURIComponent(DOWNLOAD_URL)};end`
  );
}

function page(card: Card, options: { url: string; appPath: string; status?: number }): Response {
  const title = escapeHtml(card.title);
  const subtitle = escapeHtml(card.subtitle);
  const image = card.image ? escapeHtml(card.image) : '';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="theme-color" content="#050807"/>
<title>${title} · Sinc</title>
<meta property="og:site_name" content="Sinc"/>
<meta property="og:title" content="${title}"/>
<meta property="og:description" content="${subtitle}"/>
<meta property="og:url" content="${escapeHtml(options.url)}"/>
${image ? `<meta property="og:image" content="${image}"/>` : ''}
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; padding: 32px 24px; display: flex; flex-direction: column;
    align-items: center; justify-content: center; text-align: center; color: #e8eee9;
    background: radial-gradient(900px 520px at 50% -10%, #0d2418, transparent 65%), #050807;
    font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  img { width: min(280px, 70vw); aspect-ratio: 1; object-fit: cover; border-radius: 20px; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 26px; line-height: 1.2; max-width: 20em; overflow-wrap: anywhere; }
  p { margin: 6px 0 28px; color: #9fb0a7; }
  a { display: block; width: min(300px, 100%); padding: 14px 20px; border-radius: 999px; font-weight: 700; text-decoration: none; }
  .open { background: #1ed760; color: #04120a; }
  .get { color: #e8eee9; margin-top: 8px; }
</style>
</head>
<body>
${image ? `<img src="${image}" alt=""/>` : ''}
<h1 dir="auto">${title}</h1>
<p dir="auto">${subtitle}</p>
<a class="open" href="${escapeHtml(openInApp(options.appPath))}">Open in Sinc</a>
<a class="get" href="${DOWNLOAD_URL}">Get Sinc for Android</a>
</body>
</html>`;
  return new Response(html, {
    status: options.status ?? 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=3600',
      'content-security-policy':
        "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
}

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export default {
  async fetch(
    request: Request,
    env: Env,
    context?: { waitUntil(work: Promise<unknown>): void }
  ): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
      return handleApi(request, env, pathname.slice(5), (work) => context?.waitUntil(work));
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }
    const url = new URL(request.url);

    if (url.pathname === '/.well-known/assetlinks.json') {
      return Response.json([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: PACKAGE,
            sha256_cert_fingerprints: [RELEASE_CERT_SHA256],
          },
        },
      ]);
    }
    if (url.pathname === '/') return page(HOME, { url: url.origin, appPath: 'home' });
    if (url.pathname === '/search') {
      const query = (url.searchParams.get('query') ?? '').slice(0, MAX_QUERY);
      const appPath = `search?query=${encodeURIComponent(query)}`;
      return page(FALLBACK.song, { url: `${url.origin}/${appPath}`, appPath });
    }

    const [, kind = '', segment = '', ...rest] = url.pathname.split('/');
    const id = decode(segment);
    if (rest.length === 0 && isKind(kind) && id && id.length <= MAX_ID) {
      const appPath = `${kind}/${encodeURIComponent(id)}`;
      const card = (await lookup(env, kind, id)) ?? FALLBACK[kind];
      return page(card, { url: `${url.origin}/${appPath}`, appPath });
    }
    return page(
      { title: 'This link does not work', subtitle: 'It may be incomplete. Ask for it again.' },
      { url: url.origin, appPath: 'home', status: 404 }
    );
  },
};
