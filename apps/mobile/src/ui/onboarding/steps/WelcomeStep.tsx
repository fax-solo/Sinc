import { Pressable, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../../components/Text';
import { colors, radii, spacing } from '../../theme';
import { BigButton, Footer, Rise, Springy } from '../parts';

/**
 * The words over the cover wall. The empty space above them lets touches
 * through, so the covers behind can be tapped.
 */
export function WelcomeStep({
  onAccount,
  onWithout,
  onSkip,
}: {
  /** Missing in a build without accounts. */
  onAccount?: (mode: 'create' | 'signIn') => void;
  onWithout: () => void;
  onSkip: () => void;
}) {
  return (
    <View pointerEvents="box-none" style={{ flex: 1, justifyContent: 'flex-end' }}>
      <View pointerEvents="none" style={{ paddingHorizontal: spacing.lg, gap: 12 }}>
        <Rise delay={250}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View
              style={{
                width: 30,
                height: 30,
                borderRadius: 9,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: colors.accent,
              }}
            >
              <Ionicons name="musical-notes" size={17} color={colors.onAccent} />
            </View>
            <Text style={{ fontSize: 19, lineHeight: 25, fontWeight: '900' }}>Sinc</Text>
          </View>
        </Rise>
        <Rise delay={350}>
          <Text
            accessibilityRole="header"
            style={{ fontSize: 44, lineHeight: 47, fontWeight: '900', letterSpacing: -1.8 }}
          >
            Play what{'\n'}you love.
          </Text>
        </Rise>
        <Rise delay={450}>
          <Text color="textSecondary" style={{ fontSize: 16, lineHeight: 23, maxWidth: 320 }}>
            {onAccount
              ? 'Keep your music with an account, then make your first mixes.'
              : 'Pick a few favorites and Sinc makes your first mixes.'}
          </Text>
        </Rise>
      </View>

      <View style={{ height: spacing.lg }} />
      <Footer>
        <Rise delay={560} style={{ gap: spacing.sm }}>
          {onAccount ? (
            <>
              <BigButton label="Create account" onPress={() => onAccount('create')} />
              <Springy
                onPress={() => onAccount('signIn')}
                label="Sign in"
                style={{
                  height: 60,
                  borderRadius: radii.full,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: 'rgba(255,255,255,0.14)',
                }}
              >
                <Text style={{ fontSize: 17, lineHeight: 23, fontWeight: '800' }}>Sign in</Text>
              </Springy>
            </>
          ) : (
            <BigButton label="Get started" onPress={onWithout} />
          )}
        </Rise>
        <Rise delay={660} style={{ alignItems: 'center' }}>
          <Pressable
            onPress={onAccount ? onWithout : onSkip}
            accessibilityRole="button"
            style={({ pressed }) => ({
              paddingVertical: 12,
              paddingHorizontal: 20,
              opacity: pressed ? 0.55 : 1,
            })}
          >
            <Text style={{ color: colors.textSecondary, fontWeight: '600' }}>
              {onAccount ? 'Continue without an account' : 'Skip for now'}
            </Text>
          </Pressable>
        </Rise>
      </Footer>
    </View>
  );
}
