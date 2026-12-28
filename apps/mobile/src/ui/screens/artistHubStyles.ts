/** Styles for the artist hub screen, kept separate from its logic. */
import { StyleSheet } from 'react-native';
import { colors, pageGutter, radii, spacing } from '../theme';

export const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  topBarStatic: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  playButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.accent,
    minWidth: 124,
    paddingRight: 4,
    height: 56,
    borderRadius: radii.full,
  },
  playLabel: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '800',
    color: colors.onAccent,
  },
  section: {
    marginTop: 36,
    paddingHorizontal: spacing.lg,
  },
  inlineEmpty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
  },
  filterTabsRow: {
    gap: spacing.xs,
    paddingBottom: spacing.md,
    paddingHorizontal: pageGutter,
  },
  moreReleases: {
    width: 120,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.lg,
    backgroundColor: colors.glass,
  },
  attribution: {
    marginTop: spacing.xxl,
    paddingHorizontal: spacing.xl,
    textAlign: 'center',
    lineHeight: 16,
  },
});
