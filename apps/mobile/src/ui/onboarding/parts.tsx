import type { ComponentProps, ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Springy } from '../components/Motion';
import { Text } from '../components/Text';
import { colors, radii, spacing } from '../theme';

export { Rise, Springy } from '../components/Motion';

export function BigButton({
  label,
  icon = 'arrow-forward',
  onPress,
  disabled,
}: {
  label: string;
  icon?: ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Springy
      onPress={onPress}
      label={label}
      disabled={disabled}
      style={{
        height: 60,
        borderRadius: radii.full,
        backgroundColor: colors.accent,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingLeft: 26,
        paddingRight: 8,
      }}
    >
      <Text style={{ fontSize: 17, lineHeight: 23, fontWeight: '800', color: colors.onAccent }}>
        {label}
      </Text>
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.onAccent,
        }}
      >
        <Ionicons name={icon} size={20} color={colors.accent} />
      </View>
    </Springy>
  );
}

export function StepTitle({
  title,
  body,
  align = 'left',
  style,
}: {
  title: string;
  body: string;
  align?: 'left' | 'center';
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ gap: 6 }, style]}>
      <Text
        accessibilityRole="header"
        align={align}
        style={{ fontSize: 32, lineHeight: 37, fontWeight: '900', letterSpacing: -1 }}
      >
        {title}
      </Text>
      <Text align={align} color="textSecondary" style={{ fontSize: 15, lineHeight: 21 }}>
        {body}
      </Text>
    </View>
  );
}

export function Footer({ children }: { children: ReactNode }) {
  return (
    <View
      style={{
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.sm,
        paddingBottom: spacing.md,
        gap: spacing.xs,
      }}
    >
      {children}
    </View>
  );
}
