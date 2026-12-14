import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { CanonicalTrack } from '@sinc/shared';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { getEnv } from '../config/env.js';
import { pickBestMatch, searchTitle, type MatchCandidate } from './track-match.js';
import { probeAudioDurationMs } from './audio-tag.js';
import type { YtdlpResolver, YtdlpProvider } from './ytdlp.js';

export interface DownloadResult {
  provider: string;
  sourceUrl: string;
  filePath: string;
  mimeType: string;
}

export type DownloadProgressFn = (percent: number) => void;

/**
 * Source chain used for offline downloads. Sources are tried in order and the
 * first one that produces a file wins.
 *
 * NOTE: yt-dlp (SoundCloud/YouTube) downloads sit in a legal grey area and are
 * kept first only because they are the most reliable. The rest are license-safe
 * (Creative Commons / public domain).
 */
export const DOWNLOAD_SOURCE_ORDER = [
  'soundcloud',
  'youtube',
  'jamendo',
  'archive',
  'fma',
] as const;

export type DownloadSourceName = (typeof DOWNLOAD_SOURCE_ORDER)[number];

export interface DownloadSourceImpl {
  readonly name: DownloadSourceName;
  download(
    track: CanonicalTrack,
    directUrl: string | undefined,
    stem: string,
    dir: string,
    onProgress: DownloadProgressFn,
    signal?: AbortSignal
  ): Promise<DownloadResult | null>;
}

const SEARCH_QUERY = (track: CanonicalTrack): string =>
  [track.artists[0]?.name, searchTitle(track.title)].filter(Boolean).join(' - ').trim();

const USER_AGENT = 'Sinc/1.0 (+https://sinc.app)';

function lookupSignal(signal?: AbortSignal, timeoutMs = 15_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function durationWithinTolerance(actualMs: number, expectedMs: number | null): boolean {
  if (!expectedMs || expectedMs <= 0 || actualMs <= 0) return true;
  const tolerance = Math.max(15_000, expectedMs * 0.15);
  return Math.abs(actualMs - expectedMs) <= tolerance;
}

function extAndMimeForName(name: string): { ext: string; mimeType: string } {
  const ext = path.extname(name).toLowerCase();
  switch (ext) {
    case '.ogg':
    case '.oga':
      return { ext: '.ogg', mimeType: 'audio/ogg' };
    case '.opus':
      return { ext: '.opus', mimeType: 'audio/opus' };
    case '.m4a':
    case '.mp4':
      return { ext: '.m4a', mimeType: 'audio/mp4' };
    case '.flac':
      return { ext: '.flac', mimeType: 'audio/flac' };
    case '.wav':
      return { ext: '.wav', mimeType: 'audio/wav' };
    case '.webm':
      return { ext: '.webm', mimeType: 'audio/webm' };
    default:
      return { ext: '.mp3', mimeType: 'audio/mpeg' };
  }
}

function parseClockLengthMs(value: string | number | undefined): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : 0;
  }
  const text = (value ?? '').trim();
  if (!text) return 0;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const parts = text.split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  return 0;
}

async function fetchToFile(
  url: string,
  dest: string,
  onProgress: DownloadProgressFn,
  signal?: AbortSignal
): Promise<string> {
  const timeout = AbortSignal.timeout(60_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const res = await fetch(url, {
    signal: combined,
    headers: { 'user-agent': USER_AGENT },
    redirect: 'follow',
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);

  const total = Number(res.headers.get('content-length') ?? 0);
  let written = 0;
  // A Transform (not a plain Writable) is required as a middle pipeline stage:
  // Node's stream.pipeline rejects a Writable in any position but the tail.
  const progress = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      written += chunk.length;
      if (total > 0) onProgress(Math.min(99, Math.round((written / total) * 100)));
      cb(null, chunk);
    },
  });

  await pipeline(
    Readable.fromWeb(res.body as unknown as WebReadableStream),
    progress,
    createWriteStream(dest)
  );
  onProgress(100);
  return dest;
}

function shortHash(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36).padStart(6, '0').slice(-6);
}

export function safeStem(track: CanonicalTrack): string {
  const raw = `${track.artists[0]?.name ?? 'unknown'}-${track.title}`
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return `${raw || 'track'}-${shortHash(track.id)}`;
}

/** Streams shorter than this are previews (e.g. SoundCloud's 30s samples for
 *  label-owned tracks), never the full song. */
