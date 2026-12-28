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
import {
  canvasLines,
  useDisplayPreferences,
  type CanvasFrame,
  type CanvasLength,
  type CanvasQuality,
} from '../../features/display/displayPreferences';
import type { ArtworkQuality } from '../../api/artwork';
import { renewClips } from '../../services/canvas/musicVideoCanvas';

const EFFECTS: Array<{ value: EffectsPreference; label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 'light', label: 'Light' },
  { value: 'full', label: 'Full' },
];

const ARTWORK_QUALITIES: Array<{ value: ArtworkQuality; label: string }> = [
  { value: 'saver', label: 'Data saver' },
  { value: 'standard', label: 'Standard' },
  { value: 'best', label: 'Best' },
];

const CANVAS_QUALITIES: Array<{ value: CanvasQuality; label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 480, label: '480p' },
  { value: 720, label: '720p' },
  { value: 1080, label: '1080p' },
];

const CANVAS_LENGTHS: CanvasLength[] = [12, 20, 30];

const CANVAS_FRAMES: Array<{ value: CanvasFrame; label: string }> = [
  { value: 'wide', label: 'Wide picture' },
  { value: 'full', label: 'Full screen' },
];

const CANVAS_FIRST = [
  { value: 'video', label: 'Music video' },
  { value: 'cover', label: 'Moving cover' },
] as const;

export function AppearanceScreen() {
  const navigation = useNavigation();
  const profile = useProfileStore();
  const display = useDevicePerformance();
  const refreshRate = useDisplayPreferences((state) => state.refreshRate);
  const setRefreshRate = useDisplayPreferences((state) => state.setRefreshRate);
  const effects = useDisplayPreferences((state) => state.effects);
  const setEffects = useDisplayPreferences((state) => state.setEffects);
  const artworkQuality = useDisplayPreferences((state) => state.artworkQuality);
  const setArtworkQuality = useDisplayPreferences((state) => state.setArtworkQuality);
  const canvasQuality = useDisplayPreferences((state) => state.canvasQuality);
  const canvasFrame = useDisplayPreferences((state) => state.canvasFrame);
  const setCanvasFrame = useDisplayPreferences((state) => state.setCanvasFrame);
  const canvasLength = useDisplayPreferences((state) => state.canvasLength);
  const canvasFirst = useDisplayPreferences((state) => state.canvasFirst);
  const setCanvasFirst = useDisplayPreferences((state) => state.setCanvasFirst);
  const setCanvasLength = useDisplayPreferences((state) => state.setCanvasLength);
  const chooseCanvasQuality = (value: CanvasQuality) => {
    if (value === canvasQuality) return;
    const before = canvasLines(canvasQuality, display);
    useDisplayPreferences.getState().setCanvasQuality(value);
    if (canvasLines(value, display) !== before) void renewClips();
  };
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

      <SettingsGroup
        title="Artwork quality"
        order={4}
        plain
        note="Best loads large covers with hardly any compression, up to about 0.5 MB each. Data saver keeps them small."
      >
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: spacing.xs }}>
          {ARTWORK_QUALITIES.map((option) => (
            <FilterChip
              key={option.value}
              label={option.label}
              active={artworkQuality === option.value}
              onPress={() => setArtworkQuality(option.value)}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup
        title="Canvas quality"
        order={4}
        plain
        note={`Automatic uses ${canvasLines('auto', display)}p on this phone. 1080p is the sharpest and uses about three times the data of 720p. Not every video has it. Downloaded songs keep the Canvas they were saved with.`}
      >
        <View
          accessibilityRole="radiogroup"
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}
        >
          {CANVAS_QUALITIES.map((option) => (
            <FilterChip
              key={option.value}
              label={option.label}
              active={canvasQuality === option.value}
              onPress={() => chooseCanvasQuality(option.value)}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup
        title="Canvas shows first"
        order={5}
        plain
        note="Some albums have a moving cover, made by the artist to repeat without a cut. Whatever a song does not have is replaced by the other one. Downloaded songs keep the Canvas they were saved with."
      >
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: spacing.xs }}>
          {CANVAS_FIRST.map((option) => (
            <FilterChip
              key={option.value}
              label={option.label}
              active={canvasFirst === option.value}
              onPress={() => {
                if (option.value === canvasFirst) return;
                setCanvasFirst(option.value);
                void renewClips();
              }}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup
        title="Canvas length"
        order={5}
        plain
        note="How long the clip plays before it starts over. A longer one uses more data and storage. Downloaded songs keep the Canvas they were saved with."
      >
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: spacing.xs }}>
          {CANVAS_LENGTHS.map((seconds) => (
            <FilterChip
              key={seconds}
              label={`${seconds} seconds`}
              active={canvasLength === seconds}
              onPress={() => {
                if (seconds === canvasLength) return;
                setCanvasLength(seconds);
                void renewClips();
              }}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup
        title="Upright Canvas"
        order={5}
        plain
        note="Wide picture shows more of the video, and sharper. Full screen fills the page but cuts off the sides. Turned sideways, the Canvas always fills the screen."
      >
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: spacing.xs }}>
          {CANVAS_FRAMES.map((option) => (
            <FilterChip
              key={option.value}
              label={option.label}
              active={canvasFrame === option.value}
              onPress={() => setCanvasFrame(option.value)}
            />
          ))}
        </View>
      </SettingsGroup>

      <SettingsGroup title="Feel" order={5}>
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
