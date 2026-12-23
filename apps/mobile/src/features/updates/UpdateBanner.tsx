/**
 * In-app update banner. Owns its subscriptions to the update store so a
 * download's progress events (several per second) never re-render Home.
 */
import { memo } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../ui/components/Text';
import { TextButton } from '../../ui/components/Buttons';
import { colors, radii, spacing } from '../../ui/theme';
import { useUpdateStore } from './updateStore';

export const UpdateBanner = memo(function UpdateBanner() {
  const latestRelease = useUpdateStore((state) => state.latest);
  const updateStatus = useUpdateStore((state) => state.softStatus);
  const bannerDismissedFor = useUpdateStore((state) => state.bannerDismissedFor);
  const dismissUpdateBanner = useUpdateStore((state) => state.dismissBanner);
  const installStatus = useUpdateStore((state) => state.installStatus);
  const downloadPercent = useUpdateStore((state) => state.downloadPercent);
  const installError = useUpdateStore((state) => state.installError);
  const startUpdate = useUpdateStore((state) => state.startUpdate);

  if (
    updateStatus !== 'available' ||
    latestRelease == null ||
    bannerDismissedFor === latestRelease.versionName
  ) {
    return null;
  }

  return (
    <View
      style={{
        backgroundColor: colors.card,
        borderRadius: radii.lg,
        borderWidth: 1,
        borderColor: 'rgba(30,215,96,0.24)',
        padding: spacing.md,
        marginBottom: spacing.lg,
        gap: spacing.sm,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            backgroundColor: colors.accentSoft,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="rocket-outline" size={19} color={colors.accent} />
        </View>
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">Sinc {latestRelease.versionName} is available</Text>
          <Text variant="caption" numberOfLines={1}>
            A new release is ready to install in place.
          </Text>
        </View>
      </View>
      {installStatus === 'downloading' && downloadPercent >= 0 ? (
        <View
          style={{
            height: 4,
            borderRadius: 2,
            backgroundColor: colors.input,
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
      ) : installStatus === 'downloaded' && installError ? (
        <Text variant="caption" color="textSecondary">
          {installError}
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: spacing.lg,
        }}
      >
        <TextButton label="Later" color={colors.textSecondary} onPress={dismissUpdateBanner} />
        <TextButton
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
      </View>
    </View>
  );
});
