import type { ComponentProps } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors } from '../theme';
import { Springy } from './Motion';
import { Text } from './Text';

/** One of a few equal actions side by side, one tap away. */
export function QuickTile({
  icon,
  label,
  accessibilityLabel,
  primary,
  active,
  danger,
  disabled,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  accessibilityLabel?: string;
  primary?: boolean;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const color = danger
    ? colors.error
    : primary
      ? colors.onAccent
      : active
        ? colors.accentBright
        : colors.text;
  return (
    <Springy
      onPress={onPress}
      label={accessibilityLabel ?? label}
      disabled={disabled}
      state={
        active === undefined && !disabled ? undefined : { selected: active, disabled: disabled }
      }
      give={0.92}
      outerStyle={{ flex: 1 }}
      style={{
        height: 78,
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: primary ? colors.accent : active ? colors.accentSoft : colors.glassStrong,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Ionicons name={icon} size={22} color={color} />
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.8}
        style={{ fontSize: 12, lineHeight: 16, fontWeight: '700', letterSpacing: -0.2, color }}
      >
        {label}
      </Text>
    </Springy>
  );
}

/** Takes something away. Says from where, so nobody has to guess. */
export function RemoveTile({
  icon,
  label,
  detail,
  disabled,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  detail: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Springy
      onPress={onPress}
      label={`${label} ${detail}`}
      disabled={disabled}
      state={{ disabled: Boolean(disabled) }}
      give={0.95}
      outerStyle={{ flex: 1 }}
      style={{
        height: 58,
        borderRadius: 22,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        backgroundColor: 'rgba(255,91,101,0.12)',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Ionicons name={icon} size={21} color={colors.error} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} variant="bodyStrong" style={{ color: colors.error }}>
          {label}
        </Text>
        <Text numberOfLines={1} variant="small" style={{ lineHeight: 15 }}>
          {detail}
        </Text>
      </View>
    </Springy>
  );
}
