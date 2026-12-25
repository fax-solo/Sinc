import { useMemo, useState, type ComponentProps } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { colors, radii, spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import {
  getBackupStorageAccess,
  requestBackupStorageAccess,
  saveBackupToDevice,
  saveBackupWithPicker,
  useBackupStore,
} from '../../services/backup/backupService';
import { usePersonalizationStore } from '../../services/local/personalizationStore';
import type { RootStackParamList } from '../../app/navigation/types';
import { ProfileQuickSheet } from '../components/ProfileQuickSheet';
import { ConfirmDialog, toast } from '../components/Overlays';
import {
  buildAchievementInput,
  computeListeningStreak,
  evaluateAchievements,
  type AchievementIcon,
  type AchievementProgress,
} from '../../features/profile/achievements';
import {
  buildJourneySummary,
  buildListeningTrend,
  buildProfileStats,
  describeIdentity,
  describeListeningTrend,
  formatListeningTime,
  type ListeningTrendBucket,
  type ProfileStatIcon,
} from '../../features/profile/profilePresentation';

const ACHIEVEMENT_ICONS: Record<AchievementIcon, ComponentProps<typeof Ionicons>['name']> = {
  note: 'musical-note-outline',
  flame: 'flame-outline',
  time: 'time-outline',
  headset: 'headset-outline',
  heart: 'heart-outline',
  list: 'list-outline',
  compass: 'compass-outline',
  albums: 'albums-outline',
  trophy: 'trophy-outline',
};

const STAT_ICONS: Record<ProfileStatIcon, ComponentProps<typeof Ionicons>['name']> = {
  headset: 'headset-outline',
  play: 'play-outline',
  heart: 'heart-outline',
};

export function ProfileScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();

  const username = useProfileStore((state) => state.username);
  const displayName = useProfileStore((state) => state.displayName);
  const bio = useProfileStore((state) => state.bio);
  const accentColor = useProfileStore((state) => state.accentColor);

  const favorites = useLibraryStore((state) => state.favoriteTracks);
  const playlists = useLibraryStore((state) => state.playlists);
  const recentlyPlayed = useLibraryStore((state) => state.recentlyPlayed);
  const playStats = useLibraryStore((state) => state.playStats);
  const artistPlayStats = useLibraryStore((state) => state.artistPlayStats);
  const downloads = useDownloadsStore((state) => state.downloads);
  const lastBackupTime = useBackupStore((state) => state.lastBackupTime);
  const isSavingBackup = useBackupStore((state) => state.isSaving);

  const [sheetVisible, setSheetVisible] = useState(false);
  const [achievementsVisible, setAchievementsVisible] = useState(false);
  const [backupPermissionVisible, setBackupPermissionVisible] = useState(false);

  const completedDownloads = useMemo(
    () => downloads.filter((d) => d.phase === 'completed' && (d.localUri || d.publishedName)),
    [downloads]
  );

  const events = usePersonalizationStore((state) => state.events);

  // All-time real listening data. Nothing is estimated: minutes come from
  // recorded playback durations and plays from recorded events/play counts.
  const insights = useMemo(() => {
    void events;
    void playStats;
    return usePersonalizationStore.getState().getInsights('all');
  }, [events, playStats]);

  const identity = useMemo(
    () => describeIdentity({ username, displayName }),
    [username, displayName]
  );

  const stats = useMemo(
    () => buildProfileStats({ insights, likedCount: favorites.length }),
    [insights, favorites.length]
  );

  const journey = useMemo(() => buildJourneySummary(insights), [insights]);
  const listeningTrend = useMemo(() => buildListeningTrend(events), [events]);
  const streak = useMemo(() => computeListeningStreak(events), [events]);

  const achievementProgress = useMemo(() => {
    const input = buildAchievementInput({
      insights,
      events,
      playStats,
      artistPlayStats,
      favoriteCount: favorites.length,
      playlistCount: playlists.length,
    });
    return evaluateAchievements(input);
  }, [insights, events, playStats, artistPlayStats, favorites.length, playlists.length]);

  const earnedAchievements = useMemo(
    () => achievementProgress.filter((achievement) => achievement.earned),
    [achievementProgress]
  );

  const accent = accentColor || colors.accent;

  const saveWithPicker = async () => {
    const res = await saveBackupWithPicker();
    if (res.success) {
      toast('Backup saved to the selected file', 'success');
      return;
    }
    if (!res.cancelled) {
      toast('Could not save the backup file. Please try again.', 'error');
    }
  };

  const saveDirect = async () => {
    const res = await saveBackupToDevice();
    if (res.success) {
      toast('Library & profile backed up to Music/Sinc', 'success');
      return;
    }
    if (res.errorCode === 'STORAGE_PERMISSION_REQUIRED') {
      await saveWithPicker();
      return;
    }
    toast('Could not save backup. Check storage access and try again.', 'error');
  };

  const handleManualBackup = async () => {
    try {
      const access = await getBackupStorageAccess();
      if (access && !access.granted) {
        setBackupPermissionVisible(true);
        return;
      }
      await saveDirect();
    } catch {
      toast('Could not save backup. Check storage access and try again.', 'error');
    }
  };

  const handleAllowBackupAccess = async () => {
    setBackupPermissionVisible(false);
    try {
      const granted = await requestBackupStorageAccess();
      if (granted) {
        await saveDirect();
      } else {
        await saveWithPicker();
      }
    } catch {
      toast('Could not save backup. Check storage access and try again.', 'error');
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background, overflow: 'hidden' }}>
      <ProfileBackdrop />

      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: spacing.md,
          }}
        >
          <Pressable
            onPress={() => navigation.goBack()}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Go back"
            style={({ pressed }) => ({
              width: 38,
              height: 38,
              borderRadius: 19,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Ionicons name="chevron-back" size={19} color={colors.text} />
          </Pressable>
          <Pressable
            onPress={() => setSheetVisible(true)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Open settings menu"
            style={({ pressed }) => ({
              width: 38,
              height: 38,
              borderRadius: 19,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Ionicons name="settings-outline" size={18} color={colors.text} />
          </Pressable>
        </View>

        {/* Identity */}
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md }}>
          <Pressable
            onPress={() => navigation.navigate('EditProfile')}
            accessibilityRole="button"
            accessibilityLabel="Edit profile picture"
            style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
          >
            <ProfileAvatar size={78} borderWidth={2} borderColor={accent}>
              <View
                style={{
                  position: 'absolute',
                  bottom: 0,
                  right: 0,
                  width: 24,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: accent,
                  borderWidth: 2,
                  borderColor: colors.background,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Ionicons name="pencil" size={11} color={colors.onAccent} />
              </View>
            </ProfileAvatar>
          </Pressable>

          <View style={{ flex: 1, minWidth: 0, marginLeft: spacing.md }}>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ fontSize: 22, fontWeight: '800', color: colors.text, letterSpacing: -0.3 }}
            >
              {identity.title}
            </Text>
            {identity.handle ? (
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{ fontSize: 13, fontWeight: '600', color: colors.accent, marginTop: 2 }}
              >
                {identity.handle}
              </Text>
            ) : (
              <Pressable
                onPress={() => navigation.navigate('EditProfile')}
                accessibilityRole="button"
                accessibilityLabel="Create a username"
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                  marginTop: 3,
                  opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.accent }}>
                  Create a username
                </Text>
                <Ionicons name="arrow-forward" size={12} color={colors.accent} />
              </Pressable>
            )}
            {bio.trim() ? (
              <Text
                numberOfLines={2}
                ellipsizeMode="tail"
                style={{ fontSize: 13, lineHeight: 18, color: colors.textMuted, marginTop: 4 }}
              >
                {bio}
              </Text>
            ) : null}
          </View>
        </View>

        <Pressable
          onPress={() => navigation.navigate('EditProfile')}
          accessibilityRole="button"
          accessibilityLabel="Edit profile"
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: spacing.xs,
            alignSelf: 'flex-start',
            paddingHorizontal: spacing.md,
            height: 34,
            borderRadius: radii.full,
            backgroundColor: colors.card,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            marginBottom: spacing.lg,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="create-outline" size={14} color={colors.text} />
          <Text style={{ fontSize: 12, fontWeight: '700', color: colors.text }}>Edit profile</Text>
        </Pressable>

        {/* Listening stats */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: colors.card,
            borderRadius: radii.lg,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            paddingVertical: spacing.md,
            marginBottom: spacing.md,
          }}
        >
          {stats.map((stat, index) => (
            <View key={stat.key} style={{ flexDirection: 'row', flex: 1 }}>
              {index > 0 ? (
                <View style={{ width: 1, backgroundColor: colors.borderSoft, marginVertical: 4 }} />
              ) : null}
              <View
                accessible
                accessibilityLabel={stat.accessibilityLabel}
                style={{ flex: 1, alignItems: 'center', paddingHorizontal: spacing.xxs }}
              >
                <Ionicons
                  name={STAT_ICONS[stat.icon]}
                  size={15}
                  color={colors.textMuted}
                  style={{ marginBottom: 4 }}
                />
                <Text
                  numberOfLines={1}
                  style={{ fontSize: 19, fontWeight: '800', color: colors.text }}
                >
                  {stat.value}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{ fontSize: 11, fontWeight: '500', color: colors.textMuted, marginTop: 2 }}
                >
                  {stat.label}
                </Text>
              </View>
            </View>
          ))}
        </View>

        {insights.playCount > 0 && insights.totalMinutes === 0 ? (
          <Text
            style={{
              fontSize: 11,
              color: colors.textMuted,
              marginTop: -spacing.xs,
              marginBottom: spacing.md,
            }}
          >
            Listening time isn’t tracked for plays recorded before duration tracking.
          </Text>
        ) : null}

        {/* Real listening streak (only when recorded) */}
        {streak.currentStreakDays > 0 ? (
          <Pressable
            onPress={() => setAchievementsVisible(true)}
            accessibilityRole="button"
            accessibilityLabel={`${streak.currentStreakDays} day listening streak, view achievements`}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: colors.card,
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              padding: spacing.md,
              marginBottom: spacing.xl,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: radii.md,
                backgroundColor: colors.accentSoft,
                alignItems: 'center',
                justifyContent: 'center',
                marginRight: spacing.sm,
              }}
            >
              <Ionicons name="flame" size={20} color={colors.accent} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>
                {streak.currentStreakDays}-Day Streak
              </Text>
              <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 1 }}>
                Consecutive days with music.
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </Pressable>
        ) : (
          <View style={{ height: spacing.md }} />
        )}

        {/* Music Journey */}
        <SectionHeader
          title="Your Journey"
          actionLabel={journey.hasData ? 'History' : undefined}
          onAction={journey.hasData ? () => navigation.navigate('RecentlyPlayed') : undefined}
        />
        <Pressable
          onPress={() =>
            journey.hasData
              ? navigation.navigate('RecentlyPlayed')
              : navigation.navigate('Main', { screen: 'Home' })
          }
          accessibilityRole="button"
          accessibilityLabel={
            journey.hasData ? 'Open listening history' : 'Browse music to start your journey'
          }
          style={({ pressed }) => ({
            backgroundColor: colors.card,
            borderRadius: radii.lg,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            padding: spacing.md,
            marginBottom: spacing.xl,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          {journey.hasData ? (
            <>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'flex-end',
                  justifyContent: 'space-between',
                  marginBottom: spacing.sm,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, paddingRight: spacing.md }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <Ionicons
                      name={
                        listeningTrend.trendPercent !== null && listeningTrend.trendPercent < 0
                          ? 'trending-down'
                          : 'trending-up'
                      }
                      size={16}
                      color={colors.accent}
                    />
                    <Text style={{ fontSize: 20, fontWeight: '800', color: colors.text }}>
                      {listeningTrend.trendPercent !== null
                        ? `${listeningTrend.trendPercent > 0 ? '+' : ''}${
                            listeningTrend.trendPercent
                          }%`
                        : formatListeningTime(insights.totalMinutes)}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={2}
                    style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}
                  >
                    {describeListeningTrend(listeningTrend)}
                  </Text>
                </View>
                <ListeningSparkline buckets={listeningTrend.buckets} />
              </View>

              <View
                style={{
                  height: 1,
                  backgroundColor: colors.borderSoft,
                  marginVertical: spacing.sm,
                }}
              />

              <View style={{ flexDirection: 'row' }}>
                <JourneyMetric
                  icon="mic-outline"
                  label="Top artist"
                  value={journey.topArtist ?? '–'}
                />
                <JourneyMetric
                  icon="disc-outline"
                  label="Top genre"
                  value={journey.topGenre ?? '–'}
                />
                <JourneyMetric
                  icon="checkmark-done-outline"
                  label="Completion"
                  value={journey.completionLabel ?? '–'}
                />
              </View>
            </>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: radii.md,
                  backgroundColor: colors.input,
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginRight: spacing.sm,
                }}
              >
                <Ionicons name="stats-chart" size={20} color={colors.textMuted} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>
                  Your journey starts with the first play
                </Text>
                <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
                  Listening time, genres and artists appear here as you listen.
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </View>
          )}
        </Pressable>

        {/* Achievements */}
        <SectionHeader
          title="Achievements"
          actionLabel="See all"
          onAction={() => setAchievementsVisible(true)}
        />
        <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.xl }}>
          {earnedAchievements.length > 0 ? (
            earnedAchievements
              .slice(0, 3)
              .map((achievement) => (
                <AchievementCard key={achievement.id} achievement={achievement} />
              ))
          ) : (
            <View
              style={{
                flex: 1,
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.borderSoft,
                padding: spacing.md,
              }}
            >
              <View
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  backgroundColor: colors.input,
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginRight: spacing.sm,
                }}
              >
                <Ionicons name="trophy-outline" size={18} color={colors.textMuted} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: colors.text }}>
                  No achievements yet
                </Text>
                <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 1 }}>
                  Keep listening to unlock them.
                </Text>
              </View>
            </View>
          )}
        </View>

        {/* Collection shortcuts */}
        <View
          style={{
            backgroundColor: colors.card,
            borderRadius: radii.lg,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            overflow: 'hidden',
            marginBottom: spacing.xl,
          }}
        >
          <MenuRow
            icon="list-outline"
            title="My Playlists"
            detail={`${playlists.length}`}
            onPress={() =>
              navigation.navigate('Main', {
                screen: 'Library',
                params: { category: 'Playlists' },
              })
            }
          />
          <MenuDivider />
          <MenuRow
            icon="download-outline"
            title="Downloads"
            detail={`${completedDownloads.length}`}
            onPress={() => navigation.navigate('Downloads')}
          />
          <MenuDivider />
          <MenuRow
            icon="heart-outline"
            title="Liked Songs"
            detail={`${favorites.length}`}
            onPress={() =>
              navigation.navigate('Main', {
                screen: 'Library',
                params: { category: 'Liked' },
              })
            }
          />
          <MenuDivider />
          <MenuRow
            icon="time-outline"
            title="Listening History"
            detail={recentlyPlayed.length > 0 ? `${recentlyPlayed.length}` : undefined}
            onPress={() => navigation.navigate('RecentlyPlayed')}
          />
        </View>

        {/* Device backup */}
        <Pressable
          onPress={handleManualBackup}
          accessibilityRole="button"
          accessibilityLabel="Back up library and profile to device storage"
          style={({ pressed }) => ({
            backgroundColor: colors.surface,
            borderRadius: radii.md,
            borderWidth: 1,
            borderColor: colors.borderSoft,
            padding: spacing.md,
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="shield-checkmark" size={22} color={colors.accent} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>
              Device Storage Protected
            </Text>
            <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
              {isSavingBackup
                ? 'Backing up now…'
                : lastBackupTime
                  ? 'Saved to Music/Sinc · Survives reinstalls'
                  : 'Auto-saves profile & downloads to phone storage'}
            </Text>
          </View>
          <Ionicons name="sync-outline" size={16} color={colors.accent} />
        </Pressable>
      </ScrollView>

      <ProfileQuickSheet visible={sheetVisible} onClose={() => setSheetVisible(false)} />

      <AchievementsSheet
        visible={achievementsVisible}
        onClose={() => setAchievementsVisible(false)}
        achievements={achievementProgress}
      />

      <ConfirmDialog
        visible={backupPermissionVisible}
        title="Allow Sinc storage access?"
        message="Sinc needs All files access to save backups in Music/Sinc. If you prefer not to allow it, you can still save a backup manually with the system file picker."
        confirmLabel="Allow access"
        cancelLabel="Not now"
        onConfirm={() => void handleAllowBackupAccess()}
        onCancel={() => setBackupPermissionVisible(false)}
      />
    </View>
  );
}

/**
 * Neon green profile backdrop: soft glowing rings plus a subtle radial tint
 * behind the identity area so the profile reads as a vivid dashboard instead
 * of a flat dark sheet. Purely decorative, behind all content.
 */
function ProfileBackdrop() {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
      {/* Soft neon tint across the whole backdrop. */}
      <View style={[StyleSheet.absoluteFillObject, { backgroundColor: 'rgba(30, 215, 96, 0.03)' }]} />
      {[220, 340, 460].map((size) => (
        <View
          key={size}
          style={{
            position: 'absolute',
            top: -size / 2.5,
            right: -size / 2.5,
            width: size,
            height: size,
            borderRadius: size / 2,
            borderWidth: 1,
            borderColor: 'rgba(30, 215, 96, 0.14)',
            backgroundColor: 'rgba(30, 215, 96, 0.04)',
          }}
        />
      ))}
    </View>
  );
}

