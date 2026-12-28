import type { ComponentProps, ReactNode } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors, spacing } from '../theme';
import { Springy } from '../components/Motion';
import { Pill } from '../components/State';
import { Text } from '../components/Text';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** The first letter of a name, or an icon for things without one. */
export function Face({ name, icon, size = 44 }: { name?: string; icon?: IconName; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: icon ? size * 0.28 : size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.accentSoft,
      }}
    >
      {icon ? (
        <Ionicons name={icon} size={size * 0.48} color={colors.accentBright} />
      ) : (
        <Text
          style={{
            fontSize: size * 0.42,
            lineHeight: size * 0.56,
            fontWeight: '900',
            color: colors.accentBright,
          }}
        >
          {(name?.trim() || '?').charAt(0).toUpperCase()}
        </Text>
      )}
    </View>
  );
}

export function StatePill({ blocked, admin }: { blocked?: number; admin?: number }) {
  if (!blocked && !admin) return null;
  return (
    // The pill itself keeps to the top of a row.
    <View>
      <Pill label={blocked ? 'Blocked' : 'Admin'} tone={blocked ? 'error' : 'accent'} />
    </View>
  );
}

export function AdminRow({
  face,
  title,
  detail,
  right,
  onPress,
}: {
  face: ReactNode;
  title: string;
  detail: string;
  right?: ReactNode;
  onPress: () => void;
}) {
  return (
    <Springy
      onPress={onPress}
      label={`${title}, ${detail}`}
      give={0.98}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingVertical: 9,
      }}
    >
      {face}
      <View style={{ flex: 1, gap: 1 }}>
        <Text variant="bodyLarge" numberOfLines={1} style={{ fontWeight: '700' }}>
          {title}
        </Text>
        <Text variant="small" numberOfLines={1}>
          {detail}
        </Text>
      </View>
      {right}
      <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
    </Springy>
  );
}
