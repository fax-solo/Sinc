import { NativeEventEmitter, NativeModules } from 'react-native';
import type {
  NativeBridge,
  NativeDownloadActionEvent,
  NativeDownloadActionsModule,
  NativeDownloadStageEvent,
  NativeDownloaderModule,
  NativePlaybackMetrics,
  NativePlaybackState,
  NativePlayerCommand,
  NativePlayerCommandEvent,
  NativePlayerModule,
  NativeAudioOutputModule,
  AudioOutputDevice,
  NativeProgressEvent,
  NativeDownloadProgress,
  NativeHttpModule,
  NativeYtModule,
  NativeYtProgressEvent,
  NativeBackupModule,
  ScannedAudioFile,
  NativeUpdateModule,
  NativeDisplayModule,
  NativeDisplayInfo,
  NativeCanvasAsset,
  NativeCanvasModule,
  NativeCanvasStorageStats,
} from './types';

function unavailable(method: string): () => Promise<never> {
  return async () => {
    throw new Error(
      `Native module method "${method}" is unavailable. Link the Sinc native module.`
    );
  };
}

function createUnavailablePlayer(): NativePlayerModule {
  return {
    available: () => false,
    load: unavailable('player.load'),
    play: unavailable('player.play'),
    pause: unavailable('player.pause'),
    seekTo: unavailable('player.seekTo'),
    stop: unavailable('player.stop'),
    requestNotificationPermission: unavailable('player.requestNotificationPermission'),
    getState: unavailable('player.getState'),
    setFavorite: unavailable('player.setFavorite'),
    addProgressListener: () => () => {},
    addCompletionListener: () => () => {},
    addErrorListener: () => () => {},
    addStateListener: () => () => {},
    addCommandListener: () => () => {},
  };
}

function createUnavailableDownloader(): NativeDownloaderModule {
  return {
    available: () => false,
    download: unavailable('downloader.download'),
    remove: unavailable('downloader.remove'),
    addProgressListener: () => () => {},
  };
}

function createPlayer(): NativePlayerModule {
  const module = NativeModules.SincPlayer;
  if (!module) return createUnavailablePlayer();
  const emitter = new NativeEventEmitter(module);

  return {
    available: () => true,
    load: (trackId, uri, mimeType, headers, metadata) =>
      module.load(trackId, uri, mimeType ?? null, headers ?? null, metadata ?? null),
    prepareNext:
      typeof module.prepareNext === 'function'
        ? (trackId, uri, mimeType, metadata) =>
            module.prepareNext(trackId, uri, mimeType ?? null, metadata ?? null)
        : undefined,
    clearNext: typeof module.clearNext === 'function' ? () => module.clearNext() : undefined,
    setCrossfade:
      typeof module.setCrossfade === 'function'
        ? (settings) => module.setCrossfade(settings)
        : undefined,
    preloadStream:
      typeof module.preloadStream === 'function'
        ? (uri, mimeType, maxBytes) => module.preloadStream(uri, mimeType ?? null, maxBytes ?? 0)
        : undefined,
    cancelPreload:
      typeof module.cancelPreload === 'function'
        ? (uri: string) => module.cancelPreload(uri)
        : undefined,
    cancelPreloads:
      typeof module.cancelPreloads === 'function' ? () => module.cancelPreloads() : undefined,
    getMetrics: typeof module.getMetrics === 'function' ? () => module.getMetrics() : undefined,
    play: () => module.play(),
    pause: () => module.pause(),
    seekTo: (positionMs) => module.seekTo(positionMs),
    stop: () => module.stop(),
    requestNotificationPermission: () => module.requestNotificationPermission(),
    getState: () => module.getState(),
    setFavorite: (favorite) => module.setFavorite(favorite),
    setLyricLine:
      typeof module.setLyricLine === 'function'
        ? (line: string | null) => module.setLyricLine(line)
        : undefined,
    addProgressListener: (listener: (e: NativeProgressEvent) => void) => {
      const sub = emitter.addListener('SincPlayerProgress', listener);
      return () => sub.remove();
    },
    addCompletionListener: (listener: (trackId: string) => void) => {
      // Native emits { trackId }; unwrap to the string contract in types.ts.
      const sub = emitter.addListener('SincPlayerCompletion', (event: { trackId?: string }) =>
        listener(event?.trackId ?? '')
      );
      return () => sub.remove();
    },
    addErrorListener: (listener: (message: string, trackId?: string) => void) => {
      // Native emits { message, trackId }; unwrap to the contract in types.ts.
      const sub = emitter.addListener(
        'SincPlayerError',
        (event: { message?: string; trackId?: string }) =>
          listener(event?.message ?? 'Playback error', event?.trackId ?? undefined)
      );
      return () => sub.remove();
    },
    addStateListener: (listener: (event: NativePlaybackState) => void) => {
      const sub = emitter.addListener('SincPlayerState', listener);
      return () => sub.remove();
    },
    addCommandListener: (listener: (event: NativePlayerCommandEvent) => void) => {
      const sub = emitter.addListener(
        'SincPlayerCommand',
        (event: { command: string; trackId?: string }) =>
          listener({ command: event.command as NativePlayerCommand, trackId: event.trackId })
      );
      return () => sub.remove();
    },
    addMetricsListener:
      typeof module.addMetricsListener === 'function'
        ? (listener: (event: NativePlaybackMetrics) => void) => {
            const sub = emitter.addListener('SincPlayerMetrics', listener);
            return () => sub.remove();
          }
        : undefined,
  };
}

