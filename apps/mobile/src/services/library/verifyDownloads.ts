/**
 * "Verify all songs" on the Downloads page: goes through the saved songs and
 * tries again whatever is missing from them. What is there stays untouched, and
 * so does what the listener removed or turned off.
 */
import { create } from 'zustand';
import { findLostCanvases, hasLyrics } from '../backup/restoredDownloads';
import { forgetCanvasFailure } from '../canvas/canvasFailureCache';
import { canvasStorageKey } from '../canvas/canvasIdentity';
import { forgetNothingFound } from '../canvas/musicVideoCanvas';
import { nativeBridge } from '../native';
import { refusalPause } from '../providers/ytmusic';
import { coverForSystem } from '../../api/artwork';
import type { OptionalAssetInfo } from './downloadAssets';
import { useDownloadPreferences } from './downloadPreferences';
import {
  albumNameOf,
  queueCleanupTask,
  refreshConnection,
  useDownloadsStore,
  type DownloadRecord,
} from './downloadsStore';
import { isNearPlayback, recheckDownloadedFile } from './storedCopies';

/** Many videos in a row look like a robot to YouTube. */
const BETWEEN_VIDEOS_MS = 1_500;

export interface VerifyResult {
  checked: number;
  canvases: number;
  lyrics: number;
  info: number;
  /** Still without a Canvas, or without lyrics. */
  noCanvas: number;
  noLyrics: number;
  noInfo: number;
  /** Not touched because they are playing. */
  playing: number;
  gone: number;
  /** Why it ended early. */
  stopped?: 'user' | 'connection';
  youTubePaused?: boolean;
}

interface VerifyState {
  running: boolean;
  done: number;
  total: number;
  title: string;
  result: VerifyResult | null;
}

export const useVerifyDownloads = create<VerifyState>(() => ({
  running: false,
  done: 0,
  total: 0,
  title: '',
  result: null,
}));

let stopRequested = false;

export function stopVerifying(): void {
  stopRequested = true;
}

const recordOf = (jobId: string): DownloadRecord | undefined =>
  useDownloadsStore
    .getState()
    .downloads.find((record) => record.jobId === jobId && record.phase === 'completed');

/** Missing, and wanted: not removed by hand, and turned on. */
function isMissing(info: OptionalAssetInfo | undefined, wanted: boolean): boolean {
  if (info?.state === 'failed' || info?.state === 'unavailable' || info?.state === 'waiting') {
    return true;
  }
  return wanted && (info === undefined || info.state === 'disabled');
}

const lyricsMissing = (record: DownloadRecord): boolean =>
  record.lyricsAsset?.state === 'downloaded'
    ? !hasLyrics(record.track.id)
    : isMissing(record.lyricsAsset, useDownloadPreferences.getState().downloadLyrics);

const canvasMissing = (record: DownloadRecord): boolean =>
  isMissing(record.canvasAsset, useDownloadPreferences.getState().downloadCanvas);

/** Every copy of the song that has to stay the same as the others. */
function copiesOf({ localUri, publishedUri, privateCopy, copiesDiffer }: DownloadRecord): string[] {
  if (copiesDiffer) return [publishedUri ?? localUri ?? ''].filter(Boolean);
  return [...new Set([localUri, publishedUri, privateCopy])].filter((uri) => uri !== undefined);
}

async function repairInfo(jobId: string, result: VerifyResult): Promise<void> {
  const repair = nativeBridge.downloader.repairTags;
  if (!repair) return;
  await queueCleanupTask(jobId, async () => {
    const record = recordOf(jobId);
    if (!record) return;
    const { track } = record;
    // Changing the file now would interrupt the song.
    if (isNearPlayback(track.id)) {
      result.playing += 1;
      return;
    }
    const answer = await repair(copiesOf(record), {
      title: track.title,
      artist: track.artists[0]?.name ?? 'Unknown Artist',
      album: albumNameOf(track),
      artworkUrl: coverForSystem(track.artworkUrl, 1000),
    }).catch(() => null);
    if (answer?.status === 'ok') return;
    if (answer?.status !== 'fixed') {
      result.noInfo += 1;
      return;
    }
    result.info += 1;
    useDownloadsStore.setState(({ downloads }) => ({
      downloads: downloads.map((entry) =>
        entry.jobId === jobId ? { ...entry, sizeBytes: answer.sizeBytes } : entry
      ),
    }));
  });
}