const MIN_FULL_LENGTH_MS = 45_000;

class YtdlpSource implements DownloadSourceImpl {
  constructor(
    readonly name: DownloadSourceName,
    private readonly ytdlp: YtdlpResolver,
    private readonly searchPrefix: 'scsearch' | 'ytsearch',
    private readonly lastResort = false
  ) {}

  private get site(): YtdlpProvider {
    return this.searchPrefix === 'scsearch' ? 'soundcloud' : 'youtube';
  }

  async download(
    track: CanonicalTrack,
    directUrl: string | undefined,
    stem: string,
    dir: string,
    onProgress: DownloadProgressFn,
    signal?: AbortSignal
  ): Promise<DownloadResult | null> {
    const isSoundcloudUrl = /soundcloud\.com/i.test(directUrl ?? '');
    const direct =
      this.name === 'soundcloud'
        ? isSoundcloudUrl
          ? directUrl
          : undefined
        : !isSoundcloudUrl
          ? directUrl
          : undefined;

    if (direct) {
      return this.run(direct, track, stem, dir, onProgress, signal);
    }

    // Strict variant-aware match. SoundCloud search is remix/mashup heavy, so
    // unless a clean match exists we skip it and let the next source (YouTube)
    // try. YouTube acts as last resort to keep obscure downloads working.
    const best = await this.ytdlp.bestMatchUrl(SEARCH_QUERY(track), this.site, {
      title: track.title,
      artist: track.artists[0]?.name,
      durationMs: track.durationMs > 0 ? track.durationMs : null,
    });
    const urlOrQuery =
      best ?? (this.lastResort ? `${this.searchPrefix}1:${SEARCH_QUERY(track)}` : null);
    if (!urlOrQuery) return null;

    return this.run(urlOrQuery, track, stem, dir, onProgress, signal);
  }

  private async run(
    urlOrQuery: string,
    track: CanonicalTrack,
    stem: string,
    dir: string,
    onProgress: DownloadProgressFn,
    signal?: AbortSignal
  ): Promise<DownloadResult | null> {
    try {
      const filePath = await this.ytdlp.download(urlOrQuery, dir, stem, onProgress, signal);

      // SoundCloud serves 30s previews for some tracks; reject anything that
      // is far shorter than the expected song so the chain falls through to
      // the next source instead of shipping a preview as a download.
      const actualMs = await probeAudioDurationMs(filePath);
      const expectedMs = track.durationMs > 0 ? track.durationMs : null;
      if (
        actualMs != null &&
        (actualMs < MIN_FULL_LENGTH_MS ||
          (expectedMs != null && expectedMs >= 90_000 && actualMs < expectedMs * 0.5))
      ) {
        await fs.rm(filePath, { force: true }).catch(() => undefined);
        return null;
      }

      return {
        provider: this.name,
        sourceUrl: urlOrQuery,
        filePath,
        mimeType: 'audio/mpeg',
      };
    } catch {
      return null;
    }
  }
}

export class JamendoSource implements DownloadSourceImpl {
  readonly name = 'jamendo' as const;

  async download(
    track: CanonicalTrack,
    _directUrl: string | undefined,
    stem: string,
    dir: string,
    onProgress: DownloadProgressFn,
    signal?: AbortSignal
  ): Promise<DownloadResult | null> {
    const clientId = getEnv().JAMENDO_CLIENT_ID;
    if (!clientId) return null;
    try {
      const res = await fetch(
        `https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(clientId)}&format=json&limit=5&namesearch=${encodeURIComponent(SEARCH_QUERY(track))}&audioformat=mp32`,
        { headers: { 'user-agent': USER_AGENT }, signal: lookupSignal(signal) }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        results?: Array<{ audio?: string; name?: string; artist_name?: string; duration?: number }>;
      };
      const expectedMs = track.durationMs > 0 ? track.durationMs : null;
      const candidates: MatchCandidate[] = (json.results ?? [])
        .filter(
          (r): r is { audio: string; name: string; artist_name?: string; duration?: number } =>
            Boolean(r.audio && r.name)
        )
        .map((r) => ({
          title: r.name,
          artist: r.artist_name ?? null,
          durationMs: r.duration && r.duration > 0 ? Math.round(r.duration * 1000) : null,
          ref: r.audio,
        }))
        .filter((c) => durationWithinTolerance(c.durationMs ?? 0, expectedMs));

      const best = pickBestMatch(
        {
          title: searchTitle(track.title),
          artist: track.artists[0]?.name ?? null,
          durationMs: expectedMs,
        },
        candidates
      );
      const audio = best?.candidate.ref as string | undefined;
      if (!audio) return null;
      const dest = path.join(dir, `${stem}.mp3`);
      await fetchToFile(audio, dest, onProgress, signal);
      return { provider: this.name, sourceUrl: audio, filePath: dest, mimeType: 'audio/mpeg' };
    } catch {
      return null;
    }
  }
}

