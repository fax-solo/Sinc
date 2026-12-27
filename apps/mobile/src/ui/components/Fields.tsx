import { forwardRef, useState } from 'react';
import {
  Pressable,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { colors, radii, spacing } from '../theme';
import { Springy } from './Motion';
import { Text } from './Text';

interface SearchInputProps extends Omit<TextInputProps, 'style'> {
  value: string;
  onChangeText: (value: string) => void;
  onClear?: () => void;
  containerStyle?: StyleProp<ViewStyle>;
  autoFocus?: boolean;
}

export const SearchInput = forwardRef<TextInput, SearchInputProps>(function SearchInput(
  { value, onChangeText, onClear, containerStyle, autoFocus, ...rest },
  ref
) {
  return (
    <View
      style={[
        {
          minHeight: 54,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingHorizontal: 18,
          borderRadius: radii.full,
          backgroundColor: colors.glassStrong,
        },
        containerStyle,
      ]}
    >
      <Ionicons name="search" size={19} color={colors.textSecondary} />
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        autoFocus={autoFocus}
        placeholderTextColor={colors.textSecondary}
        selectionColor={colors.accent}
        accessibilityLabel="Search"
        returnKeyType="search"
        autoCorrect={false}
        autoCapitalize="none"
        style={{
          flex: 1,
          color: colors.text,
          fontFamily: 'sans-serif',
          fontSize: 16,
          paddingVertical: 14,
        }}
        {...rest}
      />
      {value.length > 0 ? (
        <Pressable
          onPress={() => {
            onChangeText('');
            onClear?.();
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
        >
          <Ionicons name="close-circle" size={18} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );
});

interface FilterChipProps {
  label: string;
  active?: boolean;
  onPress: () => void;
  count?: number;
}

export function FilterChip({ label, active, onPress, count }: FilterChipProps) {
  return (
    <Springy
      onPress={onPress}
      label={typeof count === 'number' ? `${label}, ${count}` : label}
      state={{ selected: Boolean(active) }}
      give={0.92}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 16,
        minHeight: 40,
        borderRadius: radii.full,
        backgroundColor: active ? colors.accent : colors.glassStrong,
      }}
    >
      <Text
        variant="bodyStrong"
        style={{
          color: active ? colors.onAccent : colors.text,
        }}
      >
        {label}
      </Text>
      {typeof count === 'number' ? (
        <Text
          variant="caption"
          style={{ color: active ? colors.onAccent : colors.textMuted, fontWeight: '700' }}
        >
          {count}
        </Text>
      ) : null}
    </Springy>
  );
}

interface FieldProps extends Omit<TextInputProps, 'style'> {
  label?: string;
  hint?: string;
  error?: string | null;
  multiline?: boolean;
}

export function Field({ label, hint, error, multiline, secureTextEntry, ...rest }: FieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      {label ? <Text variant="bodyStrong">{label}</Text> : null}
      <View>
        <TextInput
          placeholderTextColor={colors.textSecondary}
          selectionColor={colors.accent}
          multiline={multiline}
          secureTextEntry={secureTextEntry && !shown}
          style={{
            minHeight: multiline ? 104 : 54,
            borderRadius: 20,
            backgroundColor: colors.glassStrong,
            borderWidth: 1.5,
            borderColor: error ? colors.error : 'transparent',
            color: colors.text,
            paddingHorizontal: 18,
            paddingRight: secureTextEntry ? 54 : 18,
            paddingVertical: multiline ? 14 : 0,
            fontFamily: 'sans-serif',
            fontSize: 16,
            textAlignVertical: multiline ? 'top' : 'center',
          }}
          {...rest}
        />
        {secureTextEntry ? (
          <Pressable
            onPress={() => setShown((value) => !value)}
            accessibilityRole="button"
            accessibilityLabel={shown ? 'Hide password' : 'Show password'}
            style={{
              position: 'absolute',
              right: 4,
              top: 0,
              bottom: 0,
              width: 48,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons
              name={shown ? 'eye-off-outline' : 'eye-outline'}
              size={21}
              color={colors.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text variant="caption" style={{ color: colors.error }}>
          {error}
        </Text>
      ) : hint ? (
        <Text variant="caption">{hint}</Text>
      ) : null}
    </View>
  );
}
