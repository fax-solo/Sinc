/**
 * Lyrics appearance and source settings. Extends the existing preferences
 * store rather than creating a second settings system; everything applies live.
 */
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { PrimaryButton } from '../../components/Buttons';
import { FilterChip } from '../../components/Fields';
import { BottomSheet, SheetRow } from '../../components/Overlays';
import { ToggleRow } from '../../components/Settings';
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
    <View style={{ gap: spacing.xs }}>
      <Text variant="bodyStrong">{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
        {options.map((option) => (
          <FilterChip
            key={option.label}
            label={option.label}
            active={option.active}
            onPress={option.onPress}
          />
        ))}
      </View>
    </View>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <Text
      accessibilityRole="header"
      style={{
        fontSize: 20,
        lineHeight: 25,
        fontWeight: '900',
        letterSpacing: -0.5,
        marginTop: spacing.md,
      }}
    >
      {children}
    </Text>
  );
}

/** Switches sit together on one pane of glass. */
function Switches({ children }: { children: ReactNode }) {
  return (
    <View style={{ borderRadius: 22, backgroundColor: colors.glass, paddingVertical: 4 }}>
      {children}
    </View>
  );
}

export function LyricsSettingsSheet({
  visible,
  onClose,
  onChooseCanvas,
}: {
  visible: boolean;
  onClose: () => void;
  onChooseCanvas?: () => void;
}) {
  const prefs = useLyricsPreferences();
  const sources = useLyricsSources();

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title="Lyrics appearance"
      subtitle="For every song. Hold a line to share it."
      maxHeightRatio={0.86}
      scroll
    >
      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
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
        <Text variant="small" style={{ lineHeight: 18 }}>
          Experimental is the Spicy-inspired layout: a larger active line, stronger spotlight,
          smoother word fill and styled backing vocals. The appearance options below still apply.
        </Text>

        <SectionLabel>Highlight</SectionLabel>
        <Switches>
          <ToggleRow
            title="Word animation"
            value={prefs.wordAnimation}
            onChange={prefs.setWordAnimation}
          />
        </Switches>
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
        <Text variant="small" style={{ lineHeight: 18 }}>
          Canvas is a short silent loop from the song&apos;s official music video. Songs without one
          keep their artwork.
        </Text>
        <Switches>
          <ToggleRow
            title="Online Canvas"
            value={prefs.onlineCanvas}
            onChange={prefs.setOnlineCanvas}
          />
        </Switches>
        {onChooseCanvas ? (
          <SheetRow
            icon="film-outline"
            label="Choose this song’s Canvas"
            detail="Another video, another moment, or where the picture sits"
            onPress={onChooseCanvas}
          />
        ) : null}
        <Text variant="small" style={{ lineHeight: 18 }}>
          Uses about 1 to 3 MB per new song. Downloaded songs keep their Canvas for offline; you can
          turn that off in Settings → Downloads.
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
        <Switches>
          <ToggleRow
            title="Translation"
            value={prefs.showTranslation}
            onChange={prefs.setShowTranslation}
          />
          <ToggleRow
            title="Romanization"
            value={prefs.showRomanization}
            onChange={prefs.setShowRomanization}
          />
          <ToggleRow title="Auto-scroll" value={prefs.autoScroll} onChange={prefs.setAutoScroll} />
        </Switches>
        <OptionChips
          label="Controls"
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
        <Switches>
          <ToggleRow
            title="AMLL TTML DB"
            value={sources.amllEnabled}
            onChange={sources.setAmllEnabled}
          />
        </Switches>
        <View
          style={{
            borderRadius: 22,
            padding: spacing.md,
            gap: 4,
            backgroundColor: colors.glass,
          }}
        >
          <Text variant="bodyStrong">Spicy Lyrics is not available on mobile</Text>
          <Text variant="small" style={{ lineHeight: 18 }}>
            Its API has no supported key or sign-in for a native app: server keys must stay on a
            server, and browser keys only work through the web SDK. Sinc never asks for or stores a
            Spicy key on this device.
          </Text>
        </View>

        <PrimaryButton
          label="Reset to defaults"
          variant="secondary"
          style={{ marginTop: spacing.sm }}
          onPress={() => {
            prefs.reset();
            sources.reset();
          }}
        />
      </View>
    </BottomSheet>
  );
}
