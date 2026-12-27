import { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, View } from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Text } from '../components/Text';
import { PrimaryButton } from '../components/Buttons';
import { Field } from '../components/Fields';
import { ConfirmDialog, toast } from '../components/Overlays';
import { SettingsGroup, SettingsPage, SettingsRow, Toggle } from '../components/Settings';
import { colors, spacing } from '../theme';
import { useLockStore } from '../../features/lock/lockStore';
import {
  biometricSupported,
  biometricSecretExists,
  saveBiometricSecret,
  clearBiometricSecret,
} from '../../services/security/biometric';
import {
  loadAnalyticsPreference,
  setAnalyticsPreference,
} from '../../services/analytics/analytics';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import { useLibraryStore } from '../../services/library/libraryStore';
import type { RootStackParamList } from '../../app/navigation/types';

const DISCOVERY_MODES = [
  {
    mode: 'familiar',
    label: 'Familiar',
    detail: 'Mostly songs and artists you know',
    icon: 'heart-outline',
  },
  {
    mode: 'balanced',
    label: 'Balanced',
    detail: 'Favorites with some new ones',
    icon: 'options-outline',
  },
  {
    mode: 'exploration',
    label: 'Exploration',
    detail: 'New genres and bolder picks',
    icon: 'compass-outline',
  },
] as const;

