import type { ComponentProps } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { PrimaryButton } from '../../components/Buttons';
import { colors, radii, spacing } from '../../theme';

const HIGHLIGHTS: Array<{
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  body: string;
}> = [
  {
    icon: 'shield-checkmark-outline',
    title: 'No account needed',
    body: 'No email, no password, no sign-up.',
  },
  {
    icon: 'phone-portrait-outline',
    title: 'Lives on your device',
    body: 'Your taste stays local, in your pocket.',
  },
  {
    icon: 'sparkles-outline',
    title: 'Better mixes from day one',
    body: 'Tell Sinc what you love and it listens.',
  },
];

export function WelcomeStep({ onStart, onSkip }: { onStart: () => void; onSkip: () => void }) {
  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: spacing.xl,
          paddingTop: spacing.xl,
          paddingBottom: spacing.md,
          justifyContent: 'space-between',
          gap: spacing.xl,
        }}
      >
        <View style={{ alignItems: 'center', gap: spacing.lg, paddingTop: spacing.lg }}>
          <BrandEmblem />
          <View style={{ alignItems: 'center', gap: spacing.sm }}>
            <Text
              style={{
                fontSize: 12,
                fontWeight: '800',
                letterSpacing: 3,
                color: colors.accent,
                textTransform: 'uppercase',
              }}
            >
              Sinc
            </Text>
            <Text
              align="center"
              style={{
                fontSize: 38,
                lineHeight: 44,
                fontWeight: '800',
                letterSpacing: -1.2,
                color: colors.text,
              }}
            >
              Your music.{'\n'}Your world.
            </Text>
            <Text
              variant="bodyLarge"
              align="center"
              color="textSecondary"
              style={{ maxWidth: 300, lineHeight: 23 }}
            >
              Let’s make Sinc sound like you.
            </Text>
          </View>
        </View>

        <View style={{ gap: spacing.sm }}>
          {HIGHLIGHTS.map((item) => (
            <View
              key={item.title}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.md,
                paddingVertical: spacing.sm,
                paddingHorizontal: spacing.md,
                borderRadius: radii.lg,
                backgroundColor: 'rgba(255,255,255,0.035)',
                borderWidth: 1,
                borderColor: colors.borderSoft,
              }}
            >
              <View
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 19,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: colors.accentSoft,
                }}
              >
                <Ionicons name={item.icon} size={19} color={colors.accent} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>
                  {item.title}
                </Text>
                <Text variant="caption" style={{ marginTop: 1 }}>
                  {item.body}
                </Text>
              </View>
            </View>
          ))}
        </View>

        <View style={{ gap: spacing.xs }}>
          <PrimaryButton label="Get started" icon="arrow-forward" onPress={onStart} />
          <Pressable
            onPress={onSkip}
            accessibilityRole="button"
            accessibilityLabel="Skip setup for now"
            style={({ pressed }) => ({
              alignItems: 'center',
              paddingVertical: 14,
              opacity: pressed ? 0.55 : 1,
            })}
          >
            <Text variant="small" style={{ color: colors.textMuted, fontWeight: '600' }}>
              Skip for now
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

/** A quiet vinyl mark: one accent label, a few grooves, no illustration. */
function BrandEmblem() {
  return (
    <View
      accessible
      accessibilityLabel="Sinc"
      style={{ width: 168, height: 168, alignItems: 'center', justifyContent: 'center' }}
    >
      <View
        style={{
          position: 'absolute',
          width: 168,
          height: 168,
          borderRadius: 84,
          borderWidth: 1,
          borderColor: 'rgba(30, 215, 96, 0.22)',
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: 132,
          height: 132,
          borderRadius: 66,
          borderWidth: 1,
          borderColor: 'rgba(255, 255, 255, 0.07)',
        }}
      />
      <View
        style={{
          width: 104,
          height: 104,
          borderRadius: 52,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#0D1411',
          borderWidth: 1,
          borderColor: 'rgba(255,255,255,0.08)',
        }}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.accent,
          }}
        >
          <Ionicons name="musical-notes" size={22} color={colors.onAccent} />
        </View>
      </View>
    </View>
  );
}