function ListeningSparkline({ buckets }: { buckets: ListeningTrendBucket[] }) {
  const max = Math.max(...buckets.map((bucket) => bucket.minutes), 1);
  return (
    <View
      accessible
      accessibilityLabel="Weekly listening activity"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: 3,
        height: 40,
        width: 92,
      }}
    >
      {buckets.map((bucket, index) => (
        <View
          key={bucket.weekStartMs}
          style={{
            flex: 1,
            height: Math.max(4, Math.round((bucket.minutes / max) * 36)),
            borderRadius: 2,
            backgroundColor:
              index === buckets.length - 1 ? colors.accent : 'rgba(30, 215, 96, 0.32)',
          }}
        />
      ))}
    </View>
  );
}

function SectionHeader({
  title,
  actionLabel,
  onAction,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: spacing.sm,
      }}
    >
      <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text }}>{title}</Text>
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`${actionLabel} ${title.toLowerCase()}`}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={{ fontSize: 13, fontWeight: '600', color: colors.accent }}>
            {actionLabel}
          </Text>
          <Ionicons name="chevron-forward" size={13} color={colors.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}

function JourneyMetric({
  icon,
  label,
  value,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  value: string;
}) {
  return (
    <View style={{ flex: 1, minWidth: 0, paddingRight: spacing.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Ionicons name={icon} size={12} color={colors.textMuted} />
        <Text style={{ fontSize: 10, fontWeight: '600', color: colors.textMuted }}>{label}</Text>
      </View>
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={{ fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 2 }}
      >
        {value}
      </Text>
    </View>
  );
}

function AchievementCard({ achievement }: { achievement: AchievementProgress }) {
  return (
    <View
      accessible
      accessibilityLabel={`Achievement: ${achievement.title}`}
      style={{
        flex: 1,
        minWidth: 0,
        alignItems: 'center',
        backgroundColor: colors.card,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.borderSoft,
        paddingVertical: spacing.md,
        paddingHorizontal: spacing.xs,
      }}
    >
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: 17,
          backgroundColor: colors.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 6,
        }}
      >
        <Ionicons name={ACHIEVEMENT_ICONS[achievement.icon]} size={17} color={colors.accent} />
      </View>
      <Text
        numberOfLines={1}
        style={{ fontSize: 12, fontWeight: '700', color: colors.text, textAlign: 'center' }}
      >
        {achievement.title}
      </Text>
      <Text
        numberOfLines={1}
        style={{ fontSize: 10, color: colors.textMuted, marginTop: 1, textAlign: 'center' }}
      >
        {achievement.description}
      </Text>
    </View>
  );
}

