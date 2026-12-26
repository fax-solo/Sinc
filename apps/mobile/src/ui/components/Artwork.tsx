import { memo, useEffect, useState } from 'react';
import {
  Image,
  StyleSheet,
  View,
  type ImageStyle,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { artworkUrl, sharpArtworkUrl } from '../../api/artwork';
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { colors } from '../theme';

interface ArtworkProps {
  uri?: string | null;
  size: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  iconSize?: number;
  accessibilityLabel?: string;
}

/**
 * Artwork with a stable placeholder. It never stretches: the image is exactly
 * `size` square and clips inside the requested radius.
 */
export const Artwork = memo(function Artwork({
  uri,
  size,
  radius,
  style,
  iconSize,
  accessibilityLabel,
}: ArtworkProps) {
  const resolved = artworkUrl(uri);
  // A cover that is on screen follows the setting at once.
  useDisplayPreferences((state) => state.artworkQuality);
  const [failed, setFailed] = useState(false);

  const sharp = resolved ? sharpArtworkUrl(resolved, size) : undefined;
  const [sharpFailed, setSharpFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    setSharpFailed(false);
  }, [resolved, sharp]);

  const borderRadius = radius ?? 10;

  if (resolved && sharp && sharp !== resolved && !(failed && sharpFailed)) {
    // The lists have shown the small one, so it is there at once (offline too)
    // until the sharp one has loaded over it.
    return (
      <View
        style={[
          styles.image,
          { width: size, height: size, borderRadius, backgroundColor: colors.card },
          style,
        ]}
      >
        {failed ? null : (
          <Image
            source={{ uri: resolved }}
            onError={() => setFailed(true)}
            accessible={false}
            accessibilityIgnoresInvertColors
            resizeMethod="resize"
            fadeDuration={0}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
          />
        )}
        {sharpFailed ? null : (
          <Image
            key={sharp}
            source={{ uri: sharp }}
            onError={() => setSharpFailed(true)}
            accessibilityIgnoresInvertColors
            accessibilityLabel={accessibilityLabel}
            resizeMethod="resize"
            fadeDuration={0}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
          />
        )}
      </View>
    );
  }

  if (resolved && !failed) {
    return (
      <Image
        source={{ uri: resolved }}
        onError={() => setFailed(true)}
        accessibilityIgnoresInvertColors
        accessibilityLabel={accessibilityLabel}
        // Decode at the display size instead of the full artwork resolution:
        // rails and queue rows show 44-150 dp covers of multi-megapixel images.
        resizeMethod="resize"
        fadeDuration={0}
        style={[
          styles.image,
          { width: size, height: size, borderRadius, backgroundColor: colors.card },
          style as StyleProp<ImageStyle>,
        ]}
        resizeMode="cover"
      />
    );
  }

  return (
    <View
      accessibilityLabel={accessibilityLabel}
      style={[styles.placeholder, { width: size, height: size, borderRadius }, style]}
    >
      <Ionicons
        name="musical-note"
        size={iconSize ?? Math.round(size * 0.34)}
        color={colors.textMuted}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  image: {
    overflow: 'hidden',
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
});