function createDownloader(): NativeDownloaderModule {
  const module = NativeModules.SincDownloader;
  if (!module) return createUnavailableDownloader();
  const emitter = new NativeEventEmitter(module);

  return {
    available: () => true,
    download: (jobId, url, headers, destinationFileName, metadata, resumePart) =>
      module.download(
        jobId,
        url,
        headers ?? null,
        destinationFileName ?? null,
        metadata ?? null,
        Boolean(resumePart)
      ),
    remove: (jobId, fileName, publicFileName, publishedUri) =>
      module.remove(jobId, fileName ?? null, publicFileName ?? null, publishedUri ?? null),
    recover:
      typeof module.recoverJob === 'function'
        ? (jobId: string) => module.recoverJob(jobId)
        : undefined,
    ack: typeof module.ackJob === 'function' ? (jobId: string) => module.ackJob(jobId) : undefined,
    republish:
      typeof module.republish === 'function'
        ? (jobId: string) => module.republish(jobId)
        : undefined,
    comparePublicCopy:
      typeof module.comparePublicCopy === 'function'
        ? (localUri, publishedUri, publishedName) =>
            module.comparePublicCopy(localUri, publishedUri ?? null, publishedName ?? null)
        : undefined,
    releasePrivateCopy:
      typeof module.releasePrivateCopy === 'function'
        ? (privateUri, publicUri) => module.releasePrivateCopy(privateUri, publicUri)
        : undefined,
    publicCopyExists:
      typeof module.publicCopyExists === 'function'
        ? (publicUri) => module.publicCopyExists(publicUri)
        : undefined,
    repairTags:
      typeof module.repairTags === 'function'
        ? (uris, song) => module.repairTags(uris, song)
        : undefined,
    addProgressListener: (listener: (e: NativeDownloadProgress) => void) => {
      const sub = emitter.addListener('SincDownloadProgress', listener);
      return () => sub.remove();
    },
  };
}

function createUnavailableYt(): NativeYtModule {
  return {
    available: () => false,
    resolveStream: unavailable('yt.resolveStream'),
    resolveByQuery: unavailable('yt.resolveByQuery'),
    prefetch: unavailable('yt.prefetch'),
    download: unavailable('yt.download'),
    remove: unavailable('yt.remove'),
  };
}

function createYt(): NativeYtModule {
  const module = NativeModules.SincYt;
  if (!module) return createUnavailableYt();
  return {
    available: () => true,
    resolveStream: (url) => module.resolveStream(url),
    resolveByQuery: (artist, title, durationMs) =>
      module.resolveByQuery(artist, title, durationMs ?? 0),
    cancelResolve:
      typeof module.cancelResolve === 'function'
        ? (artist, title, durationMs) => module.cancelResolve(artist, title, durationMs ?? 0)
        : undefined,
    warmEngine: typeof module.warmEngine === 'function' ? () => module.warmEngine() : undefined,
    prefetch: (artist, title, durationMs) => module.prefetch(artist, title, durationMs ?? 0),
    download: (
      jobId: string,
      query: string,
      destinationFileName: string,
      expectedDurationMs: number | null,
      mediaUrl?: string | null,
      title?: string | null,
      resumePart?: boolean,
      artist?: string | null,
      album?: string | null,
      artworkUrl?: string | null,
      publicFileName?: string | null,
      previewUrl?: string | null,
      quality?: string | null,
      downloadFolder?: string | null,
      downloadPermission?: string | null,
      downloadLicense?: string | null
    ) =>
      module.download(
        jobId,
        query,
        destinationFileName,
        expectedDurationMs ?? 0,
        mediaUrl ?? null,
        title ?? null,
        Boolean(resumePart),
        artist ?? null,
        album ?? null,
        artworkUrl ?? null,
        publicFileName ?? null,
        previewUrl ?? null,
        quality ?? null,
        downloadFolder ?? null,
        downloadPermission ?? null,
        downloadLicense ?? null
      ),
    // Older native builds lack `remove`; JS feature-detects before calling.
    remove:
      typeof module.remove === 'function'
        ? (fileName: string, publicFileName?: string, publishedUri?: string) =>
            publishedUri
              ? module.remove(fileName, publicFileName ?? null, publishedUri)
              : module.remove(fileName, publicFileName ?? null)
        : undefined,
  };
}

