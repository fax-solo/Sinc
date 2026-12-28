import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { Text } from '../components/Text';
import { SettingsGroup, SettingsPage, SettingsRow, ToggleRow } from '../components/Settings';
import { colors, spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import { nativeBridge } from '../../services/native';
import {
  saveBackupToDevice,
  saveBackupWithPicker,
  readBackupFromDevice,
  readBackupFromPicker,
  restoreFromBackup,
  getBackupStorageAccess,
  requestBackupStorageAccess,
  formatRestoreSummary,
  backupIncludesHistory,
  setBackupIncludesHistory,
  useBackupStore,
  type SincBackupPayload,
} from '../../services/backup/backupService';
import { ConfirmDialog, toast } from '../components/Overlays';
import { formatBytes } from '../../utils/format';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import {
  describeAudioQuality,
  useDownloadPreferences,
} from '../../services/library/downloadPreferences';
import { canvasStorageStats, clearAllCanvasAssets } from '../../services/canvas/canvasAssets';
import { retainLyricsPins, lyricsStorageBytes } from '../../services/lyrics/lyricsStore';
import { selectCurrentTrack } from '../../services/player/playerStore';
import type { RootStackParamList } from '../../app/navigation/types';

type PendingStorageAction = 'backup' | 'restore' | 'scan';
type PendingAssetRemoval = 'lyrics' | 'canvas' | null;

export function StorageDownloadsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const profile = useProfileStore();
  const downloadPrefs = useDownloadPreferences();
  const downloads = useDownloadsStore((state) => state.downloads);
  const removeLyricsAsset = useDownloadsStore((state) => state.removeLyricsAsset);
  const removeCanvasAsset = useDownloadsStore((state) => state.removeCanvasAsset);
  const currentTrackId = useVisiblePlayer(selectCurrentTrack)?.id ?? null;

  const isSaving = useBackupStore((s) => s.isSaving);
  const isRestoring = useBackupStore((s) => s.isRestoring);
  const lastBackupTime = useBackupStore((s) => s.lastBackupTime);
  const [permissionAction, setPermissionAction] = useState<PendingStorageAction | null>(null);
  const [pendingAssetRemoval, setPendingAssetRemoval] = useState<PendingAssetRemoval>(null);
  const [includeHistory, setIncludeHistory] = useState(backupIncludesHistory());
  const [canvasStats, setCanvasStats] = useState({ canvasBytes: 0, count: 0 });

  const [storageStats, setStorageStats] = useState({
    usedBytes: 0,
    totalBytes: 0,
    freeBytes: 0,
    sincBytes: 0,
    songCount: 0,
    temporaryBytes: 0,
  });

  const refreshStats = () => {
    if (nativeBridge.backup.available()) {
      void nativeBridge.backup
        .getStorageStats()
        .then((stats) => {
          if (stats && stats.totalBytes > 0) {
            setStorageStats(stats);
          }
        })
        .catch(() => {});
    }
  };
  useEffect(refreshStats, []);

  // Canvas bytes live in native app storage; refresh whenever a download row
  // changes (asset added/removed) so the breakdown is never stale.
  useEffect(() => {
    void canvasStorageStats().then(setCanvasStats);
  }, [downloads]);

  const audioBytes = useMemo(
    () =>
      downloads
        .filter((record) => record.phase === 'completed')
        .reduce((sum, record) => sum + (record.sizeBytes ?? 0), 0),
    [downloads]
  );
  const lyricsBytes = lyricsStorageBytes();
  const downloadedLyricsCount = useMemo(
    () => downloads.filter((record) => record.lyricsAsset?.state === 'downloaded').length,
    [downloads]
  );
  const totalOfflineBytes = audioBytes + lyricsBytes + canvasStats.canvasBytes;

  const hasStorageStats = storageStats.totalBytes > 0;
  const percentage = hasStorageStats
    ? Math.min(
        100,
        Math.round((storageStats.usedBytes / Math.max(1, storageStats.totalBytes)) * 100)
      )
    : 0;

  const handleClearCache = async () => {
    try {
      const { freedBytes } = await nativeBridge.backup.clearDownloadCache();
      toast(
        freedBytes > 0 ? `Freed ${formatBytes(freedBytes)}` : 'There was nothing to clear',
        'success'
      );
    } catch {
      toast('Could not clear the temporary files. Try again.', 'error');
    }
    refreshStats();
  };

  const removeSavedLyrics = async () => {
    setPendingAssetRemoval(null);
    let removed = 0;
    let kept = 0;
    for (const record of downloads) {
      if (record.lyricsAsset?.state !== 'downloaded') continue;
      // Never yank the lyrics out from under the song that is playing now.
      if (record.track.id === currentTrackId) {
        kept += 1;
        continue;
      }
      await removeLyricsAsset(record.jobId).catch(() => undefined);
      removed += 1;
    }
    // Pins without a download row would otherwise keep entries forever, while
    // the playing track's pin is retained.
    retainLyricsPins(
      downloads
        .filter((record) => record.lyricsAsset?.state === 'downloaded')
        .map((record) => record.track.id)
    );
    toast(
      removed > 0
        ? `Removed lyrics from ${removed} download${removed === 1 ? '' : 's'}${
            kept > 0 ? ` · kept the playing track` : ''
          }`
        : kept > 0
          ? 'The playing track keeps its lyrics until playback stops'
          : 'No saved lyrics to remove',
      'success'
    );
  };

  const removeSavedCanvas = async () => {
    setPendingAssetRemoval(null);
    let removed = 0;
    let kept = 0;
    for (const record of downloads) {
      if (!record.canvasUri && record.canvasAsset?.state !== 'downloaded') continue;
      if (record.track.id === currentTrackId) {
        kept += 1;
        continue;
      }
      await removeCanvasAsset(record.jobId).catch(() => undefined);
      removed += 1;
    }
    // Orphaned files (e.g. an interrupted registry update) are cleaned too,
    // except the playing track's file which the player may still hold open.
    const playingCanvas = downloads.find(
      (record) => record.track.id === currentTrackId && record.canvasUri
    );
    if (!playingCanvas) await clearAllCanvasAssets().catch(() => 0);
    setCanvasStats(await canvasStorageStats());
    toast(
      removed > 0
        ? `Removed Canvas from ${removed} download${removed === 1 ? '' : 's'}${
            kept > 0 ? ` · kept the playing track` : ''
          }`
        : kept > 0
          ? 'The playing track keeps its Canvas until playback stops'
          : 'Downloaded Canvas removed',
      'success'
    );
  };

  const restoreAndToast = async (payload: SincBackupPayload) => {
    const success = await restoreFromBackup(payload, { announce: false });
    if (success) {
      const summary = useBackupStore.getState().lastRestoreSummary;
      toast(
        summary
          ? formatRestoreSummary(summary)
          : 'Successfully restored library, profile and downloads!',
        'success'
      );
    } else {
      toast('Failed to restore from backup', 'error');
    }
  };

  const runPickerBackup = async () => {
    const res = await saveBackupWithPicker();
    if (res.success) {
      toast('Backup saved to the selected file', 'success');
    } else if (!res.cancelled) {
      toast('Could not save the backup file', 'error');
    }
  };

  const runPickerRestore = async () => {
    const result = await readBackupFromPicker();
    if (result.cancelled) return;
    if (!result.payload) {
      toast(result.error ?? 'Could not read the selected backup file', 'error');
      return;
    }
    await restoreAndToast(result.payload);
  };

  const runStorageAction = async (action: PendingStorageAction, hasAccess: boolean) => {
    if (action === 'backup') {
      if (!hasAccess) {
        await runPickerBackup();
        return;
      }
      const res = await saveBackupToDevice();
      if (res.success) {
        toast('Backup saved successfully to Music/Sinc', 'success');
      } else if (res.errorCode === 'STORAGE_PERMISSION_REQUIRED') {
        await runPickerBackup();
      } else {
        toast('Backup completed', 'default');
      }
      return;
    }

    if (action === 'restore') {
      if (!hasAccess) {
        await runPickerRestore();
        return;
      }
      const backup = await readBackupFromDevice();
      if (!backup) {
        toast('No existing backup found in Music/Sinc', 'error');
        return;
      }
      await restoreAndToast(backup);
      return;
    }

    if (!hasAccess) {
      toast('Storage access is required to scan Music/Sinc', 'error');
      return;
    }
    if (nativeBridge.backup.available()) {
      try {
        const files = await nativeBridge.backup.scanDownloadedFiles();
        toast(`Found ${files.length} songs in Music/Sinc`, 'success');
      } catch {
        toast('Scanned Music/Sinc folder', 'default');
      }
    } else {
      toast('Scanned Music/Sinc folder', 'default');
    }
  };

  const startStorageAction = async (action: PendingStorageAction) => {
    const status = await getBackupStorageAccess();
    if (status && !status.granted) {
      setPermissionAction(action);
      return;
    }
    await runStorageAction(action, status?.granted ?? true);
  };

  const handleAllowStorage = async () => {
    const action = permissionAction;
    setPermissionAction(null);
    if (!action) return;
    const granted = await requestBackupStorageAccess();
    await runStorageAction(action, granted);
  };

  const handleBackupNow = () => startStorageAction('backup');
  const handleRestoreNow = () => startStorageAction('restore');
  const handleScanMusic = () => startStorageAction('scan');

  const offline = [
    { label: 'Music', bytes: audioBytes, color: colors.accent },
    { label: 'Lyrics', bytes: lyricsBytes, color: '#B27BFF' },
    { label: 'Canvas', bytes: canvasStats.canvasBytes, color: '#3DD9F5' },
  ];

  return (
    <SettingsPage title="Storage and backup" onBack={() => navigation.goBack()}>
      <SettingsGroup plain>
        <View
          style={{
            borderRadius: 24,
            backgroundColor: colors.glass,
            padding: spacing.lg,
            gap: spacing.md,
          }}
        >
          <View>
            <Text style={{ fontSize: 40, lineHeight: 46, fontWeight: '900', letterSpacing: -1.4 }}>
              {formatBytes(totalOfflineBytes)}
            </Text>
            <Text variant="body" color="textSecondary">
              saved by Sinc on this device
            </Text>
          </View>
          <View
            style={{
              flexDirection: 'row',
              gap: 3,
              height: 12,
              borderRadius: 6,
              overflow: 'hidden',
              backgroundColor: colors.glassStrong,
            }}
          >
            {totalOfflineBytes > 0
              ? offline
                  .filter((part) => part.bytes > 0)
                  .map((part) => (
                    <View
                      key={part.label}
                      style={{ flex: part.bytes, minWidth: 4, backgroundColor: part.color }}
                    />
                  ))
              : null}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            {offline.map((part) => (
              <View key={part.label} style={{ gap: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View
                    style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: part.color }}
                  />
                  <Text variant="small">{part.label}</Text>
                </View>
                <Text variant="bodyStrong">{formatBytes(part.bytes)}</Text>
              </View>
            ))}
          </View>
          <Text variant="small">
            {hasStorageStats
              ? `Phone is ${percentage}% full, with ${formatBytes(storageStats.freeBytes)} free of ${formatBytes(
                  storageStats.totalBytes
                )}`
              : 'Phone storage information is unavailable'}
          </Text>
        </View>
      </SettingsGroup>

      <SettingsGroup
        title="Backup"
        order={1}
        note="Backups are plain files in Music/Sinc. Anyone with access to this phone's storage can read them."
      >
        <SettingsRow
          icon="shield-checkmark-outline"
          tone="accent"
          title={isSaving ? 'Backing up…' : 'Back up now'}
          detail={
            lastBackupTime
              ? 'Saved to Music/Sinc, survives reinstalling'
              : 'Profile, playlists and songs, saved on this phone'
          }
          onPress={() => void handleBackupNow()}
        />
        <SettingsRow
          icon="refresh-circle-outline"
          title={isRestoring ? 'Restoring…' : 'Restore a backup'}
          detail="Library, liked songs and downloads"
          onPress={() => void handleRestoreNow()}
        />
        <ToggleRow
          icon="time-outline"
          title="Include listening history"
          detail="What you played and what Sinc learned from it"
          value={includeHistory}
          onChange={(value) => {
            setIncludeHistory(value);
            setBackupIncludesHistory(value);
          }}
        />
      </SettingsGroup>

      <SettingsGroup title="Downloads" order={2}>
        <SettingsRow
          icon="albums-outline"
          title="Manage downloads"
          detail="Retry lyrics or Canvas, or remove a song"
          onPress={() => navigation.navigate('Downloads')}
        />
        <SettingsRow
          icon="options-outline"
          title="Download settings"
          detail={`${describeAudioQuality(downloadPrefs.audioQuality)} · Lyrics ${
            downloadPrefs.downloadLyrics ? 'on' : 'off'
          } · Canvas ${downloadPrefs.downloadCanvas ? 'on' : 'off'}`}
          onPress={() => navigation.navigate('DownloadSettings')}
        />
        <SettingsRow
          icon="folder-outline"
          title="Download folder"
          detail={profile.downloadFolder}
          onPress={() => navigation.navigate('DownloadSettings')}
        />
        <SettingsRow
          icon="search-outline"
          title="Find songs already on this phone"
          detail="Reconnects files in Music, Downloads or Documents/Sinc"
          onPress={() => void handleScanMusic()}
        />
      </SettingsGroup>

      <SettingsGroup title="Free up space" order={3}>
        <SettingsRow
          icon="sparkles-outline"
          title="Clear temporary files"
          detail={`${formatBytes(storageStats.temporaryBytes)}. Your downloads stay`}
          onPress={() => void handleClearCache()}
        />
        <SettingsRow
          icon="document-text-outline"
          title="Remove saved lyrics"
          detail="Keeps the music, and lyrics you imported"
          disabled={downloadedLyricsCount === 0}
          onPress={() => setPendingAssetRemoval('lyrics')}
        />
        <SettingsRow
          icon="videocam-outline"
          title="Remove Canvas videos"
          detail={`${canvasStats.count} saved. Keeps the music and lyrics`}
          disabled={canvasStats.count === 0}
          onPress={() => setPendingAssetRemoval('canvas')}
        />
      </SettingsGroup>

      <ConfirmDialog
        visible={permissionAction !== null}
        title="Allow Sinc storage access?"
        message={
          permissionAction === 'scan'
            ? 'Sinc needs All files access to scan your download folders and reconnect downloaded songs. You can grant it on the next screen.'
            : 'Sinc needs All files access to save and restore backups in Music/Sinc. If you prefer not to allow it, you can still save or choose a backup file manually with the system file picker.'
        }
        confirmLabel="Allow access"
        cancelLabel="Not now"
        onConfirm={() => void handleAllowStorage()}
        onCancel={() => setPermissionAction(null)}
      />

      <ConfirmDialog
        visible={pendingAssetRemoval !== null}
        title={
          pendingAssetRemoval === 'canvas' ? 'Remove downloaded Canvas?' : 'Remove saved lyrics?'
        }
        message={
          pendingAssetRemoval === 'canvas'
            ? 'Canvas videos are deleted from this device. Audio downloads and lyrics are kept.'
            : 'Lyrics saved with your downloads are removed. Downloaded audio stays, and lyrics you imported yourself are kept.'
        }
        confirmLabel="Remove"
        destructive
        onCancel={() => setPendingAssetRemoval(null)}
        onConfirm={() => {
          if (pendingAssetRemoval === 'canvas') void removeSavedCanvas();
          else if (pendingAssetRemoval === 'lyrics') void removeSavedLyrics();
          else setPendingAssetRemoval(null);
        }}
      />
    </SettingsPage>
  );
}
