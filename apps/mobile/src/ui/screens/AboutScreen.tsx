import { useEffect } from 'react';
import { Linking, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Text } from '../components/Text';
import { PrimaryButton } from '../components/Buttons';
import { toast } from '../components/Overlays';
import { CoverRecord, useRecordTints } from '../components/Record';
import { SettingsGroup, SettingsPage, SettingsRow } from '../components/Settings';
import { colors, spacing } from '../theme';
import { APP_VERSION } from '../../services/updates/appUpdates';
import { isUpdateOffered, useUpdateStore } from '../../features/updates/updateStore';
import { updateActionLabel, updateProgressMessage } from '../../features/updates/AboutUpdatesView';

export function AboutScreen() {
  const navigation = useNavigation();
  const tints = useRecordTints();
  const softStatus = useUpdateStore((state) => state.softStatus);
  const checkSoft = useUpdateStore((state) => state.checkSoft);
  const latest = useUpdateStore((state) => state.latest);
  const installStatus = useUpdateStore((state) => state.installStatus);
  const downloadPercent = useUpdateStore((state) => state.downloadPercent);
  const installError = useUpdateStore((state) => state.installError);
  const startUpdate = useUpdateStore((state) => state.startUpdate);
  const offered = useUpdateStore(isUpdateOffered);
  const checking = softStatus === 'checking';
  const updateBusy =
    installStatus === 'downloading' ||
    installStatus === 'verifying' ||
    installStatus === 'installing';
  const updateMessage = updateProgressMessage(installStatus, installError);

  // The phone's daily check may know a release that the app has not seen yet.
  useEffect(() => {
    const updates = useUpdateStore.getState();
    if (!isUpdateOffered(updates)) void updates.check({ force: true });
  }, []);

  const openLink = (url: string) => {
    void Linking.openURL(url).catch(() => toast('Could not open link', 'error'));
  };

  return (
    <SettingsPage title="About" onBack={() => navigation.goBack()}>
      <SettingsGroup plain>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg }}>
          <CoverRecord size={116} spinning tints={tints} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 30, lineHeight: 35, fontWeight: '900', letterSpacing: -0.9 }}>
              Sinc
            </Text>
            <Text variant="bodyStrong" style={{ color: colors.accentBright }}>
              Version {APP_VERSION}
            </Text>
            <Text variant="small" style={{ marginTop: 4 }}>
              Listen. Discover. Enjoy.
            </Text>
          </View>
        </View>
      </SettingsGroup>

      {latest && offered ? (
        <SettingsGroup plain order={1}>
          <View
            style={{
              backgroundColor: colors.accentSoft,
              borderRadius: 24,
              padding: spacing.lg,
              gap: spacing.sm,
            }}
          >
            <Text style={{ fontSize: 20, lineHeight: 25, fontWeight: '900', letterSpacing: -0.5 }}>
              Sinc {latest.versionName} is here
            </Text>
            {latest.notes ? (
              <Text variant="body" color="textSecondary" numberOfLines={5}>
                {latest.notes}
              </Text>
            ) : null}
            {installStatus === 'downloading' ? (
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
                    width: `${downloadPercent >= 0 ? downloadPercent : 35}%`,
                    height: '100%',
                    backgroundColor: colors.accent,
                  }}
                />
              </View>
            ) : null}
            <Text variant="small">
              {updateMessage ?? 'Installs over the app you have and keeps your data.'}
            </Text>
            <PrimaryButton
              label={updateActionLabel(installStatus, downloadPercent, latest.versionName)}
              onPress={() => void startUpdate()}
              disabled={updateBusy}
            />
          </View>
        </SettingsGroup>
      ) : null}

      <SettingsGroup order={2}>
        <SettingsRow
          icon="rocket-outline"
          title="Check for updates"
          value={
            checking
              ? 'Checking…'
              : softStatus === 'available'
                ? 'Update available'
                : softStatus === 'error'
                  ? 'Could not check'
                  : softStatus === 'up-to-date'
                    ? 'Up to date'
                    : undefined
          }
          onPress={() => void checkSoft()}
        />
        <SettingsRow
          icon="chatbubble-outline"
          title="Contact support"
          onPress={() => openLink('https://github.com/fax-solo/Sinc/issues')}
        />
      </SettingsGroup>

      <SettingsGroup title="The small print" order={3} note="Made with ❤️ for music lovers">
        <SettingsRow
          icon="document-text-outline"
          title="Terms of service"
          onPress={() => openLink('https://github.com/fax-solo/Sinc/blob/main/README.md')}
        />
        <SettingsRow
          icon="shield-outline"
          title="Privacy policy"
          onPress={() => openLink('https://github.com/fax-solo/Sinc/blob/main/README.md')}
        />
        <SettingsRow
          icon="code-slash-outline"
          title="Open source licenses"
          onPress={() => openLink('https://github.com/fax-solo/Sinc')}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}