function createUnavailableCanvas(): NativeCanvasModule {
  return {
    available: () => false,
    cache: unavailable('canvas.cache'),
    clip: unavailable('canvas.clip'),
    keep: async () => null,
    remove: unavailable('canvas.remove'),
    local: async () => null,
    list: async () => [],
    stats: async () => ({ canvasBytes: 0, count: 0 }),
  };
}

function createCanvas(): NativeCanvasModule {
  const module = NativeModules.SincCanvas;
  if (!module) return createUnavailableCanvas();
  return {
    available: () => true,
    cache: (url, key) => module.cache(url, key),
    clip: (url, userAgent, key, startMs, durationMs) =>
      module.clip(url, userAgent, key, startMs, durationMs),
    clearRecent: async () => {
      await module.clearRecent?.();
    },
    keep: async (key) => (await module.keep(key)) ?? null,
    remove: (key) => module.remove(key),
    local: async (key: string) => {
      const raw = (await module.local(key)) as NativeCanvasAsset | null;
      return raw ?? null;
    },
    list: async () => Array.from((await module.list()) ?? []) as NativeCanvasAsset[],
    stats: async () => {
      const raw = (await module.stats()) as NativeCanvasStorageStats;
      return {
        canvasBytes: Number(raw?.canvasBytes ?? 0),
        count: Number(raw?.count ?? 0),
      };
    },
  };
}

function createUnavailableDownloadActions(): NativeDownloadActionsModule {
  return {
    available: () => false,
    pause: unavailable('downloads.pause'),
    cancel: unavailable('downloads.cancel'),
    addActionListener: () => () => {},
    addYtProgressListener: () => () => {},
    addStageListener: () => () => {},
  };
}

function createDownloadActions(): NativeDownloadActionsModule {
  const module = NativeModules.SincDownloadActions;
  if (!module) return createUnavailableDownloadActions();
  const emitter = new NativeEventEmitter(module);
  return {
    available: () => true,
    pause: (jobId) => module.pause(jobId),
    cancel: (jobId) => module.cancel(jobId),
    sleep: typeof module.sleep === 'function' ? (ms) => module.sleep(ms) : undefined,
    addActionListener: (listener: (event: NativeDownloadActionEvent) => void) => {
      const sub = emitter.addListener('SincDownloadAction', listener);
      return () => sub.remove();
    },
    addYtProgressListener: (listener: (event: NativeYtProgressEvent) => void) => {
      const sub = emitter.addListener('SincYtProgress', listener);
      return () => sub.remove();
    },
    addStageListener: (listener: (event: NativeDownloadStageEvent) => void) => {
      const sub = emitter.addListener('SincDownloadStage', listener);
      return () => sub.remove();
    },
  };
}

function createHttp(): NativeHttpModule {
  const module = NativeModules.SincHttp;
  if (!module) {
    return {
      available: () => false,
      get: unavailable('http.get'),
    };
  }
  return {
    available: () => true,
    get: (url, userAgent, accept, timeoutMs, headers) =>
      module.get(url, userAgent, accept ?? null, timeoutMs ?? 10_000, headers ?? null),
    post:
      typeof module.post === 'function'
        ? (url, userAgent, accept, timeoutMs, headers, body) =>
            module.post(url, userAgent, accept ?? null, timeoutMs, headers ?? null, body)
        : undefined,
  };
}

function createAudioOutput(): NativeAudioOutputModule {
  const module = NativeModules.SincAudioOutput;
  if (!module) {
    return {
      available: () => false,
      getOutputs: unavailable('audioOutput.getOutputs'),
      setOutput: unavailable('audioOutput.setOutput'),
    };
  }
  return {
    available: () => true,
    getOutputs: async () => {
      const raw = (await module.getOutputs()) as AudioOutputDevice[];
      // Native returns a WritableArray that arrives as an array-like with a
      // non-standard prototype in some bridge modes; copy into a plain array.
      return Array.from(raw ?? []);
    },
    setOutput: (deviceId) => module.setOutput(deviceId),
  };
}

