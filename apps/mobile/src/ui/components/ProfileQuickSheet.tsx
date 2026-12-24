import type { ComponentProps } from 'react';
import { Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './Text';
import { colors, radii, spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import { ProfileAvatar } from './ProfileAvatar';
import type { RootStackParamList } from '../../app/navigation/types';

interface ProfileQuickSheetProps {
  visible: boolean;
  onClose: () => void;
}

export function ProfileQuickSheet({ visible, onClose }: ProfileQuickSheetProps) {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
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
    <>
      <Modal
        visible={visible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={onClose}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' }}>
          <Pressable style={{ flex: 1 }} onPress={onClose} />

          <View
            style={{
              backgroundColor: '#121715',
              borderTopLeftRadius: radii.xxl,
              borderTopRightRadius: radii.xxl,
              paddingTop: spacing.md,
              paddingHorizontal: spacing.lg,
              paddingBottom: insets.bottom + spacing.lg,
              maxHeight: height * 0.85,
              flexShrink: 1,
            }}
          >
            {/* Grab Handle */}
            <View
              style={{
                width: 36,
                height: 4,
                borderRadius: 2,
                backgroundColor: colors.border,
                alignSelf: 'center',
                marginBottom: spacing.lg,
              }}
            />

            {/* User Header */}
            <Pressable
              onPress={() => navigateTo('EditProfile')}
              accessibilityRole="button"
              accessibilityLabel={
                username ? `Edit profile for ${displayName || username}` : 'Create your profile'
              }
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                marginBottom: spacing.lg,
                paddingBottom: spacing.md,
                borderBottomWidth: 1,
                borderBottomColor: colors.borderSoft,
              }}
            >
              <ProfileAvatar size={52} style={{ marginRight: spacing.md }} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                  numberOfLines={1}
                  style={{ fontSize: 18, fontWeight: '800', color: colors.text }}
                >
                  {displayName.trim() || username.trim() || 'Your profile'}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{ fontSize: 13, fontWeight: '600', color: colors.accent, marginTop: 2 }}
                >
                  {username.trim() ? `@${username.trim()}` : 'Set a username'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
            </Pressable>

            {/* Menu Items: flexGrow:0 lets the ScrollView shrink to the sheet's
                bounded height instead of expanding to its content and clipping. */}
            <ScrollView
              style={{ flexGrow: 0, flexShrink: 1 }}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: spacing.xs, paddingBottom: spacing.xs }}
            >
              <SheetRow
                icon="person-outline"
                title="Profile"
                onPress={() => {
                  onClose();
                }}
              />
              <SheetRow
                icon="settings-outline"
                title="Settings"
                onPress={() => navigateTo('Settings')}
              />
              <SheetRow
                icon="download-outline"
                title="Downloads"
                onPress={() => navigateTo('Downloads')}
              />
              <SheetRow
                icon="library-outline"
                title="Your Library"
                onPress={() => navigateTo('Main', { screen: 'Library' })}
              />
              <SheetRow
                icon="musical-notes-outline"
                title="Import from Spotify"
                onPress={() => navigateTo('SpotifyImport')}
              />
              <SheetRow
                icon="moon-outline"
                title="Sleep Timer"
                onPress={() => navigateTo('Settings')}
              />
              <SheetRow
                icon="color-palette-outline"
                title="Appearance"
                onPress={() => navigateTo('Appearance')}
              />
              <SheetRow
                icon="help-circle-outline"
                title="Help & Support"
                onPress={() => navigateTo('About')}
              />
              <SheetRow
                icon="information-circle-outline"
                title="About"
                onPress={() => navigateTo('About')}
              />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

function SheetRow({
  icon,
  title,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 48,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: spacing.sm,
        borderRadius: radii.sm,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <View style={{ width: 32, alignItems: 'flex-start' }}>
        <Ionicons name={icon} size={20} color={colors.textSecondary} />
      </View>
      <Text style={{ flex: 1, fontSize: 15, fontWeight: '600', color: colors.text }}>{title}</Text>
      <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
    </Pressable>
  );
}