export function SecurityScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const enabled = useLockStore((state) => state.enabled);
  const setPin = useLockStore((state) => state.setPin);
  const disable = useLockStore((state) => state.disable);

  const [pin, setPinValue] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [changingPin, setChangingPin] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioEnabled, setBioEnabled] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [analyticsOn, setAnalyticsOn] = useState(false);

  // Personalization settings
  const personalizationEnabled = usePersonalizationStore((state) => state.enabled);
  const setPersonalizationEnabled = usePersonalizationStore((state) => state.setEnabled);
  const discoveryMode = usePersonalizationStore((state) => state.discoveryMode);
  const setDiscoveryMode = usePersonalizationStore((state) => state.setDiscoveryMode);
  const resetTasteProfile = usePersonalizationStore((state) => state.resetTasteProfile);
  const clearRecommendationFeedback = useLibraryStore((state) => state.clearRecommendationFeedback);

  const [resetTasteOpen, setResetTasteOpen] = useState(false);
  const [clearFeedbackOpen, setClearFeedbackOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([biometricSupported(), biometricSecretExists()]).then(
      ([supported, secretExists]) => {
        if (cancelled) return;
        setBioAvailable(supported);
        setBioEnabled(supported && secretExists);
      }
    );
    void loadAnalyticsPreference().then((value) => {
      if (!cancelled) setAnalyticsOn(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const resetFields = useCallback(() => {
    setPinValue('');
    setConfirm('');
    setError(null);
  }, []);

  const savePin = async () => {
    setError(null);
    if (pin.length < 4 || pin.length > 6) {
      setError('Use a 4–6 digit PIN.');
      return;
    }
    if (pin !== confirm) {
      setError('The PINs do not match.');
      return;
    }
    const ok = await setPin(pin);
    if (ok) {
      resetFields();
      setChangingPin(false);
      toast(enabled ? 'PIN updated' : 'App lock enabled', 'success');
    } else {
      setError('The PIN could not be saved.');
    }
  };

  const toggleBiometric = async (next: boolean) => {
    if (bioBusy) return;
    setBioBusy(true);
    try {
      if (next) {
        const saved = await saveBiometricSecret();
        setBioEnabled(saved);
        if (!saved) toast('Biometric unlock could not be enabled on this device', 'error');
      } else {
        await clearBiometricSecret();
        setBioEnabled(false);
      }
    } finally {
      setBioBusy(false);
    }
  };

  const showPinFields = changingPin;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <SettingsPage
        title="Privacy and security"
        subtitle="Your library stays on this device"
        onBack={() => navigation.goBack()}
      >
        <SettingsGroup
          title="App lock"
          note="Sinc locks whenever you leave it. The PIN is kept as a salted hash on this device, never in plain text."
        >
          <SettingsRow
            icon={enabled ? 'lock-closed' : 'lock-open-outline'}
            title="Lock with a PIN"
            detail={enabled ? 'Asked for when Sinc opens' : 'No PIN is set'}
            right={
              <Toggle
                value={enabled || changingPin}
                label="Toggle app lock"
                onChange={(value) => {
                  if (!value && !enabled) {
                    // Nothing was locked yet: put the PIN fields away again.
                    resetFields();
                    setChangingPin(false);
                  } else if (!value) {
                    setDisableOpen(true);
                  } else {
                    setChangingPin(true);
                    setError(null);
                  }
                }}
              />
            }
          />
          {bioAvailable && enabled ? (
            <SettingsRow
              icon="finger-print-outline"
              title="Fingerprint or face"
              detail="Instead of typing your PIN"
              right={
                <Toggle
                  value={bioEnabled}
                  disabled={bioBusy}
                  label="Toggle biometric unlock"
                  onChange={(value) => void toggleBiometric(value)}
                />
              }
            />
          ) : null}
          {enabled || changingPin ? (
            <View style={{ paddingHorizontal: 14, paddingTop: 6, paddingBottom: 10 }}>
              {enabled && !changingPin ? (
                <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                  <PrimaryButton
                    label="Change PIN"
                    variant="secondary"
                    compact
                    style={{ flex: 1 }}
                    onPress={() => {
                      resetFields();
                      setChangingPin(true);
                    }}
                  />
                  <PrimaryButton
                    label="Disable lock"
                    variant="danger"
                    compact
                    style={{ flex: 1 }}
                    onPress={() => setDisableOpen(true)}
                  />
                </View>
              ) : null}

              {showPinFields ? (
                <View style={{ gap: spacing.sm }}>
                  <Field
                    label={enabled ? 'New PIN' : 'Create PIN'}
                    value={pin}
                    onChangeText={(value) => setPinValue(value.replace(/\D/g, ''))}
                    placeholder="4–6 digits"
                    keyboardType="number-pad"
                    secureTextEntry
                    maxLength={6}
                    accessibilityLabel="New PIN"
                  />
                  <Field
                    label="Confirm PIN"
                    value={confirm}
                    onChangeText={(value) => setConfirm(value.replace(/\D/g, ''))}
                    placeholder="Enter it again"
                    keyboardType="number-pad"
                    secureTextEntry
                    maxLength={6}
                    accessibilityLabel="Confirm PIN"
                    onSubmitEditing={() => void savePin()}
                  />
                  {error ? (
                    <Text variant="small" style={{ color: colors.error }}>
                      {error}
                    </Text>
                  ) : null}
                  <PrimaryButton
                    label={enabled ? 'Save new PIN' : 'Enable app lock'}
                    onPress={() => void savePin()}
                    disabled={pin.length < 4 || confirm.length < 4}
                  />
                  {changingPin ? (
                    <PrimaryButton
                      label="Cancel"
                      variant="ghost"
                      compact
                      onPress={() => {
                        resetFields();
                        setChangingPin(false);
                      }}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}
        </SettingsGroup>

        <SettingsGroup title="Recommendations" order={1}>
          <SettingsRow
            icon="sparkles-outline"
            title="Learn my taste"
            detail="Builds mixes from what you play, on this device only"
            right={
              <Toggle
                value={personalizationEnabled}
                label="Toggle music personalization"
                onChange={(value) => {
                  setPersonalizationEnabled(value);
                  toast(value ? 'Personalization enabled' : 'Personalization disabled', 'default');
                }}
              />
            }
          />
          {personalizationEnabled ? (
            <>
              {DISCOVERY_MODES.map(({ mode, label, detail, icon }) => (
                <SettingsRow
                  key={mode}
                  icon={icon}
                  title={label}
                  detail={detail}
                  role="radio"
                  selected={discoveryMode === mode}
                  onPress={() => {
                    setDiscoveryMode(mode);
                    toast(`Discovery mode set to ${label}`, 'default');
                  }}
                />
              ))}
              <SettingsRow
                icon="thumbs-down-outline"
                title="Clear feedback"
                detail="Thumbs, and the artists and songs you hid"
                onPress={() => setClearFeedbackOpen(true)}
              />
              <SettingsRow
                icon="refresh-outline"
                title="Start my taste over"
                tone="danger"
                onPress={() => setResetTasteOpen(true)}
              />
            </>
          ) : null}
        </SettingsGroup>

        <SettingsGroup
          title="What Sinc shares"
          order={2}
          note="An account is optional. With one, your playlists, likes, follows, profile and settings are also saved online. Playlists you share can be seen by anyone with the link. Downloads and listening history stay on this phone."
        >
          <SettingsRow
            icon="bar-chart-outline"
            title="Anonymous usage stats"
            detail="Optional. Never what you search for or anything personal."
            right={
              <Toggle
                value={analyticsOn}
                label="Toggle anonymous usage stats"
                onChange={(value) => {
                  setAnalyticsOn(value);
                  void setAnalyticsPreference(value);
                }}
              />
            }
          />
          <SettingsRow
            icon="shield-half-outline"
            title="Install information"
            detail="Always on. The developer gets a random install id, your app version, phone model and Android version, when you open Sinc and your profile username, and can block an install that is misused. Never your listening, searches or files."
          />
        </SettingsGroup>
      </SettingsPage>

      <ConfirmDialog
        visible={resetTasteOpen}
        title="Reset Music Taste Profile?"
        message="This clears your learned music preferences and listening event records. Your liked songs, playlists, and downloads will remain untouched."
        confirmLabel="Reset Profile"
        destructive
        onCancel={() => setResetTasteOpen(false)}
        onConfirm={() => {
          resetTasteProfile();
          setResetTasteOpen(false);
          toast('Music taste profile reset', 'success');
        }}
      />

      <ConfirmDialog
        visible={clearFeedbackOpen}
        title="Clear Recommendation Feedback?"
        message="This clears your thumbs-up, thumbs-down, and hidden artist/song filters."
        confirmLabel="Clear Feedback"
        destructive
        onCancel={() => setClearFeedbackOpen(false)}
        onConfirm={() => {
          clearRecommendationFeedback();
          setClearFeedbackOpen(false);
          toast('Recommendation feedback cleared', 'success');
        }}
      />

      <ConfirmDialog
        visible={disableOpen}
        title="Disable app lock?"
        message="Anyone with this phone will be able to open Sinc and see your library and downloads."
        confirmLabel="Disable"
        destructive
        onCancel={() => setDisableOpen(false)}
        onConfirm={() => {
          disable();
          setBioEnabled(false);
          setChangingPin(false);
          resetFields();
          setDisableOpen(false);
          toast('App lock disabled', 'success');
        }}
      />
    </KeyboardAvoidingView>
  );
}
