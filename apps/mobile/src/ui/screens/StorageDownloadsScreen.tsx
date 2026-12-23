import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Switch, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { colors, radii, spacing } from '../theme';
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
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import type { RootStackParamList } from '../../app/navigation/types';

type PendingStorageAction = 'backup' | 'restore' | 'scan';
type PendingAssetRemoval = 'lyrics' | 'canvas' | null;

export function StorageDownloadsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const profile = useProfileStore();
  const downloadPrefs = useDownloadPreferences();
  const downloads = useDownloadsStore((state) => state.downloads);
  const removeLyricsAsset = useDownloadsStore((state) => state.removeLyricsAsset);
  const removeCanvasAsset = useDownloadsStore((state) => state.removeCanvasAsset);
  const currentTrackId = usePlayerStore(selectCurrentTrack)?.id ?? null;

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
  });

  useEffect(() => {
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
  }, []);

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
    if (nativeBridge.backup.available()) {
      try {
        const res = await nativeBridge.backup.clearDownloadCache();
        toast(`Cleared ${formatBytes(res.freedBytes || 0)} from download cache`, 'success');
      } catch {
        toast('Download cache cleared', 'success');
      }
    } else {
      toast('Download cache cleared', 'success');
    }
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

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {/* Header */}
      <View
        style={{
          paddingTop: insets.top + spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingBottom: spacing.md,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: colors.card,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="chevron-back" size={20} color={colors.text} />
        </Pressable>
        <Text style={{ fontSize: 18, fontWeight: '700', color: colors.text }}>
          Storage & Downloads
        </Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Storage Usage Card */}
        <View style={{ marginBottom: spacing.xl }}>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              padding: spacing.lg,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: spacing.sm,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.text }}>
                Storage Usage
              </Text>
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.accent }}>
                {hasStorageStats ? `${percentage}%` : '--'}
              </Text>
            </View>

            {/* Progress Bar */}
            <View
              style={{
                height: 8,
                backgroundColor: colors.input,
                borderRadius: 4,
                overflow: 'hidden',
                marginBottom: spacing.sm,
              }}
            >
              <View
                style={{
                  width: `${percentage}%`,
                  height: '100%',
                  backgroundColor: colors.accent,
                  borderRadius: 4,
                }}
              />
            </View>

            <Text style={{ fontSize: 13, color: colors.textMuted }}>
              {hasStorageStats
                ? `${formatBytes(storageStats.usedBytes)} / ${formatBytes(
                    storageStats.totalBytes
                  )} · ${formatBytes(storageStats.freeBytes)} free`
                : 'Storage information unavailable'}
            </Text>
          </View>
        </View>

        {/* Download settings entry */}
        <View style={{ marginBottom: spacing.xl }}>
          <Text
            style={{
              fontSize: 15,
              fontWeight: '700',
              color: colors.text,
              marginBottom: spacing.md,
            }}
          >
            Downloads
          </Text>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              overflow: 'hidden',
            }}
          >
            <Pressable
              onPress={() => navigation.navigate('DownloadSettings')}
              accessibilityRole="button"
              accessibilityLabel="Open download settings"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="settings-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Download settings
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  {describeAudioQuality(downloadPrefs.audioQuality)} · Lyrics{' '}
                  {downloadPrefs.downloadLyrics ? 'on' : 'off'} · Canvas{' '}
                  {downloadPrefs.downloadCanvas ? 'on' : 'off'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>

        {/* Offline storage */}
        <View style={{ marginBottom: spacing.xl }}>
          <Text
            style={{
              fontSize: 15,
              fontWeight: '700',
              color: colors.text,
              marginBottom: spacing.md,
            }}
          >
            Offline Storage
          </Text>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              overflow: 'hidden',
              marginBottom: spacing.sm,
            }}
          >
            {[
              { icon: 'musical-notes-outline' as const, label: 'Audio', bytes: audioBytes },
              { icon: 'document-text-outline' as const, label: 'Lyrics', bytes: lyricsBytes },
              {
                icon: 'videocam-outline' as const,
                label: 'Canvas',
                bytes: canvasStats.canvasBytes,
              },
            ].map((row) => (
              <View
                key={row.label}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.borderSoft,
                }}
              >
                <Ionicons
                  name={row.icon}
                  size={18}
                  color={colors.textSecondary}
                  style={{ marginRight: spacing.md }}
                />
                <Text style={{ flex: 1, fontSize: 14, fontWeight: '600', color: colors.text }}>
                  {row.label}
                </Text>
                <Text style={{ fontSize: 13, color: colors.textMuted }}>
                  {formatBytes(row.bytes)}
                </Text>
              </View>
            ))}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
              }}
            >
              <Text style={{ flex: 1, fontSize: 14, fontWeight: '700', color: colors.text }}>
                Total offline
              </Text>
              <Text style={{ fontSize: 14, fontWeight: '700', color: colors.accent }}>
                {formatBytes(totalOfflineBytes)}
              </Text>
            </View>
          </View>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              overflow: 'hidden',
            }}
          >
            <Pressable
              onPress={() => setPendingAssetRemoval('lyrics')}
              disabled={downloadedLyricsCount === 0}
              accessibilityRole="button"
              accessibilityLabel="Remove saved lyrics"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
                opacity: downloadedLyricsCount === 0 ? 0.4 : pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="document-text-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Remove saved lyrics
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  Keeps audio · user-imported lyrics are preserved
                </Text>
              </View>
              <Ionicons name="trash-outline" size={16} color={colors.textMuted} />
            </Pressable>
            <Pressable
              onPress={() => setPendingAssetRemoval('canvas')}
              disabled={canvasStats.count === 0}
              accessibilityRole="button"
              accessibilityLabel="Remove downloaded Canvas videos"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
                opacity: canvasStats.count === 0 ? 0.4 : pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="videocam-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Remove downloaded Canvas
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  {canvasStats.count} saved · keeps audio and lyrics
                </Text>
              </View>
              <Ionicons name="trash-outline" size={16} color={colors.textMuted} />
            </Pressable>
            <Pressable
              onPress={() => navigation.navigate('Downloads')}
              accessibilityRole="button"
              accessibilityLabel="Manage offline packages"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="albums-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Manage offline packages
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  Retry extras or remove a complete package
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>

        {/* Manage Downloads & Persistent Backup */}
        <View style={{ marginBottom: spacing.xl }}>
          <Text
            style={{
              fontSize: 15,
              fontWeight: '700',
              color: colors.text,
              marginBottom: spacing.md,
            }}
          >
            Manage Downloads & Backup
          </Text>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              overflow: 'hidden',
            }}
          >
            <Pressable
              onPress={handleClearCache}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="trash-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Clear Download Cache
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  {formatBytes(storageStats.sincBytes)} temporary data
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>

            <Pressable
              onPress={() => void handleBackupNow()}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="shield-checkmark-outline"
                size={20}
                color={colors.accent}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  {isSaving ? 'Backing Up…' : 'Back Up to Phone Storage'}
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  {lastBackupTime
                    ? 'Saved to Music/Sinc · Survives reinstalls'
                    : 'Save profile, playlists & songs to device'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>

            <Pressable
              onPress={() => void handleRestoreNow()}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="refresh-circle-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  {isRestoring ? 'Restoring…' : 'Restore from Phone Storage'}
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  Restore previous library, liked songs and downloads
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>

            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
              }}
            >
              <Ionicons
                name="time-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Include listening history
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  Taste events and the journal. Backups are plain files in Music/Sinc – anyone with
                  storage access can read them.
                </Text>
              </View>
              <Switch
                value={includeHistory}
                onValueChange={(value) => {
                  setIncludeHistory(value);
                  setBackupIncludesHistory(value);
                }}
                trackColor={{ false: colors.input, true: colors.accent }}
                thumbColor={colors.white}
              />
            </View>

            <Pressable
              onPress={() => navigation.navigate('DownloadSettings')}
              accessibilityRole="button"
              accessibilityLabel="Open download settings"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="folder-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <Text style={{ flex: 1, fontSize: 15, fontWeight: '600', color: colors.text }}>
                Download folder
              </Text>
              <Text style={{ fontSize: 14, color: colors.textMuted }}>
                {profile.downloadFolder}
              </Text>
              <Ionicons
                name="chevron-forward"
                size={16}
                color={colors.textMuted}
                style={{ marginLeft: 6 }}
              />
            </Pressable>

            <Pressable
              onPress={() => void handleScanMusic()}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Ionicons
                name="search-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                  Scan download folders
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  Reconnect existing audio files in Music, Downloads or Documents/Sinc
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>
      </ScrollView>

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
    </View>
  );
}
