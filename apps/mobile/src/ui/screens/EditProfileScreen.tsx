import { useRef, useState, type ComponentProps } from 'react';
import { Image, Pressable, ScrollView, TextInput, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { colors, radii, spacing } from '../theme';
import {
  AVATAR_PRESETS,
  isValidAvatarUrl,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_USERNAME_LENGTH,
  normalizeUsername,
  useProfileStore,
  validateProfileDraft,
} from '../../features/profile/profileStore';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { nativeBridge } from '../../services/native';
import {
  getBackupStorageAccess,
  requestBackupStorageAccess,
  saveBackupToDevice,
  saveBackupWithPicker,
} from '../../services/backup/backupService';
import { ConfirmDialog, toast } from '../components/Overlays';

interface FieldErrors {
  username?: string;
  displayName?: string;
  bio?: string;
}

export function EditProfileScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();

  const profile = useProfileStore();
  const [username, setUsername] = useState(profile.username);
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [bio, setBio] = useState(profile.bio);
  const [selectedAvatarId, setSelectedAvatarId] = useState(profile.avatarId);
  const [customAvatarUrl, setCustomAvatarUrl] = useState(profile.customAvatarUri ?? '');
  const [showCustomAvatar, setShowCustomAvatar] = useState(Boolean(profile.customAvatarUri));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [backupPromptVisible, setBackupPromptVisible] = useState(false);
  const [resetPromptVisible, setResetPromptVisible] = useState(false);
  const [saveInProgress, setSaveInProgress] = useState(false);
  // Ref guard closes the gap between a tap and the disabled re-render.
  const saveInFlight = useRef(false);

  const trimmedCustomUrl = customAvatarUrl.trim();
  const customUrlInvalid = trimmedCustomUrl.length > 0 && !isValidAvatarUrl(trimmedCustomUrl);

  const handlePickPhoto = async () => {
    try {
      const picked = await nativeBridge.backup.pickImage?.();
      if (picked) {
        setCustomAvatarUrl(picked);
        setShowCustomAvatar(true);
      } else if (!nativeBridge.backup.available()) {
        setShowCustomAvatar(true);
        toast('Photo picker is unavailable here; paste an image URL instead', 'default');
      }
    } catch {
      toast('Could not open photo picker', 'error');
    }
  };

  const finishAfterBackup = (message: string, tone: 'success' | 'default' | 'error') => {
    saveInFlight.current = false;
    setSaveInProgress(false);
    setBackupPromptVisible(false);
    toast(message, tone);
    navigation.goBack();
  };

  const saveBackupAndFinish = async () => {
    const res = await saveBackupToDevice();
    if (res.success) {
      finishAfterBackup('Profile updated and backed up', 'success');
    } else if (res.errorCode === 'STORAGE_PERMISSION_REQUIRED') {
      saveInFlight.current = false;
      setSaveInProgress(false);
      setBackupPromptVisible(true);
    } else {
      finishAfterBackup('Profile updated, but the backup could not be saved', 'default');
    }
  };

  const handleSave = async () => {
    if (saveInFlight.current) return;

    const draftErrors = validateProfileDraft(
      { username, displayName, bio },
      { currentUsername: profile.username }
    );
    if (Object.keys(draftErrors).length > 0) {
      setErrors(draftErrors);
      toast(
        draftErrors.username ??
          draftErrors.displayName ??
          draftErrors.bio ??
          'Check your profile details',
        'error'
      );
      return;
    }
    if (customUrlInvalid) {
      toast('Enter a valid http://, https://, or file:// image URI', 'error');
      return;
    }

    setErrors({});
    saveInFlight.current = true;
    setSaveInProgress(true);

    // Local profile is authoritative on this device. Empty optional fields are
    // stored as empty (cleared), while the username can never be blank here
    // because it was validated above.
    try {
      profile.updateProfile({
        username: normalizeUsername(username),
        displayName: displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH),
        bio: bio.trim().slice(0, MAX_BIO_LENGTH),
        avatarId: selectedAvatarId,
        customAvatarUri: trimmedCustomUrl || undefined,
      });
    } catch {
      saveInFlight.current = false;
      setSaveInProgress(false);
      toast('Could not save your profile. Please try again.', 'error');
      return;
    }

    try {
      const access = await getBackupStorageAccess();
      if (access && !access.granted) {
        saveInFlight.current = false;
        setSaveInProgress(false);
        setBackupPromptVisible(true);
        return;
      }
      await saveBackupAndFinish();
    } catch {
      saveInFlight.current = false;
      setSaveInProgress(false);
      toast('Profile updated, but the backup could not be saved', 'default');
      navigation.goBack();
    }
  };

  const handleAllowBackupAccess = async () => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setBackupPromptVisible(false);
    setSaveInProgress(true);
    try {
      const granted = await requestBackupStorageAccess();
      if (granted) {
        await saveBackupAndFinish();
        return;
      }
      const res = await saveBackupWithPicker();
      if (res.success) {
        finishAfterBackup('Profile updated and backup saved to the selected file', 'success');
      } else if (res.cancelled) {
        finishAfterBackup('Profile updated. Recovery backup was not saved.', 'default');
      } else {
        finishAfterBackup('Profile updated, but the backup could not be saved', 'default');
      }
    } catch {
      finishAfterBackup('Profile updated, but the backup could not be saved', 'default');
    }
  };

  const handleSkipBackupPrompt = () => {
    finishAfterBackup(
      'Profile updated. Save a backup from Storage & Downloads to protect it.',
      'default'
    );
  };

  const handleReset = () => {
    setResetPromptVisible(false);
    profile.resetProfile();
    const fresh = useProfileStore.getState();
    setUsername(fresh.username);
    setDisplayName(fresh.displayName);
    setBio(fresh.bio);
    setSelectedAvatarId(fresh.avatarId);
    setCustomAvatarUrl('');
    setShowCustomAvatar(false);
    setErrors({});
    toast('Profile reset', 'default');
  };

  const accentColor = profile.accentColor || colors.accent;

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
          accessibilityRole="button"
          accessibilityLabel="Go back"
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
        <Text style={{ fontSize: 18, fontWeight: '700', color: colors.text }}>Edit Profile</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Avatar */}
        <View style={{ alignItems: 'center', marginVertical: spacing.lg }}>
          <View style={{ position: 'relative' }}>
            <ProfileAvatar
              size={96}
              borderWidth={2}
              borderColor={accentColor}
              avatarId={selectedAvatarId}
              customAvatarUri={customAvatarUrl}
            />
            <Pressable
              onPress={() => void handlePickPhoto()}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Choose profile photo"
              style={({ pressed }) => ({
                position: 'absolute',
                bottom: 0,
                right: 0,
                width: 30,
                height: 30,
                borderRadius: 15,
                backgroundColor: accentColor,
                borderWidth: 2,
                borderColor: colors.background,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Ionicons name="camera" size={15} color={colors.onAccent} />
            </Pressable>
          </View>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              gap: spacing.sm,
              justifyContent: 'center',
              marginTop: spacing.md,
            }}
          >
            <AvatarAction
              icon="image-outline"
              label="Upload photo"
              onPress={() => void handlePickPhoto()}
            />
            <AvatarAction
              icon="link-outline"
              label="Image URL"
              onPress={() => setShowCustomAvatar(true)}
            />
            {trimmedCustomUrl ? (
              <AvatarAction
                icon="trash-outline"
                label="Remove"
                onPress={() => {
                  setCustomAvatarUrl('');
                  setShowCustomAvatar(false);
                }}
              />
            ) : null}
          </View>
          <Text
            variant="caption"
            align="center"
            style={{ color: colors.textMuted, marginTop: spacing.sm }}
          >
            A photo from your device, an image link, or a preset below.
          </Text>
        </View>

        {/* Username */}
        <ProfileField
          label="Username"
          value={username}
          onChangeText={(text) => {
            setUsername(text.slice(0, MAX_USERNAME_LENGTH));
            if (errors.username) setErrors((prev) => ({ ...prev, username: undefined }));
          }}
          placeholder="your_handle"
          maxLength={MAX_USERNAME_LENGTH}
          error={errors.username}
          helper="Letters, numbers and underscores. Shown as @username."
          autoCapitalize="none"
          autoCorrect={false}
        />

        {/* Display name */}
        <ProfileField
          label="Display name"
          value={displayName}
          onChangeText={(text) => {
            setDisplayName(text.slice(0, MAX_DISPLAY_NAME_LENGTH));
            if (errors.displayName) setErrors((prev) => ({ ...prev, displayName: undefined }));
          }}
          placeholder="Your name"
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          error={errors.displayName}
          helper="Optional. Shown above your username."
        />

        {/* Bio */}
        <ProfileField
          label="Bio"
          value={bio}
          onChangeText={(text) => {
            setBio(text.slice(0, MAX_BIO_LENGTH));
            if (errors.bio) setErrors((prev) => ({ ...prev, bio: undefined }));
          }}
          placeholder="Tell people what you listen to"
          maxLength={MAX_BIO_LENGTH}
          error={errors.bio}
          multiline
        />

        {/* Avatar presets */}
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
                  accessibilityRole="button"
                  accessibilityLabel={`Avatar ${preset.name}`}
                  style={({ pressed }) => ({
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  <Image
                    source={{ uri: preset.url }}
                    style={{
                      width: 64,
                      height: 64,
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
                width: 64,
                height: 64,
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
                  <Pressable
                    onPress={() => setCustomAvatarUrl('')}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel="Clear image URL"
                  >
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

        {/* Actions */}
        <View style={{ gap: spacing.md, marginTop: spacing.sm }}>
          <Pressable
            onPress={() => void handleSave()}
            disabled={saveInProgress}
            accessibilityRole="button"
            accessibilityLabel={saveInProgress ? 'Saving profile' : 'Save profile changes'}
            style={({ pressed }) => ({
              backgroundColor: accentColor,
              borderRadius: radii.full,
              paddingVertical: 16,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed || saveInProgress ? 0.85 : 1,
            })}
          >
            <Text style={{ color: colors.onAccent, fontSize: 16, fontWeight: '700' }}>
              {saveInProgress ? 'Saving…' : 'Save Changes'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Cancel editing"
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
            onPress={() => setResetPromptVisible(true)}
            accessibilityRole="button"
            accessibilityLabel="Reset profile"
            style={({ pressed }) => ({
              paddingVertical: 10,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text style={{ color: colors.textMuted, fontSize: 13, fontWeight: '600' }}>
              Reset profile
            </Text>
          </Pressable>
        </View>
      </ScrollView>

      <ConfirmDialog
        visible={backupPromptVisible}
        title="Allow Sinc storage access?"
        message="Sinc needs All files access to save your profile backup in Music/Sinc so it survives reinstalling the app. If you prefer not to allow it, you can still save a backup file manually with the system picker."
        confirmLabel="Allow access"
        cancelLabel="Not now"
        onConfirm={() => void handleAllowBackupAccess()}
        onCancel={handleSkipBackupPrompt}
      />

      <ConfirmDialog
        visible={resetPromptVisible}
        title="Reset profile?"
        message="This clears your username, display name, bio and avatar on this device. Your library, playlists and listening history are kept."
        confirmLabel="Reset"
        cancelLabel="Cancel"
        onConfirm={handleReset}
        onCancel={() => setResetPromptVisible(false)}
      />
    </View>
  );
}

function ProfileField({
  label,
  value,
  onChangeText,
  placeholder,
  maxLength,
  error,
  helper,
  multiline,
  autoCapitalize,
  autoCorrect,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  maxLength: number;
  error?: string;
  helper?: string;
  multiline?: boolean;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  autoCorrect?: boolean;
}) {
  return (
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
          {label}
        </Text>
        <Text variant="caption" style={{ color: colors.textMuted }}>
          {value.length}/{maxLength}
        </Text>
      </View>
      <View
        style={{
          backgroundColor: colors.card,
          borderRadius: radii.md,
          borderWidth: 1,
          borderColor: error ? colors.error : colors.borderSoft,
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
        }}
      >
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          maxLength={maxLength}
          multiline={multiline}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          accessibilityLabel={label}
          style={{
            color: colors.text,
            fontSize: 15,
            fontWeight: '600',
            padding: 0,
            minHeight: multiline ? 44 : undefined,
            textAlignVertical: multiline ? 'top' : 'center',
          }}
        />
      </View>
      {error ? (
        <Text variant="caption" style={{ color: colors.error, marginTop: 4 }}>
          {error}
        </Text>
      ) : helper ? (
        <Text variant="caption" style={{ color: colors.textMuted, marginTop: 4 }}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}

function AvatarAction({
  icon,
  label,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: colors.borderSoft,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <Ionicons name={icon} size={14} color={colors.textSecondary} />
      <Text variant="small" style={{ fontWeight: '600' }}>
        {label}
      </Text>
    </Pressable>
  );
}
