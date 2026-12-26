import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Text } from './Text';
import { Springy } from './Motion';
import { BottomSheet, SheetRow } from './Overlays';
import { colors, spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import { ProfileAvatar } from './ProfileAvatar';
import type { RootStackParamList } from '../../app/navigation/types';

interface ProfileQuickSheetProps {
  visible: boolean;
  onClose: () => void;
}

export function ProfileQuickSheet({ visible, onClose }: ProfileQuickSheetProps) {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const username = useProfileStore((state) => state.username);
  const displayName = useProfileStore((state) => state.displayName);

  const navigateTo = (
    screen: keyof RootStackParamList,
    params?: RootStackParamList[keyof RootStackParamList]
  ) => {
    onClose();
    if (params) {
      (navigation.navigate as (s: string, p?: unknown) => void)(screen, params);
    } else {
      (navigation.navigate as (s: string) => void)(screen);
    }
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} scroll>
      <Springy
        onPress={() => navigateTo('EditProfile')}
        label={username ? `Edit profile for ${displayName || username}` : 'Create your profile'}
        give={0.98}
        outerStyle={{ marginHorizontal: spacing.lg, marginBottom: spacing.sm }}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          padding: spacing.sm,
          paddingRight: spacing.md,
          borderRadius: 24,
          backgroundColor: colors.glass,
        }}
      >
        <ProfileAvatar size={60} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ fontSize: 21, lineHeight: 26, fontWeight: '900', letterSpacing: -0.6 }}
          >
            {displayName.trim() || username.trim() || 'Your profile'}
          </Text>
          <Text numberOfLines={1} variant="bodyStrong" style={{ color: colors.accentBright }}>
            {username.trim() ? `@${username.trim()}` : 'Set a username'}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Springy>

      <SheetRow icon="settings-outline" label="Settings" onPress={() => navigateTo('Settings')} />
      <SheetRow icon="download-outline" label="Downloads" onPress={() => navigateTo('Downloads')} />
      <SheetRow
        icon="library-outline"
        label="Your Library"
        onPress={() => navigateTo('Main', { screen: 'Library' })}
      />
      <SheetRow
        icon="swap-horizontal-outline"
        label="Import from Spotify"
        onPress={() => navigateTo('SpotifyImport')}
      />
      <SheetRow
        icon="color-palette-outline"
        label="Appearance"
        onPress={() => navigateTo('Appearance')}
      />
      <SheetRow
        icon="information-circle-outline"
        label="Help and about"
        onPress={() => navigateTo('About')}
      />
    </BottomSheet>
  );
}