export class InternetArchiveSource implements DownloadSourceImpl {
  readonly name = 'archive' as const;

  async download(
    track: CanonicalTrack,
    _directUrl: string | undefined,
    stem: string,
    dir: string,
    onProgress: DownloadProgressFn,
    signal?: AbortSignal
  ): Promise<DownloadResult | null> {
    const safeTitle = searchTitle(track.title).replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!safeTitle) return null;
    const artist = track.artists[0]?.name ?? '';
    const safeArtist = artist.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
    const expectedMs = track.durationMs > 0 ? track.durationMs : null;
    const queries = safeArtist
      ? [`title:"${safeTitle}" AND creator:"${safeArtist}"`, `title:"${safeTitle}"`]
      : [`title:"${safeTitle}"`];
    try {
      const docs: Array<{ identifier: string; title?: string; creator?: string | string[] }> = [];
      const seen = new Set<string>();
      for (const lucene of queries) {
        const res = await fetch(
          `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`${lucene} AND mediatype:audio`)}&fl[]=identifier&fl[]=title&fl[]=creator&rows=5&output=json`,
          { headers: { 'user-agent': USER_AGENT }, signal: lookupSignal(signal) }
        );
        if (!res.ok) continue;
        const json = (await res.json()) as {
          response?: {
            docs?: Array<{ identifier: string; title?: string; creator?: string | string[] }>;
          };
        };
        for (const doc of json.response?.docs ?? []) {
          if (!doc.identifier || seen.has(doc.identifier)) continue;
          seen.add(doc.identifier);
          docs.push(doc);
        }
      }
      for (const doc of docs) {
        try {
          const metaRes = await fetch(
            `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`,
            {
              headers: { 'user-agent': USER_AGENT },
              signal: lookupSignal(signal),
            }
          );
          if (!metaRes.ok) continue;
          const meta = (await metaRes.json()) as {
            metadata?: { title?: string; creator?: string | string[]; artist?: string };
            files?: Array<{
              name: string;
              format?: string;
              title?: string;
              artist?: string;
              creator?: string | string[];
              length?: string | number;
            }>;
          };
          const docArtist = Array.isArray(doc.creator)
            ? doc.creator.join(', ')
            : (doc.creator ?? '');
          const metaCreator = Array.isArray(meta.metadata?.creator)
            ? meta.metadata.creator.join(', ')
            : (meta.metadata?.creator ?? '');
          const itemArtist = (meta.metadata?.artist ?? metaCreator) || docArtist;
          // Archive `format` values are like "VBR MP3" / "Ogg Vorbis" and never
          // contain the word "audio" — matching on it rejected every real
          // file. Accept audio extensions and exclude known non-audio formats.
          const files = (meta.files ?? []).filter(
            (f) =>
              /\.(mp3|ogg|oga|m4a|flac|opus|webm|wav)$/i.test(f.name) &&
              !/spectrogram|waveform|_meta|_files|_archive|_64kb|64kb|_samples|samples|preview/i.test(
                f.name
              ) &&
              !/torrent|metadata|jpeg|jpg|png|gif|text|xml|json|video|mpeg4|mp4|pdf|epub|mobi|subtitle|srt|vtt|collection|logo|sqlite/i.test(
                f.format ?? ''
              )
          );
          if (files.length === 0) continue;
          const candidates: MatchCandidate[] = files
            .map((f) => {
              const title =
                f.title?.trim() ||
                f.name
                  .replace(/\.[^.]+$/, '')
                  .replace(/^\s*\d+\s*[-._]\s*/, '')
                  .replace(/_+/g, ' ')
                  .trim();
              const fileCreator = Array.isArray(f.creator)
                ? f.creator.join(', ')
                : (f.creator ?? '');
              const durationMs = parseClockLengthMs(f.length);
              return {
                title,
                artist: f.artist || fileCreator || itemArtist || null,
                durationMs: durationMs > 0 ? durationMs : null,
                ref: f,
              };
            })
            .filter((c) => durationWithinTolerance(c.durationMs ?? 0, expectedMs));

          const best = pickBestMatch(
            {
              title: searchTitle(track.title),
              artist: artist || null,
              durationMs: expectedMs,
            },
            candidates
          );
          const file = best?.candidate.ref as { name: string } | undefined;
          if (!file) continue;
          const url = `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(file.name)}`;
          const { ext, mimeType } = extAndMimeForName(file.name);
          const dest = path.join(dir, `${stem}${ext}`);
          await fetchToFile(url, dest, onProgress, signal);
          return {
            provider: this.name,
            sourceUrl: url,
            filePath: dest,
            mimeType,
          };
        } catch {
          continue;
        }
      }
      return null;
    } catch {
      return null;
    }
  }
}

