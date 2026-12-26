import type { ComponentProps } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useNavigation } from '@react-navigation/native';
import { Text } from '../components/Text';
import { FilterChip } from '../components/Fields';
import { Springy } from '../components/Motion';
import { SettingsGroup, SettingsPage, SettingsRow, ToggleRow } from '../components/Settings';
import { colors, spacing } from '../theme';
import {
  ACCENT_COLORS,
  useProfileStore,
  type ThemeMode,
} from '../../features/profile/profileStore';
import { useDevicePerformance } from '../../services/display/devicePerformance';
import { availableRefreshRates, type EffectsPreference } from '../../services/display/displayModes';
import { useDisplayPreferences } from '../../features/display/displayPreferences';

const EFFECTS: Array<{ value: EffectsPreference; label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 'light', label: 'Light' },
  { value: 'full', label: 'Full' },
];

export function AppearanceScreen() {
  const navigation = useNavigation();
  const profile = useProfileStore();
  const display = useDevicePerformance();
  const refreshRate = useDisplayPreferences((state) => state.refreshRate);
  const setRefreshRate = useDisplayPreferences((state) => state.setRefreshRate);
  const effects = useDisplayPreferences((state) => state.effects);
  const setEffects = useDisplayPreferences((state) => state.setEffects);
  const currentMode = display.modes.find((mode) => mode.id === display.currentModeId) ?? null;
  // Only rates the panel reports at the current resolution can be requested;
  // a single-rate display has nothing to choose.
  const refreshRates = currentMode
    ? availableRefreshRates(display.modes, currentMode.width, currentMode.height)
    : [];
  const showDisplaySection = display.available && refreshRates.length > 1;

  const THEMES: Array<{
    mode: ThemeMode;
    label: string;
    icon: ComponentProps<typeof Ionicons>['name'];
  }> = [
    { mode: 'dark', label: 'Dark', icon: 'moon-outline' },
    { mode: 'light', label: 'Light', icon: 'sunny-outline' },
    { mode: 'system', label: 'System', icon: 'contrast-outline' },
  ];

  return (
    <SettingsPage title="Appearance" onBack={() => navigation.goBack()}>
      <SettingsGroup title="Theme" plain>
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {THEMES.map((theme) => {
            const selected = profile.theme === theme.mode;
            return (
              <Springy
                key={theme.mode}
                onPress={() => profile.setTheme(theme.mode)}
                label={`${theme.label} theme`}
                state={{ selected }}
                outerStyle={{ flex: 1 }}
                style={{
                  height: 104,
                  borderRadius: 24,
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: spacing.xs,
                  backgroundColor: selected ? colors.accent : colors.glass,
                }}
              >
                <Ionicons
                  name={theme.icon}
                  size={28}
                  color={selected ? colors.onAccent : colors.text}
                />
                <Text
                  variant="bodyLarge"
                  style={{ fontWeight: '800', color: selected ? colors.onAccent : colors.text }}
                >
                  {theme.label}
                </Text>
              </Springy>
            );
          })}
        </View>
      </SettingsGroup>

      <SettingsGroup title="Accent color" order={1} plain>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            padding: spacing.md,
            borderRadius: 24,
            backgroundColor: colors.glass,
          }}
        >
          {ACCENT_COLORS.map((item) => {
            const selected = profile.accentColor === item.color;
            return (
              <Springy
                key={item.id}
                onPress={() => profile.setAccentColor(item.color)}
                label={`Accent ${item.id}`}
                state={{ selected }}
                give={0.84}
                style={{
                  width: 46,
                  height: 46,
                  borderRadius: 23,
                  backgroundColor: item.color,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: selected ? 3 : 0,
                  borderColor: colors.text,
                }}
              >
                {selected ? <Ionicons name="checkmark" size={22} color={colors.black} /> : null}
              </Springy>
            );
          })}
        </View>
      </SettingsGroup>

      {showDisplaySection ? (
        <SettingsGroup
          title="Refresh rate"
          order={2}
          plain
          note="Sinc only asks for rates this display offers. Higher rates use more battery, and battery saver always wins."
        >
          <View
            accessibilityRole="radiogroup"
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}
          >
            {(['system', ...refreshRates] as const).map((option) => (
              <FilterChip
                key={String(option)}
                label={option === 'system' ? 'System default' : `${option} Hz`}
                active={refreshRate === option}
                onPress={() => setRefreshRate(option)}
              />
            ))}
          </View>
        </SettingsGroup>
      ) : null}

      <SettingsGroup
        title="Effects"
        order={3}
        plain
        note="Light keeps records still and leaves out glow, so scrolling stays smooth. Automatic picks it on entry-level phones and in battery saver."
      >
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: spacing.xs }}>
          {EFFECTS.map((option) => (
            <FilterChip
              key={option.value}
              label={option.label}
              active={effects === option.value}
              onPress={() => setEffects(option.value)}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup title="Feel" order={4}>
        <ToggleRow
          icon="color-wand-outline"
          title="Dynamic color"
          detail="Pages take their light from the cover that is on"
          value={profile.dynamicColor}
          onChange={profile.setDynamicColor}
        />
        <ToggleRow
          icon="leaf-outline"
          title="Reduce motion"
          detail="Calmer screens, without the bounce"
          value={profile.reduceMotion}
          onChange={profile.setReduceMotion}
        />
        <SettingsRow icon="text-outline" title="Text size" value="Normal" />
      </SettingsGroup>
    </SettingsPage>
  );
}
