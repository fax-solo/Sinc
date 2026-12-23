import { useState, type ReactNode } from 'react';
import { Image, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  AVATAR_PRESETS,
  resolveProfileAvatarUri,
  useProfileStore,
} from '../../features/profile/profileStore';
import { Text } from './Text';

interface ProfileAvatarProps {
  size: number;
  borderWidth?: number;
  borderColor?: string;
  style?: StyleProp<ViewStyle>;
  /** Editor preview overrides before the profile is saved. */
  avatarId?: string;
  customAvatarUri?: string;
  /** Rendered on top of the image (camera badge, edit pencil, ...). */
  children?: ReactNode;
}

/**
 * The single avatar renderer for the whole app. Uses the custom profile photo
 * when one is set, falls back to the chosen preset, and falls back again to the
 * profile initial if even the preset cannot be loaded (offline, dead link)
 * instead of showing a blank circle.
 */
export function ProfileAvatar({
  size,
  borderWidth = 0,
  borderColor,
  style,
  avatarId,
  customAvatarUri,
  children,
}: ProfileAvatarProps) {
  const profile = useProfileStore();
  const effectiveAvatarId = avatarId ?? profile.avatarId;
  const effectiveCustomUri =
    customAvatarUri !== undefined ? customAvatarUri : profile.customAvatarUri;
  const preset =
    AVATAR_PRESETS.find((entry) => entry.id === effectiveAvatarId) ?? AVATAR_PRESETS[0];
  const uri = resolveProfileAvatarUri({
    avatarId: effectiveAvatarId,
    customAvatarUri: effectiveCustomUri,
  });
  // Tracks failures for the currently requested avatar only, so switching to a
  // new photo starts clean instead of inheriting an old failure.
  const [failure, setFailure] = useState<{ uri: string; presetFailed: boolean } | null>(null);
  const currentFailure = failure && failure.uri === uri ? failure : null;
  const source = currentFailure ? preset.url : uri;
  const showInitial = currentFailure?.presetFailed ?? false;
  const initial = (profile.displayName.trim() || profile.username.trim() || 'S')
    .charAt(0)
    .toUpperCase();

  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          overflow: 'hidden',
          backgroundColor: preset.backgroundColor,
          borderWidth,
          borderColor,
        },
        style,
      ]}
    >
      {showInitial ? (
        <View
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text
            style={{
              fontSize: Math.max(14, Math.round(size * 0.36)),
              fontWeight: '800',
              color: '#FFFFFF',
            }}
          >
            {initial}
          </Text>
        </View>
      ) : (
        <Image
          source={{ uri: source }}
          resizeMode="cover"
          style={{ width: '100%', height: '100%' }}
          onError={() => {
            setFailure((previous) => {
              if (!previous || previous.uri !== uri) {
                return { uri, presetFailed: source === preset.url };
              }
              return { uri, presetFailed: true };
            });
          }}
        />
      )}
      {children}
    </View>
  );
}
