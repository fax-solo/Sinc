import type { ComponentProps, ReactNode } from 'react';
import { Platform, Pressable, ScrollView, Switch, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, pageGutter, spacing } from '../theme';
import { Rise } from './Motion';
import { RoomLight } from './RoomLight';
import { PageHeader } from './Screen';
import { Text } from './Text';
import { usePageSides } from '../../hooks/usePageSides';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** Every settings page: the room's light, a large title and groups below. */
export function SettingsPage({
  title,
  subtitle,
  onBack,
  right,
  children,
}: {
  title: string;
  subtitle?: string;
  onBack: () => void;
  right?: ReactNode;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <RoomLight strength={0.28} height={360} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: insets.top + spacing.xs,
          ...sides.pad(pageGutter),
          paddingBottom: insets.bottom + spacing.xxxl,
        }}
      >
        <PageHeader title={title} subtitle={subtitle} onBack={onBack} right={right} />
        {children}
      </ScrollView>
    </View>
  );
}

/** One heading and what belongs to it. Groups arrive one after the other. */
export function SettingsGroup({
  title,
  note,
  order = 0,
  plain = false,
  children,
}: {
  title?: string;
  /** Small print under the group. */
  note?: string;
  order?: number;
  /** Without the pane of glass, for content that draws its own. */
  plain?: boolean;
  children: ReactNode;
}) {
  return (
    <Rise delay={60 + Math.min(order, 5) * 60} style={{ marginBottom: 30 }}>
      {title ? (
        <Text
          accessibilityRole="header"
          style={{
            fontSize: 20,
            lineHeight: 25,
            fontWeight: '900',
            letterSpacing: -0.5,
            marginBottom: spacing.sm,
          }}
        >
          {title}
        </Text>
      ) : null}
      {plain ? (
        children
      ) : (
        <View
          style={{
            borderRadius: 22,
            backgroundColor: colors.glass,
            paddingVertical: 6,
            overflow: 'hidden',
          }}
        >
          {children}
        </View>
      )}
      {note ? (
        <Text variant="small" style={{ marginTop: spacing.sm, lineHeight: 18 }}>
          {note}
        </Text>
      ) : null}
    </Rise>
  );
}

export function SettingsRow({
  icon,
  title,
  detail,
  value,
  onPress,
  right,
  tone = 'default',
  selected,
  role = 'button',
  label,
  disabled,
}: {
  icon?: IconName;
  title: string;
  detail?: string;
  /** What is set now, at the end of the row. */
  value?: string;
  onPress?: () => void;
  right?: ReactNode;
  tone?: 'default' | 'danger' | 'accent';
  /** Marks the row as one choice of several. */
  selected?: boolean;
  role?: 'button' | 'radio';
  label?: string;
  disabled?: boolean;
}) {
  const color =
    tone === 'danger' ? colors.error : tone === 'accent' ? colors.accentBright : colors.text;
  const content = (
    <>
      {icon ? (
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor:
              tone === 'danger'
                ? 'rgba(255,91,101,0.14)'
                : selected
                  ? colors.accentSoft
                  : colors.glassStrong,
          }}
        >
          <Ionicons name={icon} size={19} color={selected ? colors.accentBright : color} />
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 1 }}>
        <Text variant="bodyLarge" style={{ color, fontWeight: '700' }}>
          {title}
        </Text>
        {detail ? (
          <Text variant="small" style={{ lineHeight: 17 }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text variant="small" numberOfLines={1} style={{ maxWidth: 140, fontWeight: '600' }}>
          {value}
        </Text>
      ) : null}
      {right}
      {selected !== undefined ? (
        <Ionicons
          name={selected ? 'checkmark-circle' : 'ellipse-outline'}
          size={24}
          color={selected ? colors.accent : colors.textMuted}
        />
      ) : onPress && !right ? (
        <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
      ) : null}
    </>
  );
  const row = {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 14,
    paddingVertical: 9,
  } as const;

  if (!onPress) return <View style={row}>{content}</View>;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={role}
      accessibilityLabel={label ?? title}
      accessibilityState={{
        disabled: Boolean(disabled),
        ...(selected === undefined ? null : { selected, checked: selected }),
      }}
      style={({ pressed }) => [
        row,
        {
          backgroundColor: pressed ? colors.glass : 'transparent',
          opacity: disabled ? 0.4 : 1,
        },
      ]}
    >
      {content}
    </Pressable>
  );
}

/** The browser tints a switched-on thumb unless it is told not to. */
const WEB_THUMB = Platform.OS === 'web' ? { activeThumbColor: colors.white } : null;

export function Toggle({
  value,
  onChange,
  label,
  disabled,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Switch
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      accessibilityLabel={label}
      trackColor={{ false: 'rgba(255,255,255,0.18)', true: colors.accent }}
      thumbColor={colors.white}
      {...WEB_THUMB}
    />
  );
}

export function ToggleRow({
  icon,
  title,
  detail,
  value,
  onChange,
  disabled,
}: {
  icon?: IconName;
  title: string;
  detail?: string;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <SettingsRow
      icon={icon}
      title={title}
      detail={detail}
      right={<Toggle value={value} onChange={onChange} label={title} disabled={disabled} />}
    />
  );
}