async function verify(result: VerifyResult, pauseMs: number): Promise<void> {
  await findLostCanvases();
  const jobs = useDownloadsStore
    .getState()
    .downloads.filter((record) => record.phase === 'completed' && record.localUri);
  useVerifyDownloads.setState({ total: jobs.length });
  const { retryLyricsAsset, retryCanvasAsset } = useDownloadsStore.getState();
  for (const [index, { jobId, track }] of jobs.entries()) {
    if (stopRequested) {
      result.stopped = 'user';
      return;
    }
    if ((await refreshConnection()) !== null) {
      result.stopped = 'connection';
      return;
    }
    useVerifyDownloads.setState({ done: index, title: track.title });
    await recheckDownloadedFile(track.id);
    let record = recordOf(jobId);
    if (!record) {
      result.gone += 1;
      continue;
    }
    result.checked += 1;
    await repairInfo(jobId, result);
    record = recordOf(jobId);
    if (record && !stopRequested && lyricsMissing(record)) {
      await retryLyricsAsset(jobId);
      const found = recordOf(jobId)?.lyricsAsset?.state === 'downloaded';
      result[found ? 'lyrics' : 'noLyrics'] += 1;
    }
    record = recordOf(jobId);
    if (record && !stopRequested && canvasMissing(record)) {
      forgetNothingFound(track.id);
      forgetCanvasFailure(canvasStorageKey(track));
      await retryCanvasAsset(jobId);
      const found = recordOf(jobId)?.canvasAsset?.state === 'downloaded';
      result[found ? 'canvases' : 'noCanvas'] += 1;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}

/** Runs once at a time; goes on when the page is closed. */
export async function startVerifying(pauseMs = BETWEEN_VIDEOS_MS): Promise<void> {
  if (useVerifyDownloads.getState().running) return;
  stopRequested = false;
  const result: VerifyResult = {
    checked: 0,
    canvases: 0,
    lyrics: 0,
    info: 0,
    noCanvas: 0,
    noLyrics: 0,
    noInfo: 0,
    playing: 0,
    gone: 0,
  };
  useVerifyDownloads.setState({ running: true, done: 0, total: 0, title: '', result: null });
  try {
    await verify(result, pauseMs);
  } catch (error) {
    console.warn('Sinc could not verify every song:', error);
    result.stopped = 'connection';
  } finally {
    result.youTubePaused = refusalPause() > 0;
    useVerifyDownloads.setState({ running: false, result });
  }
}

const count = (amount: number, one: string, many = `${one}s`): string =>
  `${amount} ${amount === 1 ? one : many}`;

/** The outcome in a few plain sentences. */
export function verifySummary(result: VerifyResult): string {
  const list = (parts: [number, string][]) =>
    parts
      .filter(([amount]) => amount > 0)
      .map(([, text]) => text)
      .join(', ');
  const added = list([
    [result.canvases, count(result.canvases, 'Canvas', 'Canvases')],
    [result.lyrics, `lyrics for ${count(result.lyrics, 'song')}`],
    [result.info, `song info for ${count(result.info, 'song')}`],
  ]);
  const missing = list([
    [result.noCanvas, count(result.noCanvas, 'Canvas', 'Canvases')],
    [result.noLyrics, `lyrics for ${count(result.noLyrics, 'song')}`],
    [result.noInfo, `song info for ${count(result.noInfo, 'song')}`],
  ]);
  return [
    `Checked ${count(result.checked, 'song')}.`,
    added ? `Added ${added}.` : missing ? '' : 'Nothing was missing.',
    missing ? `Still missing: ${missing}.` : '',
    result.gone > 0 ? `${count(result.gone, 'file')} no longer on this phone.` : '',
    result.playing > 0 ? 'Songs playing now were left alone.' : '',
    result.youTubePaused
      ? `YouTube is taking a break. Try again in ${Math.max(1, Math.ceil(refusalPause() / 60_000))} min.`
      : '',
    result.stopped === 'connection' ? 'It ended early because the connection was lost.' : '',
    result.stopped === 'user' ? 'You stopped it early.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
