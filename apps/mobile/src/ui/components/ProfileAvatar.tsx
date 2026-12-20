import { useState, type ReactNode } from 'react';
import { Image, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  AVATAR_PRESETS,
  resolveProfileAvatarUri,
  useProfileStore,
} from '../../features/profile/profileStore';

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
 * when one is set, falls back to the chosen preset, and falls back again if the
 * custom URI cannot be loaded (deleted file, dead link) instead of showing a
 * blank circle.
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
  const [failedUris, setFailedUris] = useState<ReadonlySet<string>>(new Set());
  const source = failedUris.has(uri) ? preset.url : uri;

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
      <Image
        source={{ uri: source }}
        resizeMode="cover"
        style={{ width: '100%', height: '100%' }}
        onError={() => {
          if (source === preset.url) return;
          setFailedUris((previous) => new Set(previous).add(uri));
        }}
      />
      {children}
    </View>
  );
}
