import { useEffect } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Text } from '../components/Text';
import { Springy } from '../components/Motion';
import { SettingsGroup, SettingsPage, SettingsRow } from '../components/Settings';
import { colors, spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { APP_VERSION } from '../../services/updates/appUpdates';
import { useNotificationsEnabled } from '../../hooks/useNotificationsEnabled';
import { refreshAccount } from '../../services/online/account';
import { useCrossfade } from '../../services/player/crossfade';
import { useAccountStore } from '../../services/online/accountStore';
import { isOnlineConfigured } from '../../services/online/onlineApi';
import type { RootStackParamList } from '../../app/navigation/types';

export function SettingsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const profile = useProfileStore();
  const account = useAccountStore((state) => state.username);
  const admin = useAccountStore((state) => state.admin);
  const notificationsOn = useNotificationsEnabled();
  const crossfadeOn = useCrossfade((state) => state.enabled);

  useEffect(() => {
    void refreshAccount();
  }, []);

  return (
    <SettingsPage title="Settings" onBack={() => navigation.goBack()}>
      <SettingsGroup plain>
        <Springy
          onPress={() => navigation.navigate('EditProfile')}
          label="Edit your profile"
          give={0.97}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.md,
            padding: spacing.md,
            borderRadius: 24,
            backgroundColor: colors.glass,
          }}
        >
          <ProfileAvatar size={64} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text
              numberOfLines={1}
              style={{ fontSize: 21, lineHeight: 26, fontWeight: '900', letterSpacing: -0.6 }}
            >
              {profile.displayName.trim() || profile.username.trim() || 'Your profile'}
            </Text>
            <Text variant="bodyStrong" numberOfLines={1} style={{ color: colors.accentBright }}>
              {profile.username.trim() ? `@${profile.username.trim()}` : 'Set a username'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Springy>
      </SettingsGroup>

      <SettingsGroup title="Listening" order={1}>
        <SettingsRow
          icon="play-outline"
          title="Playback"
          detail="Crossfade, and what plays after your queue"
          value={crossfadeOn ? 'Crossfade on' : undefined}
          onPress={() => navigation.navigate('PlaybackSettings')}
        />
        <SettingsRow
          icon="download-outline"
          title="Downloads"
          detail="Sound quality, lyrics and Wi-Fi"
          onPress={() => navigation.navigate('DownloadSettings')}
        />
        <SettingsRow
          icon="swap-horizontal-outline"
          title="Import from Spotify"
          onPress={() => navigation.navigate('SpotifyImport')}
        />
      </SettingsGroup>

      <SettingsGroup title="App" order={2}>
        <SettingsRow
          icon="color-palette-outline"
          title="Appearance"
          value={profile.theme.charAt(0).toUpperCase() + profile.theme.slice(1)}
          onPress={() => navigation.navigate('Appearance')}
        />
        <SettingsRow
          icon="notifications-outline"
          title="Notifications"
          value={notificationsOn ? undefined : 'Off'}
          onPress={() => navigation.navigate('NotificationSettings')}
        />
        <SettingsRow icon="globe-outline" title="Language" value="English" />
      </SettingsGroup>

      <SettingsGroup title="Your data" order={3}>
        {isOnlineConfigured() ? (
          <SettingsRow
            icon="cloud-outline"
            title="Account"
            detail={account ? 'Your music is saved online' : 'Save your playlists and likes online'}
            value={account ? `@${account}` : 'Sign in'}
            onPress={() => navigation.navigate('Account')}
          />
        ) : null}
        <SettingsRow
          icon="server-outline"
          title="Storage and backup"
          onPress={() => navigation.navigate('StorageDownloads')}
        />
        <SettingsRow
          icon="shield-checkmark-outline"
          title="Privacy and security"
          onPress={() => navigation.navigate('Security')}
        />
        <SettingsRow
          icon="information-circle-outline"
          title="About Sinc"
          value={`Version ${APP_VERSION}`}
          onPress={() => navigation.navigate('About')}
        />
      </SettingsGroup>

      {admin ? (
        <SettingsGroup title="Admin" order={4}>
          <SettingsRow
            icon="stats-chart-outline"
            title="Dashboard"
            detail="Installs, accounts and shared playlists"
            onPress={() => navigation.navigate('Admin')}
          />
        </SettingsGroup>
      ) : null}
    </SettingsPage>
  );
}
