import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { CanonicalAlbum } from '@sinc/shared';
import { Artwork } from '../components/Artwork';
import { Springy } from '../components/Motion';
import { Text } from '../components/Text';
import { albumTypeLabel, type latestRelease } from '../screens/artistHubModel';
import { colors, radii, spacing } from '../theme';

/** What came out last. */
export function LatestRelease({
  release: { album, date, isNew },
  onPress,
}: {
  release: NonNullable<ReturnType<typeof latestRelease>>;
  onPress: (album: CanonicalAlbum) => void;
}) {
  const details = `${albumTypeLabel(album.type)} · ${date}`;
  return (
    <Springy
      onPress={() => onPress(album)}
      label={`${isNew ? 'New release' : 'Latest release'}: ${album.title}, ${details}`}
      give={0.97}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        padding: spacing.sm,
        borderRadius: 24,
        backgroundColor: colors.glass,
      }}
    >
      <Artwork uri={album.artworkUrl} size={88} radius={radii.md} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          variant="small"
          style={{ fontWeight: '700', color: isNew ? colors.accentBright : colors.textSecondary }}
        >
          {isNew ? 'New release' : 'Latest release'}
        </Text>
        <Text
          numberOfLines={2}
          style={{ fontSize: 19, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4 }}
        >
          {album.title}
        </Text>
        <Text variant="small" numberOfLines={1}>
          {details}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
    </Springy>
  );
}
