import { useEffect } from 'react';
import {
  approveBackupStorageAccess,
  chooseBackupFileFromPrompt,
  dismissRestorePrompt,
  useBackupPromptStore,
  useBackupStore,
} from '../../services/backup/backupService';
import { ConfirmDialog, toast } from './Overlays';

/**
 * Global host for the first-launch restore flow:
 * - Turns `restoreNotice` updates into a brief in-app toast.
 * - Shows the in-app explanation before opening Android's "All files access"
 *   settings, and the manual file-picker fallback when access is denied.
 */
export function RestorePromptHost() {
  const visible = useBackupPromptStore((state) => state.visible);
  const mode = useBackupPromptStore((state) => state.mode);
  const restoreNotice = useBackupStore((state) => state.restoreNotice);
  const clearRestoreNotice = useBackupStore((state) => state.clearRestoreNotice);

  useEffect(() => {
    if (!restoreNotice) return;
    toast(restoreNotice.message, restoreNotice.tone);
    clearRestoreNotice();
  }, [restoreNotice, clearRestoreNotice]);

  const isPermission = mode === 'permission';

  return (
    <ConfirmDialog
      visible={visible}
      title={isPermission ? 'Restore your Sinc data?' : 'Choose your backup file'}
      message={
        isPermission
          ? 'Sinc can check Music/Sinc for a backup of your profile, playlists, preferences and lyrics, and reconnect your downloaded songs after reinstalling. Allow access to all files? Sinc only uses it for backups and scanning Music/Sinc.'
          : "Storage access wasn't granted. You can still restore manually by picking a Sinc backup JSON file from your device."
      }
      confirmLabel={isPermission ? 'Allow access' : 'Choose file'}
      cancelLabel="Not now"
      onConfirm={() => {
        if (isPermission) {
          void approveBackupStorageAccess();
        } else {
          void chooseBackupFileFromPrompt();
        }
      }}
      onCancel={dismissRestorePrompt}
    />
  );
}