function createBackup(): NativeBackupModule {
  const module = NativeModules.SincBackup;
  if (!module) {
    return {
      available: () => false,
      saveBackup: unavailable('backup.saveBackup'),
      readBackup: unavailable('backup.readBackup'),
      scanDownloadedFiles: unavailable('backup.scanDownloadedFiles'),
      getStorageStats: unavailable('backup.getStorageStats'),
      clearDownloadCache: unavailable('backup.clearDownloadCache'),
      pickImage: () => Promise.resolve(null),
      getStoragePermissionStatus: unavailable('backup.getStoragePermissionStatus'),
      requestStoragePermission: unavailable('backup.requestStoragePermission'),
      pickBackupFile: unavailable('backup.pickBackupFile'),
      saveBackupWithPicker: unavailable('backup.saveBackupWithPicker'),
      restoreCustomAvatar: async () => null,
    };
  }
  return {
    available: () => true,
    saveBackup: (jsonString, everyCopy) => module.saveBackup(jsonString, everyCopy),
    readBackup: (copy) => module.readBackup(copy),
    scanDownloadedFiles: async () => {
      const raw = await module.scanDownloadedFiles();
      return Array.from(raw ?? []) as ScannedAudioFile[];
    },
    getStorageStats: () => module.getStorageStats(),
    clearDownloadCache: () => module.clearDownloadCache(),
    pickImage: () => (module.pickImage ? module.pickImage() : Promise.resolve(null)),
    ...(typeof module.pickPlaylistCover === 'function'
      ? {
          pickPlaylistCover: () => module.pickPlaylistCover(),
          readPlaylistCover: (address: string) => module.readPlaylistCover(address),
          restorePlaylistCover: (base64: string) => module.restorePlaylistCover(base64),
          keepPlaylistCovers: (addresses: string[]) => module.keepPlaylistCovers(addresses),
        }
      : {}),
    getStoragePermissionStatus: () => module.getStoragePermissionStatus(),
    requestStoragePermission: () => module.requestStoragePermission(),
    pickBackupFile: () => module.pickBackupFile(),
    saveBackupWithPicker: (jsonString: string) => module.saveBackupWithPicker(jsonString),
    readAvatarThumbnail:
      typeof module.readAvatarThumbnail === 'function'
        ? (maxSize: number) => module.readAvatarThumbnail(maxSize) as Promise<string | null>
        : undefined,
    restoreCustomAvatar: async (base64: string) => {
      if (typeof module.restoreCustomAvatar !== 'function') return null;
      const result = (await module.restoreCustomAvatar(base64)) as string | null;
      return typeof result === 'string' && result.length > 0 ? result : null;
    },
  };
}

function createUnavailableUpdate(): NativeUpdateModule {
  return {
    available: () => false,
    getSavedDownload: unavailable('update.getSavedDownload'),
    downloadApk: unavailable('update.downloadApk'),
    installApk: unavailable('update.installApk'),
    addProgressListener: () => () => {},
  };
}

function createUpdate(): NativeUpdateModule {
  const module = NativeModules.SincUpdate;
  if (!module) return createUnavailableUpdate();
  const emitter = new NativeEventEmitter(module);
  return {
    available: () => true,
    getSavedDownload: (expectedSha256, versionName) =>
      module.getSavedDownload(expectedSha256, versionName),
    downloadApk: (url, expectedSha256, versionName) =>
      module.downloadApk(url, expectedSha256, versionName),
    installApk: () => module.installApk(),
    addProgressListener: (listener) => {
      const sub = emitter.addListener('SincUpdateProgress', listener);
      return () => sub.remove();
    },
  };
}

function createUnavailableDisplay(): NativeDisplayModule {
  return {
    available: () => false,
    getInfo: unavailable('display.getInfo'),
    setPreferredModeId: unavailable('display.setPreferredModeId'),
  };
}

function createDisplay(): NativeDisplayModule {
  const module = NativeModules.SincDisplay;
  if (!module) return createUnavailableDisplay();
  return {
    available: () => true,
    getInfo: async () => {
      const raw = (await module.getInfo()) as NativeDisplayInfo;
      // WritableArray arrives as an array-like in some bridge modes; copy it.
      return {
        currentModeId: Number(raw?.currentModeId ?? 0),
        refreshRate: Number(raw?.refreshRate ?? 0),
        modes: Array.from(raw?.modes ?? []),
        powerSaveMode: Boolean(raw?.powerSaveMode),
        lowRamDevice: Boolean(raw?.lowRamDevice),
        totalMemoryMb: Number(raw?.totalMemoryMb ?? 0),
        maxCpuMhz: Number(raw?.maxCpuMhz ?? 0),
        thermalStatus: Number(raw?.thermalStatus ?? 0),
      };
    },
    setPreferredModeId: (modeId) => module.setPreferredModeId(modeId),
  };
}

/**
 * Access point for the native modules. Falls back to throwing stubs when the
 * native side is not linked, so JS code and tests can always import it safely.
 */
export const nativeBridge: NativeBridge = {
  player: createPlayer(),
  downloader: createDownloader(),
  yt: createYt(),
  downloads: createDownloadActions(),
  http: createHttp(),
  audioOutput: createAudioOutput(),
  backup: createBackup(),
  update: createUpdate(),
  display: createDisplay(),
  canvas: createCanvas(),
};
