/**
 * Turns what happens in the app into notifications: the list behind the bell,
 * and the cards on the phone that only the app can word. A download is over
 * when the app gives up or is done, not when one of its attempts ends.
 */
import {
  awaitedConnection,
  isDownloadInProgress,
  useDownloadsStore,
  waitsForConnection,
} from '../../services/library/downloadsStore';
import { useUpdateStore } from '../updates/updateStore';
import { usePreferencesStore } from '../preferences/preferencesStore';
import { useNotificationStore } from './notificationStore';
import { DownloadBatch, newsOf, type FinishedBatch } from './downloadBatch';
import { useBackupStore } from '../../services/backup/backupService';
import { nativeBridge } from '../../services/native';
import { sincNotifications } from '../../services/notifications';
import { playerService } from '../../services/player/PlayerService';
import { APP_VERSION, isVersionOlder, latestReleaseUrl } from '../../services/updates/appUpdates';
import { toast } from '../../ui/components/Overlays';

const UPDATE_ID = 'update-';

let started = false;
let lookPlanned = false;
let toldQueue = '';
const batch = new DownloadBatch({
  inProgress: (record) => isDownloadInProgress(record.phase),
  waits: waitsForConnection,
  awaited: awaitedConnection,
});

function announceBatch(finished: FinishedBatch): void {
  const news = newsOf(finished);
  if (news.failed) {
    toast(news.jobId ? `Download failed: ${finished.failed[0]?.track.title}` : news.title, 'error');
  }
  if (!usePreferencesStore.getState().notifications.downloads) return;
  const id = news.jobId ?? `batch-${Date.now()}`;
  useNotificationStore.getState().add({
    id: `download-${id}`,
    kind: 'download',
    title: news.title,
    body: news.body,
    action: { type: 'downloads' },
  });
  const track = news.jobId ? [...finished.completed, ...finished.failed][0]?.track : undefined;
  void sincNotifications
    .showDownloadResult({
      key: id,
      title: news.title,
      text: news.body,
      artist: track?.artists[0]?.name,
      artworkUrl: track?.artworkUrl,
    })
    .catch(() => undefined);
}

function lookAtDownloads(): void {
  lookPlanned = false;
  // Restoring a backup must not replay old downloads as news.
  if (useBackupStore.getState().isRestoring) return;
  const { downloads, pausedIds } = useDownloadsStore.getState();
  const { queue, started: begun, finished } = batch.observe(downloads, pausedIds);
  // Someone who downloads before playing anything was never asked.
  if (begun) void nativeBridge.player.requestNotificationPermission().catch(() => undefined);
  const told = JSON.stringify(queue);
  if (told !== toldQueue) {
    toldQueue = told;
    void sincNotifications
      .setDownloadQueue(queue.left, queue.state, queue.waiting)
      .catch(() => undefined);
  }
  if (finished) announceBatch(finished);
}

/** One release is one entry: deleted means deleted, and installed means gone. */
function syncUpdate(): void {
  const { softStatus, latest } = useUpdateStore.getState();
  const list = useNotificationStore.getState();
  for (const { id } of list.notifications) {
    if (id.startsWith(UPDATE_ID) && !isVersionOlder(APP_VERSION, id.slice(UPDATE_ID.length))) {
      list.remove(id);
    }
  }
  if (softStatus !== 'available' || !latest) return;
  if (!usePreferencesStore.getState().notifications.updates) return;
  if (list.updateShown === latest.versionName) return;
  useNotificationStore.setState({ updateShown: latest.versionName });
  list.add({
    id: `${UPDATE_ID}${latest.versionName}`,
    kind: 'update',
    title: `Sinc ${latest.versionName} is available`,
    body: 'Tap to see what is new and update.',
    action: { type: 'updates' },
  });
}

/** The phone needs the choices for when the app is closed. */
function shareChoices(): void {
  const { updates, downloads } = usePreferencesStore.getState().notifications;
  void sincNotifications
    .configure({ version: APP_VERSION, feed: latestReleaseUrl, updates, downloads })
    .catch(() => undefined);
}

/** Idempotent; safe to call from the app root on every mount. */
export function initNotificationCenter(): void {
  if (started) return;
  started = true;

  shareChoices();
  usePreferencesStore.subscribe(shareChoices);

  // Downloads that ended before this start are old news.
  batch.reset(useDownloadsStore.getState().downloads);
  lookAtDownloads();
  useDownloadsStore.subscribe((state, previous) => {
    if (useBackupStore.getState().isRestoring) {
      batch.reset(state.downloads);
      return;
    }
    if (state.downloads === previous.downloads && state.pausedIds === previous.pausedIds) return;
    // One change is often several updates in a row; look when they are through.
    if (lookPlanned) return;
    lookPlanned = true;
    void Promise.resolve().then(lookAtDownloads);
  });

  syncUpdate();
  useUpdateStore.subscribe((state, previous) => {
    if (state.softStatus !== previous.softStatus || state.latest !== previous.latest) syncUpdate();
  });
  // A backup can bring back entries about versions installed long ago.
  useBackupStore.subscribe((state, previous) => {
    if (previous.isRestoring && !state.isRestoring) syncUpdate();
  });
  playerService.addTrackSkippedListener((skipped) => {
    toast(`Skipped "${skipped.title}": it could not be played`, 'error');
  });
}
