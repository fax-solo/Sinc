import type { ReactNode } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';
import { spacing } from '../theme';
import { useRecordStage } from './RecordContext';

/** Scrolling step content that takes the record along with it. */
export function StepScroll({
  children,
  contentStyle,
}: {
  children: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
}) {
  const { scrollY } = useRecordStage();
  return (
    <Animated.ScrollView
      style={{ flex: 1 }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={16}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: true,
      })}
      contentContainerStyle={[{ paddingBottom: spacing.lg }, contentStyle]}
    >
      {children}
    </Animated.ScrollView>
  );
}
