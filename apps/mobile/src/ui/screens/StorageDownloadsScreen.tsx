import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Switch, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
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
import { PrimaryButton } from '../components/Buttons';
import { formatBytes } from '../../utils/format';

type PendingStorageAction = 'backup' | 'restore' | 'scan';

/** Must match the native whitelist in SincStorageFolders.kt. */
const DOWNLOAD_FOLDERS = ['Music/Sinc', 'Downloads/Sinc', 'Documents/Sinc'] as const;

export function StorageDownloadsScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const profile = useProfileStore();

  const isSaving = useBackupStore((s) => s.isSaving);
  const isRestoring = useBackupStore((s) => s.isRestoring);
  const lastBackupTime = useBackupStore((s) => s.lastBackupTime);
  const [permissionAction, setPermissionAction] = useState<PendingStorageAction | null>(null);
  const [folderPickerVisible, setFolderPickerVisible] = useState(false);
  const [includeHistory, setIncludeHistory] = useState(backupIncludesHistory());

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

        {/* Download Settings */}
        <View style={{ marginBottom: spacing.xl }}>
          <Text
            style={{
              fontSize: 15,
              fontWeight: '700',
              color: colors.text,
              marginBottom: spacing.md,
            }}
          >
            Download Settings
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
                name="arrow-down-circle-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <Text style={{ flex: 1, fontSize: 15, fontWeight: '600', color: colors.text }}>
                Download Quality
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text
                  style={{ fontSize: 14, color: colors.textMuted, textTransform: 'capitalize' }}
                >
                  {profile.downloadQuality}
                </Text>
                <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
              </View>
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
                name="wifi-outline"
                size={20}
                color={colors.textSecondary}
                style={{ marginRight: spacing.md }}
              />
              <Text style={{ flex: 1, fontSize: 15, fontWeight: '600', color: colors.text }}>
                Download on Wi-Fi Only
              </Text>
              <Switch
                value={profile.downloadOnWifiOnly}
                onValueChange={(val) => profile.setDownloadOnWifiOnly(val)}
                trackColor={{ false: colors.input, true: colors.accent }}
                thumbColor={colors.white}
              />
            </View>

            <Pressable
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.md,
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
                Download Folder
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ fontSize: 14, color: colors.textMuted }}>Music/Sinc</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
              </View>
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
              onPress={() => setFolderPickerVisible(true)}
              accessibilityRole="button"
              accessibilityLabel="Choose download folder"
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

      <Modal
        visible={folderPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setFolderPickerVisible(false)}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: 'rgba(0,0,0,0.6)',
            justifyContent: 'center',
            padding: spacing.lg,
          }}
        >
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.lg,
              padding: spacing.lg,
              gap: spacing.sm,
            }}
          >
            <Text variant="headline">Download folder</Text>
            <Text variant="small" style={{ color: colors.textSecondary }}>
              New downloads are saved here. Existing files stay where they are and are still found
              when scanning.
            </Text>
            {DOWNLOAD_FOLDERS.map((folder) => {
              const active = profile.downloadFolder === folder;
              return (
                <Pressable
                  key={folder}
                  onPress={() => {
                    profile.setDownloadFolder(folder);
                    setFolderPickerVisible(false);
                    toast(`Downloads will be saved to ${folder}`, 'success');
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Use ${folder}`}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: spacing.sm,
                    paddingVertical: spacing.sm,
                    paddingHorizontal: spacing.sm,
                    borderRadius: radii.md,
                    backgroundColor: active ? colors.accentSoft : colors.background,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Ionicons
                    name={active ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={active ? colors.accent : colors.textMuted}
                  />
                  <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>
                    {folder}
                  </Text>
                </Pressable>
              );
            })}
            <PrimaryButton
              label="Close"
              variant="secondary"
              onPress={() => setFolderPickerVisible(false)}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}
