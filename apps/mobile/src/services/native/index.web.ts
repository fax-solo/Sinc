/**
 * Browser build of the native bridge (`npm run web`). Playback and provider
 * HTTP have working stand-ins; everything that needs Android (downloads,
 * backup, updates, display modes, Canvas storage) reports itself unavailable
 * exactly as an unlinked module does on device.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { findPiece, startAtZero } from '../canvas/mp4Piece';
import type {
  NativeBridge,
  NativeCanvasModule,
  NativeHttpModule,
  NativeHttpResult,
  NativeYtModule,
} from './types';
import { createWebPlayer } from './webPlayer';

function unavailable(method: string): () => Promise<never> {
  return async () => {
    throw new Error(`"${method}" needs the Android app; it is unavailable on web.`);
  };
}

/** Provider requests go through the Vite dev server, which has no CORS limits. */
async function viaDevServer(request: Record<string, unknown>): Promise<NativeHttpResult> {
  const response = await fetch('/__sinc/http', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

const HEAD_BYTES = 128 * 1024;
const MAX_READS = 3;

/** A few bytes of an online file, or an error when the server refuses them. */
async function bytesOf(
  url: string,
  userAgent: string,
  from: number,
  to: number
): Promise<Uint8Array> {
  const headers = { Range: `bytes=${from}-${to - 1}` };
  let status = 0;
  // The server refuses a request now and then and answers the next one.
  for (let attempt = 0; attempt < MAX_READS; attempt += 1) {
    if (attempt > 0) await new Promise((done) => setTimeout(done, attempt * 400));
    const answer = await viaDevServer({ url, userAgent, timeoutMs: 5000, headers, binary: true });
    if (answer.status === 206) {
      return Uint8Array.from(atob(answer.body), (letter) => letter.charCodeAt(0));
    }
    status = answer.status;
  }
  throw new Error(`The video server answered ${status}`);
}

const piece: NativeCanvasModule['piece'] = async (url, userAgent, startSeconds, seconds) => {
  const head = await bytesOf(url, userAgent, 0, HEAD_BYTES);
  const found = findPiece(head, startSeconds, seconds);
  if (!found) return null;
  const segments = startAtZero(await bytesOf(url, userAgent, found.from, found.to));
  const file = new Blob([head.slice(0, found.headerBytes), segments] as BlobPart[], {
    type: 'video/mp4',
  });
  // Turn back just before the end, so that the player never runs out of video.
  const end = Math.max(1, found.seconds - 0.3).toFixed(2);
  return { uri: `${URL.createObjectURL(file)}#t=0,${end}`, sizeBytes: file.size };
};

const http: NativeHttpModule = {
  available: () => true,
  get: (url, userAgent, accept, timeoutMs, headers) =>
    viaDevServer({ url, userAgent, accept, timeoutMs, headers }),
  post: (url, userAgent, accept, timeoutMs, headers, body) =>
    viaDevServer({ url, userAgent, accept, timeoutMs, headers, body }),
};

/**
 * yt-dlp cannot run here, so when the quick lookup finds no full song, playback
 * falls back to the catalog's 30-second preview. The duration is reported as 0 (unknown) because the resolver
 * rejects sources it knows are short.
 */
const yt: NativeYtModule = {
  available: () => true,
  previewOnly: true,
  resolveByQuery: async (artist, title, durationMs) => {
    // Lazy: the provider layer itself imports this bridge.
    const { resolvePreviewUrl } = await import('../providers/preview');
    return resolvePreviewUrl({
      id: `web:${artist}:${title}`,
      title,
      artists: [{ name: artist }],
      durationMs: durationMs ?? 0,
      providerIds: {},
    } as unknown as CanonicalTrack);
  },
  resolveStream: async (url) => {
    const path = new URL(url).pathname;
    const ext = path.slice(path.lastIndexOf('.') + 1);
    if (ext !== 'm4a' && ext !== 'mp3') return unavailable('yt.resolveStream')();
    return { uri: url, ext, durationMs: 0 };
  },
  prefetch: async () => false,
  download: unavailable('yt.download'),
};

/** The browser's own file window; the picture is kept as text with the playlist. */
function pickPicture(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.oncancel = () => resolve(null);
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try {
        const picture = await createImageBitmap(file);
        const scale = Math.min(1, 640 / Math.max(picture.width, picture.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(picture.width * scale);
        canvas.height = Math.round(picture.height * scale);
        canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch (error) {
        reject(error);
      }
    };
    input.click();
  });
}

export const nativeBridge: NativeBridge = {
  player: createWebPlayer(),
  http,
  yt,
  downloader: {
    available: () => false,
    download: unavailable('downloader.download'),
    remove: unavailable('downloader.remove'),
    addProgressListener: () => () => {},
  },
  downloads: {
    available: () => false,
    pause: unavailable('downloads.pause'),
    cancel: unavailable('downloads.cancel'),
    addActionListener: () => () => {},
    addYtProgressListener: () => () => {},
    addStageListener: () => () => {},
  },
  audioOutput: {
    available: () => false,
    getOutputs: unavailable('audioOutput.getOutputs'),
    setOutput: unavailable('audioOutput.setOutput'),
  },
  backup: {
    available: () => false,
    saveBackup: unavailable('backup.saveBackup'),
    readBackup: unavailable('backup.readBackup'),
    scanDownloadedFiles: unavailable('backup.scanDownloadedFiles'),
    getStorageStats: unavailable('backup.getStorageStats'),
    clearDownloadCache: unavailable('backup.clearDownloadCache'),
    pickImage: async () => null,
    pickPlaylistCover: pickPicture,
    getStoragePermissionStatus: unavailable('backup.getStoragePermissionStatus'),
    requestStoragePermission: unavailable('backup.requestStoragePermission'),
    pickBackupFile: unavailable('backup.pickBackupFile'),
    saveBackupWithPicker: unavailable('backup.saveBackupWithPicker'),
    restoreCustomAvatar: async () => null,
  },
  update: {
    available: () => false,
    getSavedDownload: unavailable('update.getSavedDownload'),
    downloadApk: unavailable('update.downloadApk'),
    installApk: unavailable('update.installApk'),
    addProgressListener: () => () => {},
  },
  display: {
    available: () => false,
    getInfo: unavailable('display.getInfo'),
    setPreferredModeId: unavailable('display.setPreferredModeId'),
  },
  canvas: {
    available: () => false,
    cache: unavailable('canvas.cache'),
    clip: unavailable('canvas.clip'),
    piece,
    keep: async () => null,
    remove: unavailable('canvas.remove'),
    local: async () => null,
    list: async () => [],
    stats: async () => ({ canvasBytes: 0, count: 0 }),
  },
};
