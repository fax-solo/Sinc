/**
 * Browser build of the native bridge (`npm run web`). Playback and provider
 * HTTP have working stand-ins; everything that needs Android (downloads,
 * backup, updates, display modes, Canvas storage) reports itself unavailable
 * exactly as an unlinked module does on device.
 */
import type { CanonicalTrack } from '@sinc/shared';
import type { NativeBridge, NativeHttpModule, NativeHttpResult, NativeYtModule } from './types';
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
    getStoragePermissionStatus: unavailable('backup.getStoragePermissionStatus'),
    requestStoragePermission: unavailable('backup.requestStoragePermission'),
    pickBackupFile: unavailable('backup.pickBackupFile'),
    saveBackupWithPicker: unavailable('backup.saveBackupWithPicker'),
    readCustomAvatar: async () => null,
    restoreCustomAvatar: async () => null,
  },
  update: {
    available: () => false,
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
    remove: unavailable('canvas.remove'),
    local: async () => null,
    list: async () => [],
    stats: async () => ({ canvasBytes: 0, count: 0 }),
  },
};
