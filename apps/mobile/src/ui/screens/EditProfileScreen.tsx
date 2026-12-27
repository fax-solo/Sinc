import { useRef, useState } from 'react';
import { Image, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import { PrimaryButton } from '../components/Buttons';
import { Field } from '../components/Fields';
import { Springy } from '../components/Motion';
import { PillButton } from '../components/Rows';
import { SettingsGroup, SettingsPage } from '../components/Settings';
import { colors, pageGutter, spacing } from '../theme';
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
import { useAccountStore } from '../../services/online/accountStore';
import { ConfirmDialog, toast } from '../components/Overlays';

interface FieldErrors {
  username?: string;
  displayName?: string;
  bio?: string;
}

export function EditProfileScreen() {
  const navigation = useNavigation();

  const profile = useProfileStore();
  const account = useAccountStore((state) => state.username);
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
    if (account) profile.updateProfile({ username: account });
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
    <SettingsPage title="Your profile" onBack={() => navigation.goBack()}>
      <SettingsGroup plain>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg }}>
          <Springy onPress={() => void handlePickPhoto()} label="Choose profile photo">
            <ProfileAvatar
              size={116}
              borderWidth={3}
              borderColor={accentColor}
              avatarId={selectedAvatarId}
              customAvatarUri={customAvatarUrl}
            />
            <View
              style={{
                position: 'absolute',
                bottom: 0,
                right: 0,
                width: 38,
                height: 38,
                borderRadius: 19,
                backgroundColor: accentColor,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ionicons name="camera" size={19} color={colors.onAccent} />
            </View>
          </Springy>
          <View style={{ flex: 1, alignItems: 'flex-start', gap: spacing.xs }}>
            <PillButton label="Upload photo" onPress={() => void handlePickPhoto()} />
            <PillButton
              label="Use a link"
              active={showCustomAvatar}
              onPress={() => setShowCustomAvatar((shown) => !shown)}
            />
            {trimmedCustomUrl ? (
              <PillButton
                label="Remove photo"
                danger
                onPress={() => {
                  setCustomAvatarUrl('');
                  setShowCustomAvatar(false);
                }}
              />
            ) : null}
          </View>
        </View>
        {showCustomAvatar ? (
          <View style={{ marginTop: spacing.md }}>
            <Field
              label="Image link"
              value={customAvatarUrl}
              onChangeText={setCustomAvatarUrl}
              placeholder="https://example.com/avatar.jpg"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              accessibilityLabel="Image link"
              error={customUrlInvalid ? 'Must start with http://, https://, or file://' : undefined}
            />
          </View>
        ) : null}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginTop: spacing.lg, marginHorizontal: -pageGutter }}
          contentContainerStyle={{ gap: spacing.sm, paddingHorizontal: pageGutter }}
        >
          {AVATAR_PRESETS.map((preset) => {
            const selected = !trimmedCustomUrl && preset.id === selectedAvatarId;
            return (
              <Springy
                key={preset.id}
                onPress={() => {
                  setSelectedAvatarId(preset.id);
                  setCustomAvatarUrl('');
                }}
                label={`Avatar ${preset.name}`}
                state={{ selected }}
                give={0.88}
              >
                <Image
                  source={{ uri: preset.url }}
                  style={{
                    width: 68,
                    height: 68,
                    borderRadius: 34,
                    backgroundColor: preset.backgroundColor,
                    borderWidth: 3,
                    borderColor: selected ? accentColor : 'transparent',
                  }}
                />
              </Springy>
            );
          })}
        </ScrollView>
      </SettingsGroup>

      <SettingsGroup plain order={1}>
        <View style={{ gap: spacing.lg }}>
          <Field
            label="Username"
            hint={
              account
                ? 'You sign in with this name, so it stays the same.'
                : 'Letters, numbers and underscores. Shown as @username.'
            }
            editable={!account}
            value={username}
            onChangeText={(text) => {
              setUsername(text.slice(0, MAX_USERNAME_LENGTH));
              if (errors.username) setErrors((prev) => ({ ...prev, username: undefined }));
            }}
            placeholder="your_handle"
            maxLength={MAX_USERNAME_LENGTH}
            error={errors.username}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Username"
          />
          <Field
            label="Display name"
            hint="Optional. Shown above your username."
            value={displayName}
            onChangeText={(text) => {
              setDisplayName(text.slice(0, MAX_DISPLAY_NAME_LENGTH));
              if (errors.displayName) setErrors((prev) => ({ ...prev, displayName: undefined }));
            }}
            placeholder="Your name"
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            error={errors.displayName}
            accessibilityLabel="Display name"
          />
          <Field
            label="Bio"
            hint={`${bio.length} of ${MAX_BIO_LENGTH}`}
            value={bio}
            onChangeText={(text) => {
              setBio(text.slice(0, MAX_BIO_LENGTH));
              if (errors.bio) setErrors((prev) => ({ ...prev, bio: undefined }));
            }}
            placeholder="Tell people what you listen to"
            maxLength={MAX_BIO_LENGTH}
            error={errors.bio}
            multiline
            accessibilityLabel="Bio"
          />
        </View>
      </SettingsGroup>

      <View style={{ gap: spacing.xs }}>
        <PrimaryButton
          label="Save"
          accessibilityLabel={saveInProgress ? 'Saving profile' : 'Save profile changes'}
          loading={saveInProgress}
          onPress={() => void handleSave()}
        />
        <PrimaryButton
          label="Reset profile"
          variant="ghost"
          onPress={() => setResetPromptVisible(true)}
        />
      </View>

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
    </SettingsPage>
  );
}