export class FmaSource implements DownloadSourceImpl {
  readonly name = 'fma' as const;

  async download(
    track: CanonicalTrack,
    _directUrl: string | undefined,
    stem: string,
    dir: string,
    onProgress: DownloadProgressFn,
    signal?: AbortSignal
  ): Promise<DownloadResult | null> {
    const apiKey = getEnv().FMA_API_KEY;
    if (!apiKey) return null;
    try {
      const res = await fetch(
        `https://freemusicarchive.org/api/v1/tracks.json?api_key=${encodeURIComponent(apiKey)}&search=${encodeURIComponent(SEARCH_QUERY(track))}&limit=5`,
        { headers: { 'user-agent': USER_AGENT }, signal: lookupSignal(signal) }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        dataset?: Array<{
          title?: string;
          track_title?: string;
          artist_name?: string;
          artist?: string;
          duration?: number;
          track_url?: string;
          track_file?: string;
        }>;
      };
      const expectedMs = track.durationMs > 0 ? track.durationMs : null;
      const candidates: MatchCandidate[] = (json.dataset ?? [])
        .map((t) => ({
          title: t.title ?? t.track_title ?? '',
          artist: t.artist_name ?? t.artist ?? null,
          durationMs: t.duration && t.duration > 0 ? Math.round(t.duration * 1000) : null,
          ref: t.track_file ?? t.track_url,
        }))
        .filter(
          (c) => Boolean(c.title && c.ref) && durationWithinTolerance(c.durationMs ?? 0, expectedMs)
        );

      const best = pickBestMatch(
        {
          title: searchTitle(track.title),
          artist: track.artists[0]?.name ?? null,
          durationMs: expectedMs,
        },
        candidates
      );
      const url = best?.candidate.ref as string | undefined;
      if (!url) return null;
      const dest = path.join(dir, `${stem}.mp3`);
      await fetchToFile(url, dest, onProgress, signal);
      return { provider: this.name, sourceUrl: url, filePath: dest, mimeType: 'audio/mpeg' };
    } catch {
      return null;
    }
  }
}

/** Builds the ordered source chain. Jamendo/FMA are skipped at runtime unless configured. */
export function buildDownloadSources(ytdlp: YtdlpResolver): DownloadSourceImpl[] {
  return [
    new YtdlpSource('soundcloud', ytdlp, 'scsearch'),
    new YtdlpSource('youtube', ytdlp, 'ytsearch', true),
    new JamendoSource(),
    new InternetArchiveSource(),
    new FmaSource(),
  ];
}

export class DownloadResolver {
  private readonly downloadDir: string;
  private readonly sources: DownloadSourceImpl[];

  constructor(
    ytdlp: YtdlpResolver,
    downloadDir: string = path.resolve(getEnv().DOWNLOAD_DIR),
    sources: DownloadSourceImpl[] = buildDownloadSources(ytdlp)
  ) {
    this.downloadDir = downloadDir;
    this.sources = sources;
  }

  async download(
    track: CanonicalTrack,
    directUrl: string | undefined,
    onProgress: DownloadProgressFn = () => undefined,
    signal?: AbortSignal
  ): Promise<DownloadResult> {
    const dir = path.join(this.downloadDir, 'files');
    await fs.mkdir(dir, { recursive: true });
    const stem = safeStem(track);

    for (const source of this.sources) {
      const result = await source.download(track, directUrl, stem, dir, onProgress, signal);
      if (result) return result;
    }
    throw new Error('All download sources failed');
  }
}
