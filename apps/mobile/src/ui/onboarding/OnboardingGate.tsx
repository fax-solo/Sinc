import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { useBackupStore } from '../../services/backup/backupService';
import {
  ensureOnboardingDecision,
  hasEstablishedData,
  useOnboardingStore,
  useOnboardingVisible,
} from '../../features/onboarding/onboardingStore';
import { OnboardingFlow } from './OnboardingFlow';

/**
 * Decides once per install whether the first-launch flow should cover the app.
 *
 * It is a full-window overlay inside the existing navigator tree: playback,
 * backups, notifications, deep links and the app lock all keep initializing and
 * working underneath. Existing installs are migrated to "already onboarded"
 * before this renders, so an app update never forces the flow.
 */
export function OnboardingGate({ children }: { children: ReactNode }) {
  // The lazy initializer runs exactly once, before children render, so Home
  // already sees the final record on its first render (no flash of the app
  // behind the overlay). ensureOnboardingDecision is idempotent.
  useState(() => ensureOnboardingDecision());

  const visible = useOnboardingVisible();
  const recordStatus = useOnboardingStore((state) => state.record?.status ?? null);
  const personalizationDone = usePersonalizationStore((state) => state.onboardingCompleted);
  const showsCode = useOnboardingStore((state) => state.recoveryCode !== null);
  const restoreSummary = useBackupStore((state) => state.lastRestoreSummary);

  // Data restored while the flow was open wins over the flow.
  useEffect(() => {
    // Sinc also backs up an empty app; restoring that changes nothing here.
    if (!restoreSummary || showsCode || !hasEstablishedData()) return;
    useOnboardingStore.getState().markCompletedFromExistingData('backup-restored');
  }, [restoreSummary, showsCode]);

  // A restore marked the profile as onboarded.
  useEffect(() => {
    if (personalizationDone && !showsCode && recordStatus === 'pending') {
      useOnboardingStore.getState().markCompletedFromExistingData('personalization-completed');
    }
  }, [personalizationDone, recordStatus, showsCode]);

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{ flex: 1 }}
        importantForAccessibility={visible ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {visible ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="auto">
          <OnboardingFlow />
        </View>
      ) : null}
    </View>
  );
}
