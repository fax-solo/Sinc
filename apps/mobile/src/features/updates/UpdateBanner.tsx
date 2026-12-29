/**
 * In-app update banner. Owns its subscriptions to the update store so a
 * download's progress events (several per second) never re-render Home.
 */
import { memo } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../ui/components/Text';
import { PrimaryButton } from '../../ui/components/Buttons';
import { colors, spacing } from '../../ui/theme';
import { isUpdateOffered, useUpdateStore } from './updateStore';

export const UpdateBanner = memo(function UpdateBanner() {
  const latestRelease = useUpdateStore((state) => state.latest);
  const offered = useUpdateStore(isUpdateOffered);
  const bannerDismissedFor = useUpdateStore((state) => state.bannerDismissedFor);
  const dismissUpdateBanner = useUpdateStore((state) => state.dismissBanner);
  const installStatus = useUpdateStore((state) => state.installStatus);
  const downloadPercent = useUpdateStore((state) => state.downloadPercent);
  const installError = useUpdateStore((state) => state.installError);
  const startUpdate = useUpdateStore((state) => state.startUpdate);

  if (!offered || latestRelease == null || bannerDismissedFor === latestRelease.versionName) {
    return null;
  }

  return (
    <View
      style={{
        backgroundColor: colors.accentSoft,
        borderRadius: 24,
        padding: spacing.md,
        marginBottom: spacing.xl,
        gap: spacing.sm,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: 'rgba(30,215,96,0.22)',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="rocket" size={21} color={colors.accentBright} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 18, lineHeight: 23, fontWeight: '900', letterSpacing: -0.4 }}>
            Sinc {latestRelease.versionName} is here
          </Text>
          <Text variant="small">Installs over this one and keeps your music.</Text>
        </View>
      </View>
      {installStatus === 'downloading' && downloadPercent >= 0 ? (
        <View
          style={{
            height: 6,
            borderRadius: 3,
            backgroundColor: colors.glassStrong,
            overflow: 'hidden',
          }}
        >
          <View
            style={{
              width: `${downloadPercent}%`,
              height: '100%',
              backgroundColor: colors.accent,
            }}
          />
        </View>
      ) : null}
      {installStatus === 'needs-permission' ? (
        <Text variant="caption" color="textSecondary">
          Allow installs from Sinc in Settings, then tap Install update.
        </Text>
      ) : installStatus === 'error' && installError ? (
        <Text variant="caption" color="error">
          {installError}
        </Text>
      ) : (installStatus === 'downloaded' || installStatus === 'downloading') && installError ? (
        <Text variant="caption" color="textSecondary">
          {installError}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: spacing.xs, marginTop: spacing.xs }}>
        <PrimaryButton
          compact
          style={{ flex: 1 }}
          label={
            installStatus === 'downloading'
              ? downloadPercent >= 0
                ? `Updating ${downloadPercent}%`
                : 'Updating…'
              : installStatus === 'verifying'
                ? 'Verifying…'
                : installStatus === 'installing'
                  ? 'Opening installer…'
                  : installStatus === 'downloaded' || installStatus === 'needs-permission'
                    ? 'Install update'
                    : installStatus === 'error'
                      ? 'Try again'
                      : 'Update now'
          }
          onPress={() => void startUpdate()}
        />
        <PrimaryButton label="Later" variant="secondary" compact onPress={dismissUpdateBanner} />
      </View>
    </View>
  );
});
