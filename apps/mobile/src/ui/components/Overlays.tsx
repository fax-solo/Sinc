import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { Animated, Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@react-native-vector-icons/ionicons';
import { create } from 'zustand';
import { colors, radii, spacing } from '../theme';
import { Text } from './Text';
import { GlassButton, PrimaryButton } from './Buttons';
import { SlideUp, Springy } from './Motion';
import { SheetWindow } from './SheetWindow';
import { useLockStore } from '../../features/lock/lockStore';
import { usePageSides } from '../../hooks/usePageSides';

/** How far a sheet reaches below the screen. */
const SHEET_TUCK = 48;
const SHEET_TITLE = {
  fontSize: 24,
  lineHeight: 29,
  fontWeight: '900',
  letterSpacing: -0.7,
} as const;

export function BottomSheet({
  visible,
  onClose,
  title,
  subtitle,
  children,
  scroll = false,
  maxHeightRatio = 0.82,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children: ReactNode;
  scroll?: boolean;
  maxHeightRatio?: number;
}) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const { height } = useWindowDimensions();
  // Native modals sit above the RN lock overlay. Never let a sheet expose
  // library content while the app lock is armed.
  const locked = useLockStore((state) => state.enabled && !state.unlocked);

  return (
    <Modal
      visible={visible && !locked}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <SheetWindow />
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: colors.overlay,
          }}
        />
        <SlideUp
          style={{
            maxHeight: height * maxHeightRatio + SHEET_TUCK,
            flexShrink: 1,
            // The spring overshoots a little; the sheet reaches below the screen
            // so that never opens a gap.
            marginBottom: -SHEET_TUCK,
            backgroundColor: colors.backgroundRaised,
            borderTopLeftRadius: radii.xxl,
            borderTopRightRadius: radii.xxl,
            ...sides.pad(),
            paddingTop: title ? spacing.lg : spacing.md,
            paddingBottom: insets.bottom + spacing.md + SHEET_TUCK,
          }}
        >
          {title ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: spacing.md,
                paddingHorizontal: spacing.lg,
                marginBottom: spacing.md,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text accessibilityRole="header" numberOfLines={2} style={SHEET_TITLE}>
                  {title}
                </Text>
                {subtitle ? (
                  <Text color="textSecondary" numberOfLines={2} style={{ marginTop: 2 }}>
                    {subtitle}
                  </Text>
                ) : null}
              </View>
              <GlassButton icon="close" label="Close" size={36} onPress={onClose} />
            </View>
          ) : null}
          {scroll ? (
            <ScrollView
              style={{ flexGrow: 0, flexShrink: 1 }}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: spacing.xs }}
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </SlideUp>
      </View>
    </Modal>
  );
}

export function SheetRow({
  icon,
  label,
  detail,
  onPress,
  tone = 'default',
  disabled,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  detail?: string;
  onPress: () => void;
  tone?: 'default' | 'danger' | 'accent';
  disabled?: boolean;
}) {
  const color = tone === 'danger' ? colors.error : tone === 'accent' ? colors.accent : colors.text;
  return (
    <Springy
      onPress={onPress}
      disabled={disabled}
      label={label}
      state={{ disabled: Boolean(disabled) }}
      give={0.98}
      style={{
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
        paddingHorizontal: spacing.lg,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor:
            tone === 'danger'
              ? 'rgba(255,91,101,0.14)'
              : tone === 'accent'
                ? colors.accentSoft
                : colors.glass,
        }}
      >
        <Ionicons name={icon} size={20} color={color} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyLarge" style={{ color, fontWeight: '700' }}>
          {label}
        </Text>
        {detail ? (
          <Text variant="caption" numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
    </Springy>
  );
}

export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  /** Null leaves one button, for something to read rather than decide. */
  cancelLabel?: string | null;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const locked = useLockStore((state) => state.enabled && !state.unlocked);

  return (
    <Modal
      visible={visible && !locked}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onCancel}
    >
      <SheetWindow />
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: spacing.xl,
          backgroundColor: colors.overlay,
        }}
      >
        <SlideUp
          distance={36}
          style={{
            width: '100%',
            maxWidth: 380,
            borderRadius: radii.xxl,
            backgroundColor: colors.surface,
            padding: spacing.xl,
            gap: spacing.sm,
          }}
        >
          <Text accessibilityRole="header" style={SHEET_TITLE}>
            {title}
          </Text>
          {message ? (
            <Text variant="body" color="textSecondary" style={{ lineHeight: 21 }}>
              {message}
            </Text>
          ) : null}
          <View style={{ gap: spacing.xs, marginTop: spacing.md }}>
            <PrimaryButton
              label={confirmLabel}
              onPress={onConfirm}
              variant={destructive ? 'danger' : 'primary'}
            />
            {cancelLabel ? (
              <PrimaryButton label={cancelLabel} onPress={onCancel} variant="secondary" />
            ) : null}
          </View>
        </SlideUp>
      </View>
    </Modal>
  );
}

interface ToastState {
  id: number;
  message: string | null;
  tone: 'default' | 'error' | 'success';
  show: (message: string, tone?: ToastState['tone']) => void;
  hide: () => void;
}

export const useToastStore = create<ToastState>()((set) => ({
  id: 0,
  message: null,
  tone: 'default',
  show: (message, tone = 'default') => set((state) => ({ id: state.id + 1, message, tone })),
  hide: () => set((state) => ({ ...state, message: null })),
}));

export function toast(message: string, tone: ToastState['tone'] = 'default'): void {
  useToastStore.getState().show(message, tone);
}

export function ToastHost() {
  const message = useToastStore((state) => state.message);
  const tone = useToastStore((state) => state.tone);
  const id = useToastStore((state) => state.id);
  const hide = useToastStore((state) => state.hide);
  const locked = useLockStore((state) => state.enabled && !state.unlocked);
  const [opacity] = useState(() => new Animated.Value(0));
  const [translate] = useState(() => new Animated.Value(12));

  useEffect(() => {
    if (locked) hide();
  }, [locked, hide]);

  useEffect(() => {
    if (!message) return;
    opacity.setValue(0);
    translate.setValue(12);
    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }),
      Animated.timing(translate, { toValue: 0, duration: 180, useNativeDriver: true }),
    ]).start();
    const timer = setTimeout(() => {
      Animated.parallel([
        Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: true }),
        Animated.timing(translate, { toValue: 8, duration: 180, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (finished) hide();
      });
    }, 2600);
    return () => clearTimeout(timer);
  }, [id, message, opacity, translate, hide]);

  if (locked || !message) return null;
  const background =
    tone === 'error' ? colors.error : tone === 'success' ? colors.accent : colors.input;

  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: spacing.lg,
        right: spacing.lg,
        bottom: 24,
        alignItems: 'center',
        zIndex: 500,
        elevation: 500,
      }}
    >
      <Animated.View
        style={{
          opacity,
          transform: [{ translateY: translate }],
          backgroundColor: background,
          borderRadius: radii.full,
          paddingHorizontal: spacing.lg,
          paddingVertical: 13,
          maxWidth: 420,
        }}
      >
        <Text
          variant="bodyStrong"
          style={{
            color: tone === 'default' ? colors.text : colors.onAccent,
            fontWeight: '700',
            textAlign: 'center',
          }}
        >
          {message}
        </Text>
      </Animated.View>
    </View>
  );
}
