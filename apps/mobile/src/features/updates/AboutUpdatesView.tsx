import { useCallback } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { AppText } from '../../components/AppText';
import { AppButton } from '../../components/AppButton';
import { useTheme } from '../../theme';
import { APP_VERSION } from '../../services/updates/appUpdates';
import { isUpdateOffered, useUpdateStore, type UpdateInstallStatus } from './updateStore';

interface AboutUpdatesViewProps {
  onBack: () => void;
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

export function updateActionLabel(
  status: UpdateInstallStatus,
  downloadPercent: number,
  versionName?: string
): string {
  switch (status) {
    case 'downloading':
      return downloadPercent >= 0 ? `Downloading ${downloadPercent}%` : 'Downloading…';
    case 'verifying':
      return 'Verifying update…';
    case 'installing':
      return 'Opening installer…';
    case 'downloaded':
    case 'needs-permission':
      return 'Install update';
    case 'error':
      return 'Try again';
    default:
      return versionName ? `Update to ${versionName}` : 'Update now';
  }
}

export function updateProgressMessage(
  status: UpdateInstallStatus,
  installError: string | null
): string | null {
  if (status === 'needs-permission') {
    return 'Allow Sinc to install unknown apps in Settings, then return and tap Install update.';
  }
  if (status === 'downloaded' && installError) {
    return `${installError} Tap Install update to try opening the installer again.`;
  }
  if (status === 'error' && installError) return installError;
  if (status === 'downloading') {
    return installError ?? 'You can leave or close Sinc. The download goes on and nothing is lost.';
  }
  if (status === 'verifying') return 'Verifying the downloaded update before installing…';
  if (status === 'installing') {
    return 'Android is opening the package installer. Follow the prompt to update in place — your data stays intact.';
  }
  return null;
}

export function AboutUpdatesView({ onBack }: AboutUpdatesViewProps) {
  const { colors, spacing, radii } = useTheme();
  const latest = useUpdateStore((s) => s.latest);
  const offered = useUpdateStore(isUpdateOffered);
  const softStatus = useUpdateStore((s) => s.softStatus);
  const installStatus = useUpdateStore((s) => s.installStatus);
  const downloadPercent = useUpdateStore((s) => s.downloadPercent);
  const installError = useUpdateStore((s) => s.installError);
  const startUpdate = useUpdateStore((s) => s.startUpdate);

  const download = useCallback(() => {
    void startUpdate();
  }, [startUpdate]);

  const statusText = (() => {
    switch (softStatus) {
      case 'checking':
        return 'Checking for updates…';
      case 'available':
        return latest ? `Update available: ${latest.versionName}` : 'Update available';
      case 'up-to-date':
        return 'You are on the latest version.';
      case 'error':
        return 'Could not check for updates right now.';
      default:
        return 'Run a check to see if a newer version exists.';
    }
  })();

  const busy =
    installStatus === 'downloading' ||
    installStatus === 'verifying' ||
    installStatus === 'installing';
  const progressMessage = updateProgressMessage(installStatus, installError);

  return (
    <ScrollView
      style={{ backgroundColor: colors.background, flex: 1 }}
      contentContainerStyle={styles.content}
    >
      <AppText variant="headline">About &amp; updates</AppText>
      <AppText variant="small" color="textSecondary" style={{ marginTop: spacing.xs }}>
        Sinc installs updates directly over the existing app. Your profile, library, preferences,
        lyrics and downloads stay intact.
      </AppText>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.surfaceElevated,
            borderRadius: radii.md,
            marginTop: spacing.lg,
            padding: spacing.md,
          },
        ]}
      >
        <AppText variant="body">Installed version</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: spacing.xs }}>
          {APP_VERSION}
        </AppText>
      </View>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.surfaceElevated,
            borderRadius: radii.md,
            marginTop: spacing.md,
            padding: spacing.md,
          },
        ]}
      >
        <AppText variant="body">Updates</AppText>
        <AppText variant="small" color="textSecondary" style={{ marginTop: spacing.xs }}>
          {statusText}
        </AppText>

        {latest && offered ? (
          <>
            {latest.publishedAt ? (
              <AppText variant="small" color="textMuted" style={{ marginTop: spacing.sm }}>
                Published {formatDate(latest.publishedAt)}
              </AppText>
            ) : null}
            {latest.notes ? (
              <AppText
                variant="small"
                color="textSecondary"
                style={{ marginTop: spacing.sm }}
                numberOfLines={8}
              >
                {latest.notes}
              </AppText>
            ) : null}
            {installStatus === 'downloading' ? (
              <View
                style={{
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: colors.border,
                  overflow: 'hidden',
                  marginTop: spacing.md,
                }}
              >
                <View
                  style={{
                    width: `${downloadPercent >= 0 ? downloadPercent : 35}%`,
                    height: '100%',
                    backgroundColor: colors.accent,
                  }}
                />
              </View>
            ) : null}
            {progressMessage ? (
              <AppText variant="small" color="textSecondary" style={{ marginTop: spacing.sm }}>
                {progressMessage}
              </AppText>
            ) : null}
            <AppButton
              label={updateActionLabel(installStatus, downloadPercent, latest.versionName)}
              onPress={download}
              disabled={busy}
              style={{ marginTop: spacing.md }}
            />
            <AppText variant="small" color="textMuted" style={{ marginTop: spacing.xs }}>
              Downloads and verifies the APK in Sinc, then opens Android&apos;s installer to update
              in place.
            </AppText>
          </>
        ) : null}

        {latest && softStatus === 'up-to-date' ? (
          <AppText variant="small" color="textMuted" style={{ marginTop: spacing.sm }}>
            Latest release: {latest.versionName}
          </AppText>
        ) : null}
      </View>

      <AppButton
        variant="ghost"
        label="Check again"
        onPress={() => void useUpdateStore.getState().checkSoft()}
        disabled={softStatus === 'checking'}
        style={{ marginTop: spacing.md }}
      />
      <AppButton variant="ghost" label="Back" onPress={onBack} style={{ marginTop: spacing.md }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 16,
    paddingBottom: 40,
  },
  card: {},
});
