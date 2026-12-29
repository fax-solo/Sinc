import { useEffect } from 'react';
import { AppState, InteractionManager, StyleSheet, Text as RNText, View } from 'react-native';
import { AppProviders } from './providers';
import { RootNavigator } from './navigation/RootNavigator';
import { useLockStore } from '../features/lock/lockStore';
import { useUpdateStore } from '../features/updates/updateStore';
import { initNotificationCenter } from '../features/notifications/notificationCenter';
import { useApplyDisplayPreference } from '../features/display/useApplyDisplayPreference';
import { playerService } from '../services/player/PlayerService';
import { startStoredCopyCleanup } from '../services/library/storedCopies';
import { initLiveLyricLine } from '../services/lyrics/liveLyricLine';
import { initAutoBackup } from '../services/backup/backupService';
import { startAccountSync } from '../services/online/accountSync';
import {
  flushTelemetry,
  initializeTelemetry,
  refreshAccessStatus,
  useTelemetryStore,
} from '../services/telemetry/installLedger';

const ENGINE_WARMUP_DELAY_MS = 6_000;

/**
 * Root component. The app boots into the local profile immediately; the only
 * gates are the PIN app-lock and, if the platform needs it, the forced update
 * screen (removed in the local build — updates are reminders only).
 */
export default function App() {
  const blocked = useTelemetryStore((state) => state.blocked);
  const blockReason = useTelemetryStore((state) => state.blockReason);
  // Opt-in refresh-rate preference; no-op (system default) when the native
  // display module is unavailable or the user never changed it.
  useApplyDisplayPreference();

  // Check for a newer release on cold start, then again whenever the app
  // returns to the foreground (bounded by the store's check cooldown).
  useEffect(() => {
    // Restore first: its store updates must not be replayed as new events by
    // the notification center or auto-backup subscriptions.
    initAutoBackup();
    initNotificationCenter();
    // Reconcile with a service that may still be playing after a JS reload,
    // and attach native listeners before the user's first playback action.
    playerService.initialize();
    // Always-on lock-screen line: resolves lyrics in the background and
    // pushes only the current line to the media notification.
    initLiveLyricLine();
    // Network/disk maintenance is not needed for the first frame: run it
    // after the initial render and interactions settle.
    let stopCopyCleanup: (() => void) | undefined;
    let stopAccountSync: (() => void) | undefined;
    let engineTimer: ReturnType<typeof setTimeout> | undefined;
    const deferred = InteractionManager.runAfterInteractions(() => {
      stopCopyCleanup = startStoredCopyCleanup();
      stopAccountSync = startAccountSync();
      // Starting the tool is heavy: let the first screen load first.
      engineTimer = setTimeout(() => void playerService.warmEngine(), ENGINE_WARMUP_DELAY_MS);
      void useUpdateStore.getState().resumeUpdate();
      void useUpdateStore.getState().check();
      // Offline-first install ledger: records locally, syncs when online.
      void initializeTelemetry();
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        useUpdateStore.getState().handleForeground();
        void useUpdateStore.getState().resumeUpdate();
        void useUpdateStore.getState().check();
        void refreshAccessStatus(useTelemetryStore.getState().blocked);
        void flushTelemetry();
      }
    });
    return () => {
      deferred.cancel();
      stopCopyCleanup?.();
      stopAccountSync?.();
      clearTimeout(engineTimer);
      subscription.remove();
    };
  }, []);

  // Re-arm the app lock the moment the app leaves the foreground (M7.3).
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        useLockStore.getState().lock();
      }
    });
    return () => subscription.remove();
  }, []);

  if (blocked) {
    return <AccessBlockedScreen reason={blockReason} />;
  }

  return (
    <AppProviders>
      <RootNavigator />
    </AppProviders>
  );
}

function AccessBlockedScreen({ reason }: { reason: string | null }) {
  return (
    <View style={styles.blocked}>
      <RNText style={styles.blockedTitle}>You have been blocked</RNText>
      <RNText style={styles.blockedBody}>
        You have been blocked from using Sinc.
        {reason ? ` Reason: ${reason}` : ''}
      </RNText>
      <RNText style={styles.blockedHint}>
        If you believe this is a mistake, contact the developer.
      </RNText>
    </View>
  );
}

const styles = StyleSheet.create({
  blocked: {
    flex: 1,
    backgroundColor: '#040706',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 10,
  },
  blockedTitle: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  blockedBody: { color: 'rgba(255,255,255,0.75)', fontSize: 15, textAlign: 'center' },
  blockedHint: { color: 'rgba(255,255,255,0.45)', fontSize: 13, textAlign: 'center' },
});
