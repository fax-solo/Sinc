import { useState } from 'react';
import { Image, Pressable, ScrollView, TextInput, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { colors, radii, spacing } from '../theme';
import {
  ACCENT_COLORS,
  AVATAR_PRESETS,
  BADGE_PRESETS,
  isValidAvatarUrl,
  MAX_BADGE_LENGTH,
  MAX_BIO_LENGTH,
  MAX_USERNAME_LENGTH,
  resolveProfileAvatarUri,
  useProfileStore,
} from '../../features/profile/profileStore';
import { nativeBridge } from '../../services/native';
import { saveBackupToDevice } from '../../services/backup/backupService';
import { toast } from '../components/Overlays';

export function EditProfileScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();

  const profile = useProfileStore();
  const [username, setUsername] = useState(profile.username);
  const [bio, setBio] = useState(profile.bio);
  const [badge, setBadge] = useState(profile.badge);
  const [accentColor, setAccentColor] = useState(profile.accentColor);
  const [selectedAvatarId, setSelectedAvatarId] = useState(profile.avatarId);
  const [customAvatarUrl, setCustomAvatarUrl] = useState(profile.customAvatarUri ?? '');
  const [showCustomAvatar, setShowCustomAvatar] = useState(Boolean(profile.customAvatarUri));

  const selectedPreset = AVATAR_PRESETS.find((p) => p.id === selectedAvatarId) ?? AVATAR_PRESETS[0];
  const previewUri = resolveProfileAvatarUri({
    avatarId: selectedAvatarId,
    customAvatarUri: customAvatarUrl,
  });
  const trimmedCustomUrl = customAvatarUrl.trim();
  const customUrlInvalid = trimmedCustomUrl.length > 0 && !isValidAvatarUrl(trimmedCustomUrl);

  const handlePickPhoto = async () => {
    try {
      const picked = await nativeBridge.backup.pickImage?.();
      if (picked) {
        setCustomAvatarUrl(picked);
        setShowCustomAvatar(true);
      } else if (!nativeBridge.backup.available()) {
        setShowCustomAvatar((prev) => !prev);
      }
    } catch {
      toast('Could not open photo picker', 'error');
    }
  };

  const handleSave = async () => {
    if (customUrlInvalid) {
      toast('Enter a valid http://, https://, or file:// image URI', 'error');
      return;
    }
    profile.updateProfile({
      username: (username.trim() || 'Solo').slice(0, MAX_USERNAME_LENGTH),
      bio: (bio.trim() || 'Music Lover 🎵').slice(0, MAX_BIO_LENGTH),
      badge: badge.trim().slice(0, MAX_BADGE_LENGTH),
      accentColor,
      avatarId: selectedAvatarId,
      customAvatarUri: trimmedCustomUrl || undefined,
    });
    // Persist to phone storage backup automatically
    void saveBackupToDevice();
    toast('Profile updated successfully', 'success');
    navigation.goBack();
  };

  const handleReset = () => {
    profile.resetProfile();
    const fresh = useProfileStore.getState();
    setUsername(fresh.username);
    setBio(fresh.bio);
    setBadge(fresh.badge);
    setAccentColor(fresh.accentColor);
    setSelectedAvatarId(fresh.avatarId);
    setCustomAvatarUrl('');
    setShowCustomAvatar(false);
    toast('Profile reset to defaults', 'default');
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {/* Header */}
      <View
        style={{
          paddingTop: insets.top + spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingBottom: spacing.md,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: colors.card,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="chevron-back" size={20} color={colors.text} />
        </Pressable>
        <Text variant="headline">Edit Profile</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Avatar Display with Camera Button */}
        <View style={{ alignItems: 'center', marginVertical: spacing.lg }}>
          <View style={{ position: 'relative' }}>
            <Image
              source={{ uri: previewUri }}
              style={{
                width: 108,
                height: 108,
                borderRadius: 54,
                backgroundColor: selectedPreset.backgroundColor,
                borderWidth: 3,
                borderColor: accentColor,
              }}
            />
            <Pressable
              onPress={() => void handlePickPhoto()}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Choose profile photo"
              style={({ pressed }) => ({
                position: 'absolute',
                bottom: 2,
                right: 2,
                width: 32,
                height: 32,
                borderRadius: 16,
                backgroundColor: accentColor,
                borderWidth: 2,
                borderColor: colors.background,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Ionicons name="camera" size={16} color={colors.onAccent} />
            </Pressable>
          </View>
        </View>

        {/* Username Field */}
        <View style={{ marginBottom: spacing.lg }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: spacing.xs,
            }}
          >
            <Text variant="caption" style={{ color: colors.textSecondary }}>
              Username
            </Text>
            <Text variant="caption" style={{ color: colors.textMuted }}>
              {username.length}/{MAX_USERNAME_LENGTH}
            </Text>
          </View>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            }}
          >
            <TextInput
              value={username}
              onChangeText={(text) => setUsername(text.slice(0, MAX_USERNAME_LENGTH))}
              placeholder="Username"
              placeholderTextColor={colors.textMuted}
              style={{
                color: colors.text,
                fontSize: 16,
                fontWeight: '600',
                padding: 0,
              }}
            />
          </View>
        </View>

        {/* Bio Field */}
        <View style={{ marginBottom: spacing.lg }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: spacing.xs,
            }}
          >
            <Text variant="caption" style={{ color: colors.textSecondary }}>
              Bio
            </Text>
            <Text variant="caption" style={{ color: colors.textMuted }}>
              {bio.length}/100
            </Text>
          </View>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            }}
          >
            <TextInput
              value={bio}
              onChangeText={(text) => setBio(text.slice(0, 100))}
              placeholder="Music Lover 🎵"
              placeholderTextColor={colors.textMuted}
              multiline
              numberOfLines={2}
              style={{
                color: colors.text,
                fontSize: 15,
                padding: 0,
                minHeight: 44,
              }}
            />
          </View>
        </View>

        {/* Avatar Preset Selection */}
        <View style={{ marginBottom: spacing.lg }}>
          <Text variant="caption" style={{ marginBottom: spacing.sm, color: colors.textSecondary }}>
            Avatar
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: spacing.md }}
          >
            {AVATAR_PRESETS.map((preset) => {
              const isSelected = !trimmedCustomUrl && preset.id === selectedAvatarId;
              return (
                <Pressable
                  key={preset.id}
                  onPress={() => {
                    setSelectedAvatarId(preset.id);
                    setCustomAvatarUrl('');
                  }}
                  style={({ pressed }) => ({
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  <Image
                    source={{ uri: preset.url }}
                    style={{
                      width: 68,
                      height: 68,
                      borderRadius: radii.md,
                      backgroundColor: preset.backgroundColor,
                      borderWidth: isSelected ? 3 : 1,
                      borderColor: isSelected ? accentColor : colors.borderSoft,
                    }}
                  />
                </Pressable>
              );
            })}
            <Pressable
              onPress={() => setShowCustomAvatar((prev) => !prev)}
              accessibilityRole="button"
              accessibilityLabel="Use custom avatar URL"
              style={({ pressed }) => ({
                width: 68,
                height: 68,
                borderRadius: radii.md,
                backgroundColor: colors.card,
                borderWidth: showCustomAvatar || trimmedCustomUrl ? 2 : 1,
                borderColor: showCustomAvatar || trimmedCustomUrl ? accentColor : colors.borderSoft,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Ionicons name="link-outline" size={22} color={colors.textMuted} />
            </Pressable>
          </ScrollView>
          {showCustomAvatar ? (
            <View style={{ marginTop: spacing.sm, gap: spacing.xs }}>
              <View
                style={{
                  backgroundColor: colors.card,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: customUrlInvalid ? colors.error : colors.borderSoft,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: spacing.xs,
                }}
              >
                <TextInput
                  value={customAvatarUrl}
                  onChangeText={setCustomAvatarUrl}
                  placeholder="https://example.com/avatar.jpg"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  style={{ flex: 1, color: colors.text, fontSize: 14, padding: 0 }}
                />
                {customAvatarUrl ? (
                  <Pressable onPress={() => setCustomAvatarUrl('')} hitSlop={8}>
                    <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>
              <Pressable
                onPress={() => void handlePickPhoto()}
                accessibilityRole="button"
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: spacing.xs,
                  backgroundColor: colors.card,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: colors.borderSoft,
                  paddingVertical: 10,
                  opacity: pressed ? 0.75 : 1,
                })}
              >
                <Ionicons name="image-outline" size={16} color={accentColor} />
                <Text variant="small" style={{ color: colors.text, fontWeight: '600' }}>
                  Choose photo from device
                </Text>
              </Pressable>
            </View>
          ) : null}
          {customUrlInvalid ? (
            <Text variant="caption" style={{ color: colors.error, marginTop: 4 }}>
              Must start with http://, https://, or file://
            </Text>
          ) : null}
        </View>

        {/* Badge / Status Picker */}
        <View style={{ marginBottom: spacing.lg }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: spacing.xs,
            }}
          >
            <Text variant="caption" style={{ color: colors.textSecondary }}>
              Badge
            </Text>
            <Text variant="caption" style={{ color: colors.textMuted }}>
              {badge.length}/{MAX_BADGE_LENGTH}
            </Text>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: spacing.xs, marginBottom: spacing.sm }}
          >
            {BADGE_PRESETS.map((preset) => {
              const active = badge.trim() === preset;
              return (
                <Pressable
                  key={preset}
                  onPress={() => setBadge(active ? '' : preset)}
                  style={({ pressed }) => ({
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: radii.full,
                    backgroundColor: active ? `${accentColor}28` : colors.card,
                    borderWidth: 1,
                    borderColor: active ? accentColor : colors.borderSoft,
                    opacity: pressed ? 0.75 : 1,
                  })}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '700',
                      color: active ? accentColor : colors.textSecondary,
                    }}
                  >
                    {preset}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View
            style={{
              backgroundColor: colors.card,
              borderRadius: radii.md,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.sm,
            }}
          >
            <TextInput
              value={badge}
              onChangeText={(text) => setBadge(text.slice(0, MAX_BADGE_LENGTH))}
              placeholder="Custom badge (optional)"
              placeholderTextColor={colors.textMuted}
              style={{ color: colors.text, fontSize: 14, padding: 0 }}
            />
          </View>
        </View>

        {/* Accent Color Selection */}
        <View style={{ marginBottom: spacing.xl }}>
          <Text variant="caption" style={{ marginBottom: spacing.sm, color: colors.textSecondary }}>
            Accent Color
          </Text>
          <View style={{ flexDirection: 'row', gap: spacing.md, flexWrap: 'wrap' }}>
            {ACCENT_COLORS.map((swatch) => {
              const isSelected = accentColor.toLowerCase() === swatch.color.toLowerCase();
              return (
                <Pressable
                  key={swatch.id}
                  onPress={() => setAccentColor(swatch.color)}
                  accessibilityRole="button"
                  accessibilityLabel={`Accent color ${swatch.label}`}
                  style={({ pressed }) => ({
                    width: 40,
                    height: 40,
                    borderRadius: 20,
                    backgroundColor: swatch.color,
                    borderWidth: isSelected ? 3 : 1,
                    borderColor: isSelected ? colors.text : colors.borderSoft,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  {isSelected ? <Ionicons name="checkmark" size={18} color="#000" /> : null}
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Buttons */}
        <View style={{ gap: spacing.md, marginTop: spacing.md }}>
          <Pressable
            onPress={handleSave}
            style={({ pressed }) => ({
              backgroundColor: accentColor,
              borderRadius: radii.full,
              paddingVertical: 16,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text style={{ color: colors.onAccent, fontSize: 16, fontWeight: '700' }}>
              Save Changes
            </Text>
          </Pressable>

          <Pressable
            onPress={() => navigation.goBack()}
            style={({ pressed }) => ({
              paddingVertical: 14,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text style={{ color: colors.textSecondary, fontSize: 15, fontWeight: '600' }}>
              Cancel
            </Text>
          </Pressable>

          <Pressable
            onPress={handleReset}
            style={({ pressed }) => ({
              paddingVertical: 10,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text style={{ color: colors.textMuted, fontSize: 13, fontWeight: '600' }}>
              Reset to Defaults
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}
