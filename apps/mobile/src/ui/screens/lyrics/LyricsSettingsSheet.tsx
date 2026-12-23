/**
 * Lyrics appearance and source settings. Extends the existing preferences
 * store rather than creating a second settings system; everything applies live.
 */
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../../components/Text';
import { colors, spacing } from '../../theme';
import {
  type LyricsBackgroundMode,
  useLyricsPreferences,
} from '../../../services/lyrics/lyricsPreferences';
import { useLyricsSources } from '../../../services/lyrics/lyricsSources';

function OptionChips({
  label,
  options,
}: {
  label: string;
  options: Array<{ label: string; active: boolean; onPress: () => void }>;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text variant="caption" style={{ color: 'rgba(255,255,255,0.55)' }}>
        {label}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {options.map((option) => (
          <Pressable
            key={option.label}
            onPress={option.onPress}
            accessibilityRole="button"
            accessibilityState={{ selected: option.active }}
            style={({ pressed }) => ({
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: option.active ? colors.accent : 'rgba(255,255,255,0.14)',
              backgroundColor: option.active ? colors.accentSoft : 'rgba(255,255,255,0.04)',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Text
              variant="small"
              style={{
                fontWeight: '700',
                color: option.active ? colors.accent : 'rgba(255,255,255,0.7)',
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <Text variant="micro" style={{ color: 'rgba(255,255,255,0.4)', marginTop: spacing.sm }}>
      {children}
    </Text>
  );
}

const onOff = (
  value: boolean,
  set: (next: boolean) => void
): Array<{ label: string; active: boolean; onPress: () => void }> => [
  { label: 'On', active: value, onPress: () => set(true) },
  { label: 'Off', active: !value, onPress: () => set(false) },
];

export function LyricsSettingsSheet({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const prefs = useLyricsPreferences();
  const sources = useLyricsSources();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close settings" />
        <View
          style={{
            maxHeight: '86%',
            backgroundColor: colors.background,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            paddingTop: spacing.lg,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingHorizontal: spacing.lg,
              marginBottom: spacing.sm,
            }}
          >
            <Text variant="headline">Lyrics appearance</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Done">
              <Text variant="small" style={{ color: colors.accent, fontWeight: '700' }}>
                Done
              </Text>
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={{
              paddingHorizontal: spacing.lg,
              paddingBottom: insets.bottom + spacing.xl,
              gap: spacing.md,
            }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <Text variant="caption" style={{ color: colors.textSecondary }}>
              Applies to every song. Long-press a line to share it.
            </Text>

            <OptionChips
              label="Text size"
              options={[
                {
                  label: 'Small',
                  active: prefs.fontSize === 'small',
                  onPress: () => prefs.setFontSize('small'),
                },
                {
                  label: 'Normal',
                  active: prefs.fontSize === 'normal',
                  onPress: () => prefs.setFontSize('normal'),
                },
                {
                  label: 'Large',
                  active: prefs.fontSize === 'large',
                  onPress: () => prefs.setFontSize('large'),
                },
              ]}
            />
            <OptionChips
              label="Line spacing"
              options={[
                {
                  label: 'Compact',
                  active: prefs.lineSpacing === 'compact',
                  onPress: () => prefs.setLineSpacing('compact'),
                },
                {
                  label: 'Normal',
                  active: prefs.lineSpacing === 'normal',
                  onPress: () => prefs.setLineSpacing('normal'),
                },
                {
                  label: 'Relaxed',
                  active: prefs.lineSpacing === 'relaxed',
                  onPress: () => prefs.setLineSpacing('relaxed'),
                },
              ]}
            />
            <OptionChips
              label="Alignment"
              options={[
                {
                  label: 'Auto',
                  active: prefs.alignment === 'auto',
                  onPress: () => prefs.setAlignment('auto'),
                },
                {
                  label: 'Left',
                  active: prefs.alignment === 'left',
                  onPress: () => prefs.setAlignment('left'),
                },
                {
                  label: 'Center',
                  active: prefs.alignment === 'center',
                  onPress: () => prefs.setAlignment('center'),
                },
              ]}
            />
            <OptionChips
              label="Font"
              options={[
                {
                  label: 'System',
                  active: prefs.fontFamily === 'system',
                  onPress: () => prefs.setFontFamily('system'),
                },
                {
                  label: 'Serif',
                  active: prefs.fontFamily === 'serif',
                  onPress: () => prefs.setFontFamily('serif'),
                },
                {
                  label: 'Mono',
                  active: prefs.fontFamily === 'mono',
                  onPress: () => prefs.setFontFamily('mono'),
                },
              ]}
            />

            <SectionLabel>Experimental</SectionLabel>
            <OptionChips
              label="Lyrics style"
              options={[
                {
                  label: 'Classic',
                  active: prefs.lyricsStyle === 'classic',
                  onPress: () => prefs.setLyricsStyle('classic'),
                },
                {
                  label: 'Experimental',
                  active: prefs.lyricsStyle === 'experimental',
                  onPress: () => prefs.setLyricsStyle('experimental'),
                },
              ]}
            />
            <Text variant="caption" style={{ color: 'rgba(255,255,255,0.45)' }}>
              Experimental is the Spicy-inspired layout: a larger active line, stronger spotlight,
              smoother word fill and styled backing vocals. The appearance options below still
              apply.
            </Text>

            <SectionLabel>Highlight</SectionLabel>
            <OptionChips
              label="Word animation"
              options={onOff(prefs.wordAnimation, prefs.setWordAnimation)}
            />
            <OptionChips
              label="Highlight style"
              options={[
                {
                  label: 'Fill',
                  active: prefs.highlightStyle === 'fill',
                  onPress: () => prefs.setHighlightStyle('fill'),
                },
                {
                  label: 'Glow',
                  active: prefs.highlightStyle === 'glow',
                  onPress: () => prefs.setHighlightStyle('glow'),
                },
              ]}
            />
            <OptionChips
              label="Active word intensity"
              options={[
                {
                  label: 'Soft',
                  active: prefs.activeWordIntensity === 'soft',
                  onPress: () => prefs.setActiveWordIntensity('soft'),
                },
                {
                  label: 'Medium',
                  active: prefs.activeWordIntensity === 'medium',
                  onPress: () => prefs.setActiveWordIntensity('medium'),
                },
                {
                  label: 'Strong',
                  active: prefs.activeWordIntensity === 'strong',
                  onPress: () => prefs.setActiveWordIntensity('strong'),
                },
              ]}
            />

            <SectionLabel>Background</SectionLabel>
            <OptionChips
              label="Source"
              options={(
                [
                  ['Automatic', 'auto'],
                  ['Canvas first', 'canvas'],
                  ['Artwork', 'artwork'],
                  ['Gradient', 'gradient'],
                  ['Solid', 'solid'],
                  ['Animated', 'animated'],
                ] as Array<[string, LyricsBackgroundMode]>
              ).map(([label, value]) => ({
                label,
                active: prefs.backgroundMode === value,
                onPress: () => prefs.setBackgroundMode(value),
              }))}
            />
            <Text variant="caption" style={{ color: 'rgba(255,255,255,0.45)' }}>
              Canvas appears only when an authorized visual exists for this exact recording; it
              falls back to artwork. Automatic and Canvas-first modes need a Canvas-capable build.
            </Text>
            <OptionChips
              label="Online Canvas"
              options={onOff(prefs.onlineCanvas, prefs.setOnlineCanvas)}
            />
            <Text variant="caption" style={{ color: 'rgba(255,255,255,0.45)' }}>
              Offline playback always uses a downloaded Canvas or the artwork. Downloading Canvas is
              controlled in Settings → Downloads.
            </Text>
            <OptionChips
              label="Artwork blur"
              options={[
                {
                  label: 'Soft',
                  active: prefs.backgroundBlur === 'soft',
                  onPress: () => prefs.setBackgroundBlur('soft'),
                },
                {
                  label: 'Medium',
                  active: prefs.backgroundBlur === 'medium',
                  onPress: () => prefs.setBackgroundBlur('medium'),
                },
                {
                  label: 'Strong',
                  active: prefs.backgroundBlur === 'strong',
                  onPress: () => prefs.setBackgroundBlur('strong'),
                },
              ]}
            />

            <SectionLabel>Text</SectionLabel>
            <OptionChips
              label="Translation"
              options={onOff(prefs.showTranslation, prefs.setShowTranslation)}
            />
            <OptionChips
              label="Romanization"
              options={onOff(prefs.showRomanization, prefs.setShowRomanization)}
            />
            <OptionChips
              label="Auto-scroll"
              options={onOff(prefs.autoScroll, prefs.setAutoScroll)}
            />
            <OptionChips
              label="Chrome"
              options={[
                {
                  label: 'Full',
                  active: !prefs.focusMode,
                  onPress: () => prefs.setFocusMode(false),
                },
                {
                  label: 'Focus',
                  active: prefs.focusMode,
                  onPress: () => prefs.setFocusMode(true),
                },
              ]}
            />

            <SectionLabel>Sources</SectionLabel>
            <OptionChips
              label="AMLL TTML DB"
              options={onOff(sources.amllEnabled, sources.setAmllEnabled)}
            />
            <View
              style={{
                borderWidth: 1,
                borderColor: 'rgba(255,255,255,0.10)',
                borderRadius: 12,
                padding: 12,
                gap: 4,
              }}
            >
              <Text variant="small" style={{ color: 'rgba(255,255,255,0.72)', fontWeight: '700' }}>
                Spicy Lyrics is not available on mobile
              </Text>
              <Text variant="caption" style={{ color: 'rgba(255,255,255,0.45)' }}>
                Its API has no supported key or sign-in for a native app: server keys must stay on a
                server, and browser keys only work through the web SDK. Sinc never asks for or
                stores a Spicy key on this device.
              </Text>
            </View>

            <Pressable
              onPress={() => {
                prefs.reset();
                sources.reset();
              }}
              accessibilityRole="button"
              style={{ alignSelf: 'center', paddingVertical: 6, marginTop: spacing.sm }}
            >
              <Text variant="small" style={{ color: colors.textMuted }}>
                Reset to defaults
              </Text>
            </Pressable>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
