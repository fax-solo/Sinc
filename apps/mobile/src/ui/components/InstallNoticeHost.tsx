import { useState } from 'react';
import { useOnboardingVisible } from '../../features/onboarding/onboardingStore';
import { useBackupPromptStore } from '../../services/backup/backupService';
import {
  installNoticePending,
  markInstallNoticeRead,
} from '../../services/telemetry/installLedger';
import { ConfirmDialog } from './Overlays';

/** Tells everyone once what the developer receives. Waits its turn after the first launch. */
export function InstallNoticeHost() {
  const [pending, setPending] = useState(installNoticePending);
  const onboarding = useOnboardingVisible();
  const restoring = useBackupPromptStore((state) => state.visible);

  const close = () => {
    markInstallNoticeRead();
    setPending(false);
  };

  return (
    <ConfirmDialog
      visible={pending && !onboarding && !restoring}
      title="What Sinc shares"
      message={
        'When you are online, Sinc tells its developer:\n\n' +
        '• your profile username\n• a random id for this install\n• your app version and when you open Sinc\n• your phone model and Android version\n\n' +
        'This keeps updates working well, and an install that is misused can be blocked. ' +
        'Your listening, searches and files are never sent.'
      }
      confirmLabel="Got it"
      cancelLabel={null}
      onConfirm={close}
      onCancel={close}
    />
  );
}
