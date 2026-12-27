import { useRef, useState, type ReactNode } from 'react';
import { Image, Pressable, ScrollView, TextInput, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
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
import { useAccountStore } from '../../../services/online/accountStore';
import { nativeBridge } from '../../../services/native';
import { BigButton, Footer, Rise, Springy, StepTitle } from '../parts';
import { RecordTouchArea, useRecordStage } from '../RecordContext';
import { StageField } from '../StageField';
import { StepScroll } from '../StepScroll';

const AVATAR_SIZE = 56;

/**
 * The local identity; the chosen face becomes the record's label. Reuses the profile store's avatar presets,
 * validation rules and the native photo picker - no second profile model and
 * no server call (there is nothing to check availability against).
 */
export function IdentityStep({ onNext }: { onNext: () => void }) {
  const { stage } = useRecordStage();
  const place = stage.places.identity;
  const account = useAccountStore((state) => state.username);
  const initialDraft = useOnboardingStore.getState().record?.draft ?? emptyOnboardingDraft();
  const [username, setUsername] = useState(account ?? initialDraft.username);
  const [displayName, setDisplayName] = useState(initialDraft.displayName);
  const [avatarId, setAvatarId] = useState(initialDraft.avatarId);
  const [customAvatarUri, setCustomAvatarUri] = useState(initialDraft.customAvatarUri ?? '');
  const [showUrlInput, setShowUrlInput] = useState(Boolean(initialDraft.customAvatarUri));
  const [errors, setErrors] = useState<IdentityDraftErrors>({});

  const displayNameRef = useRef<TextInput>(null);

  const trimmedCustomUri = customAvatarUri.trim();
  const customUriInvalid = trimmedCustomUri.length > 0 && !isValidAvatarUrl(trimmedCustomUri);

  const commit = (patch: Partial<OnboardingDraft>) => {
    useOnboardingStore.getState().updateDraft(patch);
  };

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
      <StepScroll>
        <RecordTouchArea centre={place} style={{ height: place.diameter + spacing.lg }} />
        <Rise style={{ paddingHorizontal: spacing.lg }}>
          <StepTitle
            title="Make it yours"
            body="Pick a face for the label and a name to go with it."
          />
        </Rise>

        <Rise delay={90}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{
              gap: spacing.sm,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            }}
          >
            <Springy onPress={() => void handlePickPhoto()} label="Choose your own photo">
              <Disc selected={Boolean(trimmedCustomUri)}>
                <Ionicons name="camera" size={22} color={colors.text} />
              </Disc>
            </Springy>
            {AVATAR_PRESETS.map((preset) => {
              const selected = !trimmedCustomUri && preset.id === avatarId;
              return (
                <Springy
                  key={preset.id}
                  onPress={() => selectPreset(preset.id)}
                  label={`Picture ${preset.name}`}
                  state={{ selected }}
                >
                  <Disc selected={selected}>
                    <Image
                      source={{ uri: preset.url }}
                      style={{
                        width: AVATAR_SIZE - 8,
                        height: AVATAR_SIZE - 8,
                        borderRadius: AVATAR_SIZE / 2,
                        backgroundColor: preset.backgroundColor,
                      }}
                    />
                  </Disc>
                </Springy>
              );
            })}
            <Springy
              onPress={() => setShowUrlInput((previous) => !previous)}
              label="Use an image link"
              state={{ expanded: showUrlInput }}
            >
              <Disc selected={false}>
                <Ionicons name="link-outline" size={22} color={colors.text} />
              </Disc>
            </Springy>
          </ScrollView>
        </Rise>

        <Rise delay={170} style={{ paddingHorizontal: spacing.lg }}>
          {showUrlInput ? (
            <View style={{ marginBottom: spacing.md }}>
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

          {/* The name of an account is decided already. */}
          {account ? null : (
            <StageField
              label="Username"
              value={username}
              onChangeText={(value) => {
                setUsername(value.slice(0, MAX_USERNAME_LENGTH));
                if (errors.username)
                  setErrors((previous) => ({ ...previous, username: undefined }));
                commit({ username: value.slice(0, MAX_USERNAME_LENGTH) });
              }}
              placeholder="your_handle"
              prefix="@"
              maxLength={MAX_USERNAME_LENGTH}
              error={errors.username}
              helper="Letters, numbers and underscores."
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
              onSubmitEditing={() => displayNameRef.current?.focus()}
            />
          )}

          <StageField
            label="Name (optional)"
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
            inputRef={displayNameRef}
            returnKeyType="done"
            onSubmitEditing={handleNext}
          />
        </Rise>
      </StepScroll>

      <Footer>
        <BigButton label="Continue" onPress={handleNext} />
      </Footer>
    </View>
  );
}

function Disc({ selected, children }: { selected: boolean; children: ReactNode }) {
  return (
    <View
      style={{
        width: AVATAR_SIZE,
        height: AVATAR_SIZE,
        borderRadius: AVATAR_SIZE / 2,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 3,
        borderColor: selected ? colors.accent : 'transparent',
        backgroundColor: 'rgba(255,255,255,0.08)',
      }}
    >
      {children}
    </View>
  );
}
