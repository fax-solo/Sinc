import type { ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Rise, Springy } from '../components/Motion';
import { SkeletonBlock } from '../components/State';
import { Text } from '../components/Text';
import type { AudiencePane } from '../screens/artistHubModel';
import { colors, pageGutter, spacing } from '../theme';

const PANE_HEIGHT = 168;

const MARKS: Record<
  AudiencePane['source'],
  { icon: ComponentProps<typeof Ionicons>['name']; color: string }
> = {
  Spotify: { icon: 'musical-notes', color: '#1ED760' },
  'YouTube Music': { icon: 'logo-youtube', color: '#FF4E45' },
};

function Pane({ pane, onOpen }: { pane: AudiencePane; onOpen: (url: string) => void }) {
  const mark = MARKS[pane.source];
  return (
    <Rise style={styles.slot}>
      <Springy
        onPress={() => onOpen(pane.url)}
        label={`${pane.value} ${pane.label} on ${pane.source}. ${pane.details.join(', ')}`}
        role="link"
        give={0.96}
        outerStyle={{ flex: 1 }}
        style={styles.pane}
      >
        <View style={styles.source}>
          <Ionicons name={mark.icon} size={16} color={mark.color} />
          <Text variant="small" numberOfLines={1} style={{ flex: 1, fontWeight: '700' }}>
            {pane.source}
          </Text>
        </View>
        <View>
          <Text numberOfLines={1} adjustsFontSizeToFit style={styles.value}>
            {pane.value}
          </Text>
          <Text variant="small" numberOfLines={1} style={{ color: colors.text }}>
            {pane.label}
          </Text>
        </View>
        <View style={{ minHeight: 36 }}>
          {pane.details.map((detail) => (
            <Text key={detail} variant="small" numberOfLines={1} style={{ lineHeight: 18 }}>
              {detail}
            </Text>
          ))}
        </View>
      </Springy>
    </Rise>
  );
}

/** Who listens, side by side and each with its own source. */
export function AudiencePanes({
  spotify,
  spotifyLoading,
  youtube,
  youtubeLoading,
  others,
  onOpen,
}: {
  spotify: AudiencePane | null;
  spotifyLoading: boolean;
  youtube: AudiencePane | null;
  youtubeLoading: boolean;
  /** The numbers of smaller sources, in one line. */
  others: string;
  onOpen: (url: string) => void;
}) {
  const slots = [
    [spotify, spotifyLoading, 'spotify'],
    [youtube, youtubeLoading, 'youtube'],
  ] as const;
  const shown = slots.filter(([pane, loading]) => pane || loading);
  if (shown.length === 0 && !others) return null;
  return (
    <View style={{ paddingHorizontal: pageGutter, marginTop: spacing.lg, gap: spacing.sm }}>
      {shown.length > 0 ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          {shown.map(([pane, , key]) =>
            pane ? (
              <Pane key={key} pane={pane} onOpen={onOpen} />
            ) : (
              <View key={key} style={styles.slot}>
                <SkeletonBlock height={PANE_HEIGHT} radius={24} />
              </View>
            )
          )}
        </View>
      ) : null}
      {others ? (
        <Text variant="small" style={{ lineHeight: 18 }}>
          {others}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { flex: 1, minHeight: PANE_HEIGHT },
  pane: {
    flex: 1,
    justifyContent: 'space-between',
    padding: spacing.md,
    borderRadius: 24,
    backgroundColor: colors.glass,
  },
  source: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  value: { fontSize: 36, lineHeight: 42, fontWeight: '900', letterSpacing: -1.4 },
});
