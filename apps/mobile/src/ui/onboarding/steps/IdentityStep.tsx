import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Animated,
  Image,
  Pressable,
  ScrollView,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { PrimaryButton } from '../../components/Buttons';
import { ProfileAvatar } from '../../components/ProfileAvatar';
import { toast } from '../../components/Overlays';
import { colors, radii, spacing } from '../../theme';
import {
  AVATAR_PRESETS,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_USERNAME_LENGTH,
  isValidAvatarUrl,
  normalizeUsername,
  useProfileStore,
} from '../../../features/profile/profileStore';
import {
  emptyOnboardingDraft,
  validateIdentityDraft,
  type IdentityDraftErrors,
  type OnboardingDraft,
} from '../../../features/onboarding/onboardingModel';
import { useOnboardingStore } from '../../../features/onboarding/onboardingStore';
import { nativeBridge } from '../../../services/native';

/**
 * Step 2: the local identity. Reuses the profile store's avatar presets,
 * validation rules and the native photo picker - no second profile model and
 * no server call (there is nothing to check availability against).
 */
export function IdentityStep({
  reduceMotion,
  onNext,
}: {
  reduceMotion: boolean;
  onNext: () => void;
}) {
  const initialDraft = useOnboardingStore.getState().record?.draft ?? emptyOnboardingDraft();
  const [username, setUsername] = useState(initialDraft.username);
  const [displayName, setDisplayName] = useState(initialDraft.displayName);
  const [avatarId, setAvatarId] = useState(initialDraft.avatarId);
  const [customAvatarUri, setCustomAvatarUri] = useState(initialDraft.customAvatarUri ?? '');
  const [showUrlInput, setShowUrlInput] = useState(Boolean(initialDraft.customAvatarUri));
  const [errors, setErrors] = useState<IdentityDraftErrors>({});

  const displayNameRef = useRef<TextInput>(null);
  const [avatarOpacity] = useState(() => new Animated.Value(1));
  const avatarKey = useRef(customAvatarUri.trim() || avatarId);

  const trimmedCustomUri = customAvatarUri.trim();
  const customUriInvalid = trimmedCustomUri.length > 0 && !isValidAvatarUrl(trimmedCustomUri);

  const commit = (patch: Partial<OnboardingDraft>) => {
    useOnboardingStore.getState().updateDraft(patch);
  };

  // Smooth avatar preview updates; skipped entirely when motion is reduced.
  useEffect(() => {
    const nextKey = trimmedCustomUri || avatarId;
    if (avatarKey.current === nextKey) return;
    avatarKey.current = nextKey;
    if (reduceMotion) return;
    avatarOpacity.setValue(0);
    Animated.timing(avatarOpacity, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [avatarId, trimmedCustomUri, reduceMotion, avatarOpacity]);

  const selectPreset = (presetId: string) => {
    setAvatarId(presetId);
    setCustomAvatarUri('');
    commit({ avatarId: presetId, customAvatarUri: undefined });
  };

  const handlePickPhoto = async () => {
    try {
      const picked = await nativeBridge.backup.pickImage?.();
      if (picked) {
        setCustomAvatarUri(picked);
        setShowUrlInput(true);
        commit({ customAvatarUri: picked });
      } else if (!nativeBridge.backup.available()) {
        setShowUrlInput(true);
        toast('Photo picker is unavailable here; paste an image URL instead', 'default');
      }
    } catch {
      toast('Could not open photo picker', 'error');
    }
  };

  const handleNext = () => {
    const nextErrors = validateIdentityDraft(
      { username, displayName },
      { currentUsername: useProfileStore.getState().username }
    );
    if (nextErrors.username || nextErrors.displayName) {
      setErrors(nextErrors);
      return;
    }
    if (customUriInvalid) {
      toast('Enter a valid http://, https://, or file:// image link', 'error');
      return;
    }
    commit({
      username: normalizeUsername(username),
      displayName: displayName.trim(),
      avatarId,
      customAvatarUri: trimmedCustomUri || undefined,
    });
    onNext();
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.md,
          paddingBottom: spacing.lg,
        }}
      >
        <Text style={{ fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.8 }}>
          Make it yours
        </Text>
        <Text
          variant="body"
          color="textSecondary"
          style={{ marginTop: 6, marginBottom: spacing.lg }}
        >
          The name and face your music knows you by.
        </Text>

        {/* Avatar preview + photo picker */}
        <View style={{ alignItems: 'center', marginBottom: spacing.md }}>
          <View style={{ position: 'relative' }}>
            <Animated.View style={{ opacity: avatarOpacity }}>
              <ProfileAvatar
                size={104}
                borderWidth={2}
                borderColor={colors.accent}
                avatarId={avatarId}
                customAvatarUri={trimmedCustomUri}
              />
            </Animated.View>
            <Pressable
              onPress={() => void handlePickPhoto()}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Choose profile photo"
              style={({ pressed }) => ({
                position: 'absolute',
                bottom: 0,
                right: 0,
                width: 32,
                height: 32,
                borderRadius: 16,
                backgroundColor: colors.accent,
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

        {/* Presets reuse the profile store's catalog */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: spacing.sm, paddingBottom: spacing.xs }}
        >
          {AVATAR_PRESETS.map((preset) => {
            const selected = !trimmedCustomUri && preset.id === avatarId;
            return (
              <Pressable
                key={preset.id}
                onPress={() => selectPreset(preset.id)}
                accessibilityRole="button"
                accessibilityLabel={`Avatar ${preset.name}`}
                accessibilityState={{ selected }}
                style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
              >
                <Image
                  source={{ uri: preset.url }}
                  style={{
                    width: 54,
                    height: 54,
                    borderRadius: 27,
                    backgroundColor: preset.backgroundColor,
                    borderWidth: selected ? 2 : 1,
                    borderColor: selected ? colors.accent : colors.borderSoft,
                  }}
                />
              </Pressable>
            );
          })}
          <Pressable
            onPress={() => setShowUrlInput((previous) => !previous)}
            accessibilityRole="button"
            accessibilityLabel="Use an image link"
            style={({ pressed }) => ({
              width: 54,
              height: 54,
              borderRadius: 27,
              backgroundColor: colors.card,
              borderWidth: showUrlInput ? 2 : 1,
              borderColor: showUrlInput ? colors.accent : colors.borderSoft,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <Ionicons name="link-outline" size={20} color={colors.textMuted} />
          </Pressable>
        </ScrollView>

        {showUrlInput ? (
          <View style={{ marginTop: spacing.sm }}>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.xs,
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: customUriInvalid ? colors.error : colors.borderSoft,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
              }}
            >
              <TextInput
                value={customAvatarUri}
                onChangeText={(value) => {
                  setCustomAvatarUri(value);
                  commit({ customAvatarUri: value.trim() || undefined });
                }}
                placeholder="https://example.com/avatar.jpg"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="Profile image link"
                style={{ flex: 1, color: colors.text, fontSize: 14, padding: 0 }}
              />
              {customAvatarUri ? (
                <Pressable
                  onPress={() => {
                    setCustomAvatarUri('');
                    commit({ customAvatarUri: undefined });
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel="Clear image link"
                >
                  <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
            {customUriInvalid ? (
              <Text variant="caption" style={{ color: colors.error, marginTop: 4 }}>
                Must start with http://, https://, or file://
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={{ height: spacing.lg }} />

        <IdentityField
          label="Username"
          value={username}
          onChangeText={(value) => {
            setUsername(value.slice(0, MAX_USERNAME_LENGTH));
            if (errors.username) setErrors((previous) => ({ ...previous, username: undefined }));
            commit({ username: value.slice(0, MAX_USERNAME_LENGTH) });
          }}
          placeholder="your_handle"
          maxLength={MAX_USERNAME_LENGTH}
          error={errors.username}
          helper="Letters, numbers and underscores. Shown as @username."
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="next"
          onSubmitEditing={() => displayNameRef.current?.focus()}
        />

        <IdentityField
          label="Display name"
          value={displayName}
          onChangeText={(value) => {
            setDisplayName(value.slice(0, MAX_DISPLAY_NAME_LENGTH));
            if (errors.displayName)
              setErrors((previous) => ({ ...previous, displayName: undefined }));
            commit({ displayName: value.slice(0, MAX_DISPLAY_NAME_LENGTH) });
          }}
          placeholder="Your name"
          maxLength={MAX_DISPLAY_NAME_LENGTH}
          error={errors.displayName}
          helper="Optional. Shown above your username."
          inputRef={displayNameRef}
          returnKeyType="done"
          onSubmitEditing={handleNext}
        />
      </ScrollView>

      <View
        style={{
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          gap: spacing.xs,
        }}
      >
        <PrimaryButton label="Continue" icon="arrow-forward" onPress={handleNext} />
        <Text variant="caption" align="center">
          You can change this later in your profile.
        </Text>
      </View>
    </View>
  );
}

function IdentityField({
  label,
  value,
  onChangeText,
  placeholder,
  maxLength,
  error,
  helper,
  inputRef,
  ...rest
}: TextInputProps & {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  maxLength: number;
  error?: string;
  helper?: string;
  inputRef?: RefObject<TextInput>;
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
          ref={inputRef}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          maxLength={maxLength}
          accessibilityLabel={label}
          selectionColor={colors.accent}
          style={{ color: colors.text, fontSize: 15, fontWeight: '600', padding: 0 }}
          {...rest}
        />
      </View>
      {error ? (
        <Text variant="caption" style={{ color: colors.error, marginTop: 4 }}>
          {error}
        </Text>
      ) : helper ? (
        <Text variant="caption" style={{ marginTop: 4 }}>
          {helper}
        </Text>
      ) : null}
    </View>
  );
}
