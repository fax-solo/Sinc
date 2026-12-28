import { useState, type ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Springy } from '../components/Motion';
import { PillButton } from '../components/Rows';
import { SectionHeader } from '../components/Screen';
import { Text } from '../components/Text';
import { isLongBiography, type ArtistFactRow, type ArtistStory } from '../screens/artistHubModel';
import { colors, radii, spacing } from '../theme';

export interface ArtistLink {
  label: string;
  url: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  color: string;
}

/** The story, the facts and where else to find the artist. */
export function ArtistAbout({
  story,
  facts,
  links,
  onOpen,
}: {
  story: ArtistStory | null;
  facts: ArtistFactRow[];
  links: ArtistLink[];
  onOpen: (url: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!story && facts.length === 0 && links.length === 0) return null;
  const { url, source } = story ?? {};
  return (
    <View>
      <SectionHeader title="About" />
      <View style={styles.card}>
        {story ? (
          <View style={{ gap: spacing.sm }}>
            <Text numberOfLines={expanded ? undefined : 5} style={styles.story}>
              {story.text}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              {isLongBiography(story.text) ? (
                <PillButton
                  label={expanded ? 'Show less' : 'Read more'}
                  accessibilityLabel={expanded ? 'Show less biography' : 'Read more biography'}
                  onPress={() => setExpanded((open) => !open)}
                />
              ) : null}
              <Text
                variant="small"
                numberOfLines={1}
                onPress={url ? () => onOpen(url) : undefined}
                accessibilityRole={url ? 'link' : undefined}
                style={{ flex: 1, color: colors.textMuted }}
              >
                From {source}
              </Text>
            </View>
          </View>
        ) : null}

        {facts.length > 0 ? (
          <View style={{ gap: spacing.sm }}>
            {facts.map((fact) => (
              <View key={fact.label} accessible style={{ flexDirection: 'row', gap: spacing.md }}>
                <Text style={styles.factLabel}>{fact.label}</Text>
                <Text style={styles.factValue}>{fact.value}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {links.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
            {links.map((link) => (
              <Springy
                key={link.label}
                onPress={() => onOpen(link.url)}
                label={`Open ${link.label}`}
                role="link"
                give={0.92}
                style={styles.link}
              >
                <Ionicons name={link.icon} size={16} color={link.color} />
                <Text variant="small" style={{ color: colors.text, fontWeight: '700' }}>
                  {link.label}
                </Text>
              </Springy>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.xl,
    padding: spacing.lg,
    borderRadius: 24,
    backgroundColor: colors.glass,
  },
  story: { fontSize: 16, lineHeight: 25, color: 'rgba(255,255,255,0.88)' },
  factLabel: { width: 112, fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  factValue: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '700' },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 44,
    paddingHorizontal: 15,
    borderRadius: radii.full,
    backgroundColor: colors.glassStrong,
  },
});
