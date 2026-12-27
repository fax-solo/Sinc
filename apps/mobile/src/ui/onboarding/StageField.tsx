import { useState, type RefObject } from 'react';
import { Platform, Pressable, TextInput, View, type TextInputProps } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '../components/Text';
import { colors, radii, spacing } from '../theme';

/** The large input of the first launch, with its label inside. */
export function StageField({
  label,
  error,
  helper,
  prefix,
  inputRef,
  secureTextEntry,
  ...rest
}: Omit<TextInputProps, 'style'> & {
  label: string;
  error?: string;
  helper?: string;
  prefix?: string;
  inputRef?: RefObject<TextInput>;
}) {
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <View style={{ marginBottom: spacing.md }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          backgroundColor: 'rgba(255,255,255,0.08)',
          borderRadius: radii.lg,
          borderWidth: 2,
          borderColor: error ? colors.error : focused ? colors.accent : 'transparent',
          paddingHorizontal: spacing.md,
          paddingTop: 9,
          paddingBottom: 10,
        }}
      >
        <View style={{ flex: 1 }}>
          <Text variant="small">{label}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            {prefix ? (
              <Text
                style={{ fontSize: 19, lineHeight: 25, fontWeight: '700', color: colors.textMuted }}
              >
                {prefix}
              </Text>
            ) : null}
            <TextInput
              ref={inputRef}
              placeholderTextColor={colors.textMuted}
              accessibilityLabel={label}
              selectionColor={colors.accent}
              secureTextEntry={secureTextEntry && !shown}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              style={{
                flex: 1,
                minWidth: 0,
                color: colors.text,
                fontSize: 19,
                fontWeight: '700',
                padding: 0,
                // The field itself shows focus; browsers would add a second ring.
                ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null),
              }}
              {...rest}
            />
          </View>
        </View>
        {secureTextEntry ? (
          <Pressable
            onPress={() => setShown((value) => !value)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={shown ? 'Hide password' : 'Show password'}
            style={{ paddingLeft: spacing.sm }}
          >
            <Ionicons
              name={shown ? 'eye-off-outline' : 'eye-outline'}
              size={22}
              color={colors.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>
      {error || helper ? (
        <Text
          variant="small"
          accessibilityLiveRegion={error ? 'polite' : 'none'}
          style={{
            marginTop: 5,
            marginLeft: 4,
            color: error ? colors.error : colors.textSecondary,
          }}
        >
          {error ?? helper}
        </Text>
      ) : null}
    </View>
  );
}
