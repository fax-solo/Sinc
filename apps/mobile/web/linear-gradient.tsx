/** CSS implementation of react-native-linear-gradient for the browser build. */
import type { ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { View } from 'react-native-web';

interface Point {
  x: number;
  y: number;
}

interface Props {
  colors: string[];
  locations?: number[];
  start?: Point;
  end?: Point;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}

export function LinearGradient({
  colors,
  locations,
  start = { x: 0.5, y: 0 },
  end = { x: 0.5, y: 1 },
  style,
  children,
  ...rest
}: Props) {
  const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI + 90;
  const stops = colors.map((color, i) =>
    locations?.[i] === undefined ? color : `${color} ${locations[i] * 100}%`
  );
  // Web-only style property, absent from React Native's ViewStyle.
  const gradient = {
    backgroundImage: `linear-gradient(${angle}deg, ${stops.join(', ')})`,
  } as ViewStyle;
  return (
    <View {...rest} style={[style, gradient]}>
      {children}
    </View>
  );
}

export default LinearGradient;
