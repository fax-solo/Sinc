import type { ReactNode } from 'react';
import {
  ScrollView,
  View,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, pageGutter, spacing } from '../theme';
import { Text } from './Text';
import { GlassButton } from './Buttons';
import { RoomLight } from './RoomLight';
import { PillButton } from './Rows';
import { usePageSides } from '../../hooks/usePageSides';

const SOFT_WHITE = 'rgba(255,255,255,0.78)';

interface ScreenProps {
  children: ReactNode;
  scroll?: boolean;
  padded?: boolean;
  topInset?: boolean;
  /** Light the top of the page: `true` follows the song that is on. */
  light?: boolean | string | null;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  scrollProps?: Omit<ScrollViewProps, 'contentContainerStyle' | 'children'>;
}

export function Screen({
  children,
  scroll = false,
  padded = true,
  topInset = true,
  light = false,
  style,
  contentContainerStyle,
  scrollProps,
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const paddingTop = topInset ? insets.top + spacing.xs : 0;
  const paddingSides = sides.pad(padded ? pageGutter : 0);
  const room =
    light === false ? null : <RoomLight uri={typeof light === 'string' ? light : undefined} />;

  if (scroll) {
    return (
      <View style={[{ flex: 1, backgroundColor: colors.background }, style]}>
        {room}
        <ScrollView
          {...scrollProps}
          contentContainerStyle={[
            {
              paddingTop,
              ...paddingSides,
              paddingBottom: spacing.xxxl,
            },
            contentContainerStyle,
          ]}
          showsVerticalScrollIndicator={false}
        >
          {children}
        </ScrollView>
      </View>
    );
  }

  return (
    <View
      style={[{ flex: 1, backgroundColor: colors.background, paddingTop, ...paddingSides }, style]}
    >
      {room}
      {children}
    </View>
  );
}

/** The top of every page that is opened from another one. */
export function PageHeader({
  title,
  subtitle,
  onBack,
  right,
  backIcon = 'chevron-back',
}: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  right?: ReactNode;
  backIcon?: 'chevron-back' | 'chevron-down';
}) {
  return (
    <View style={{ marginBottom: spacing.xl }}>
      <View
        style={{
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
        }}
      >
        <GlassButton icon={backIcon} label="Back" onPress={onBack} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>{right}</View>
      </View>
      <PageTitle title={title} subtitle={subtitle} style={{ marginTop: spacing.md }} />
    </View>
  );
}

export function PageTitle({
  title,
  subtitle,
  style,
}: {
  title: string;
  subtitle?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={style}>
      <Text
        accessibilityRole="header"
        numberOfLines={2}
        style={{ fontSize: 34, lineHeight: 39, fontWeight: '900', letterSpacing: -1.1 }}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text style={{ marginTop: 4, fontSize: 15, lineHeight: 21, color: SOFT_WHITE }}>
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

export function SectionHeader({
  title,
  subtitle,
  actionLabel,
  onAction,
}: {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: spacing.md,
        marginBottom: 14,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text
          accessibilityRole="header"
          style={{ fontSize: 23, lineHeight: 28, fontWeight: '900', letterSpacing: -0.7 }}
        >
          {title}
        </Text>
        {subtitle ? <Text variant="small">{subtitle}</Text> : null}
      </View>
      {actionLabel && onAction ? (
        <PillButton
          label={actionLabel}
          accessibilityLabel={`${actionLabel}, ${title}`}
          onPress={onAction}
        />
      ) : null}
    </View>
  );
}