function AchievementsSheet({
  visible,
  onClose,
  achievements,
}: {
  visible: boolean;
  onClose: () => void;
  achievements: AchievementProgress[];
}) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const earned = achievements.filter((achievement) => achievement.earned).length;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' }}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close achievements" />
        <View
          style={{
            backgroundColor: colors.backgroundRaised,
            borderTopLeftRadius: radii.xxl,
            borderTopRightRadius: radii.xxl,
            paddingTop: spacing.md,
            paddingHorizontal: spacing.lg,
            paddingBottom: insets.bottom + spacing.xl,
            maxHeight: height * 0.82,
            flexShrink: 1,
          }}
        >
          <View
            style={{
              width: 36,
              height: 4,
              borderRadius: 2,
              backgroundColor: colors.border,
              alignSelf: 'center',
              marginBottom: spacing.md,
            }}
          />
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: spacing.xs,
            }}
          >
            <Text style={{ fontSize: 20, fontWeight: '800', color: colors.text }}>
              Achievements
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </Pressable>
          </View>
          <Text style={{ fontSize: 12, color: colors.textMuted, marginBottom: spacing.md }}>
            {earned} of {achievements.length} earned · based on your on-device listening
          </Text>

          <ScrollView
            style={{ flexGrow: 0, flexShrink: 1 }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: spacing.xs }}
          >
            <View style={{ gap: spacing.sm }}>
              {achievements.map((achievement) => (
                <View
                  key={achievement.id}
                  accessible
                  accessibilityLabel={`${achievement.title}: ${
                    achievement.earned
                      ? 'earned'
                      : `${Math.min(achievement.progress, achievement.target)} of ${achievement.target}`
                  }`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: colors.card,
                    borderRadius: radii.md,
                    borderWidth: 1,
                    borderColor: achievement.earned ? `${colors.accent}44` : colors.borderSoft,
                    padding: spacing.sm,
                  }}
                >
                  <View
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 19,
                      backgroundColor: achievement.earned ? colors.accentSoft : colors.input,
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginRight: spacing.sm,
                    }}
                  >
                    <Ionicons
                      name={ACHIEVEMENT_ICONS[achievement.icon]}
                      size={18}
                      color={achievement.earned ? colors.accent : colors.textMuted}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: spacing.xs,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{ flex: 1, fontSize: 14, fontWeight: '700', color: colors.text }}
                      >
                        {achievement.title}
                      </Text>
                      <Text style={{ fontSize: 10, fontWeight: '700', color: colors.textMuted }}>
                        {achievement.earned
                          ? 'EARNED'
                          : `${Math.min(achievement.progress, achievement.target)}/${achievement.target}`}
                      </Text>
                    </View>
                    <Text
                      numberOfLines={1}
                      style={{ fontSize: 11, color: colors.textMuted, marginTop: 1 }}
                    >
                      {achievement.description}
                    </Text>
                    <View
                      style={{
                        height: 3,
                        borderRadius: 2,
                        backgroundColor: colors.input,
                        marginTop: 5,
                        overflow: 'hidden',
                      }}
                    >
                      <View
                        style={{
                          width: `${Math.round(achievement.ratio * 100)}%`,
                          height: '100%',
                          borderRadius: 2,
                          backgroundColor: achievement.earned
                            ? colors.accent
                            : colors.textSecondary,
                        }}
                      />
                    </View>
                  </View>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function MenuDivider() {
  return (
    <View
      style={{
        height: 1,
        backgroundColor: colors.borderSoft,
        marginLeft: spacing.md + 36 + spacing.md,
      }}
    />
  );
}

function MenuRow({
  icon,
  title,
  detail,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  detail?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}${detail ? `, ${detail}` : ''}`}
      style={({ pressed }) => ({
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: spacing.md,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      <View
        style={{
          width: 36,
          height: 36,
          borderRadius: 18,
          backgroundColor: colors.input,
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: spacing.md,
        }}
      >
        <Ionicons name={icon} size={18} color={colors.textSecondary} />
      </View>
      <Text
        numberOfLines={1}
        style={{ flex: 1, fontSize: 15, fontWeight: '600', color: colors.text }}
      >
        {title}
      </Text>
      {detail ? (
        <Text
          numberOfLines={1}
          style={{ fontSize: 13, color: colors.textMuted, marginRight: spacing.xs }}
        >
          {detail}
        </Text>
      ) : null}
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}
