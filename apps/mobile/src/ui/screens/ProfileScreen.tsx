import { useMemo, useState, type ComponentProps } from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Text } from '../components/Text';
import { GlassButton } from '../components/Buttons';
import { Rise, Springy } from '../components/Motion';
import { PillButton } from '../components/Rows';
import { SectionHeader } from '../components/Screen';
import { SettingsGroup, SettingsPage, SettingsRow } from '../components/Settings';
import { colors, spacing } from '../theme';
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
import { BottomSheet, ConfirmDialog, toast } from '../components/Overlays';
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

const STAT_COLORS = ['#3DD9F5', '#1ED760', '#B27BFF'] as const;

export function ProfileScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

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

  // Earned ones first, then the ones closest to being earned.
  const shownAchievements = useMemo(
    () =>
      [
        ...earnedAchievements,
        ...achievementProgress
          .filter((achievement) => !achievement.earned)
          .sort((a, b) => b.ratio - a.ratio),
      ].slice(0, 3),
    [achievementProgress, earnedAchievements]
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

  const openLibrary = (category: 'Playlists' | 'Liked') =>
    navigation.navigate('Main', { screen: 'Library', params: { category } });

  return (
    <SettingsPage
      title={identity.title}
      subtitle={identity.handle ?? undefined}
      onBack={() => navigation.goBack()}
      right={
        <GlassButton
          icon="settings-outline"
          label="Open settings menu"
          onPress={() => setSheetVisible(true)}
        />
      }
    >
      <SettingsGroup plain>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.lg }}>
          <Springy onPress={() => navigation.navigate('EditProfile')} label="Edit profile picture">
            <ProfileAvatar size={104} borderWidth={3} borderColor={accent} />
          </Springy>
          <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start', gap: spacing.sm }}>
            <Text variant="body" color="textSecondary" numberOfLines={3}>
              {bio.trim() || 'Your music, your numbers, all on this device.'}
            </Text>
            <PillButton
              label={identity.handle ? 'Edit profile' : 'Create a username'}
              onPress={() => navigation.navigate('EditProfile')}
            />
          </View>
        </View>
      </SettingsGroup>

      <SettingsGroup
        plain
        order={1}
        note={
          insights.playCount > 0 && insights.totalMinutes === 0
            ? 'Listening time isn’t tracked for plays recorded before duration tracking.'
            : undefined
        }
      >
        <View style={{ flexDirection: 'row', gap: spacing.xs }}>
          {stats.map((stat, index) => (
            <View
              key={stat.key}
              accessible
              accessibilityLabel={stat.accessibilityLabel}
              style={{
                flex: 1,
                paddingVertical: spacing.md,
                paddingHorizontal: spacing.sm,
                borderRadius: 22,
                backgroundColor: colors.glass,
              }}
            >
              <Ionicons name={STAT_ICONS[stat.icon]} size={20} color={STAT_COLORS[index % 3]} />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  marginTop: spacing.sm,
                  fontSize: 25,
                  lineHeight: 30,
                  fontWeight: '900',
                  letterSpacing: -0.8,
                }}
              >
                {stat.value}
              </Text>
              <Text variant="small" numberOfLines={1}>
                {stat.label}
              </Text>
            </View>
          ))}
        </View>
        {streak.currentStreakDays > 0 ? (
          <Springy
            onPress={() => setAchievementsVisible(true)}
            label={`${streak.currentStreakDays} day listening streak, view achievements`}
            give={0.97}
            outerStyle={{ marginTop: spacing.xs }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              padding: spacing.md,
              borderRadius: 22,
              backgroundColor: 'rgba(255, 139, 66, 0.16)',
            }}
          >
            <Ionicons name="flame" size={34} color="#FF8B42" />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text
                style={{ fontSize: 20, lineHeight: 25, fontWeight: '900', letterSpacing: -0.5 }}
              >
                {streak.currentStreakDays} {streak.currentStreakDays === 1 ? 'day' : 'days'} in a
                row
              </Text>
              <Text variant="small">Play something tomorrow to keep it going.</Text>
            </View>
          </Springy>
        ) : null}
      </SettingsGroup>

      <Rise delay={180} style={{ marginBottom: 32 }}>
        <SectionHeader
          title="Your journey"
          actionLabel={journey.hasData ? 'History' : undefined}
          onAction={() => navigation.navigate('RecentlyPlayed')}
        />
        <Springy
          onPress={() =>
            journey.hasData
              ? navigation.navigate('RecentlyPlayed')
              : navigation.navigate('Main', { screen: 'Home' })
          }
          label={journey.hasData ? 'Open listening history' : 'Browse music to start your journey'}
          give={0.98}
          style={{ padding: spacing.lg, borderRadius: 24, backgroundColor: colors.glass }}
        >
          {journey.hasData ? (
            <>
              <Text
                style={{ fontSize: 34, lineHeight: 40, fontWeight: '900', letterSpacing: -1.1 }}
              >
                {listeningTrend.trendPercent !== null
                  ? `${listeningTrend.trendPercent > 0 ? '+' : ''}${listeningTrend.trendPercent}%`
                  : formatListeningTime(insights.totalMinutes)}
              </Text>
              <Text variant="body" color="textSecondary">
                {describeListeningTrend(listeningTrend)}
              </Text>
              <ListeningSparkline buckets={listeningTrend.buckets} />
              <View style={{ gap: spacing.sm }}>
                <JourneyFact label="Top artist" value={journey.topArtist} />
                <JourneyFact label="Top genre" value={journey.topGenre} />
                <JourneyFact label="Songs" value={journey.completionLabel} />
              </View>
            </>
          ) : (
            <>
              <Text
                style={{ fontSize: 20, lineHeight: 25, fontWeight: '900', letterSpacing: -0.5 }}
              >
                It starts with the first play
              </Text>
              <Text variant="body" color="textSecondary" style={{ marginTop: 4 }}>
                Your listening time, genres and artists show up here as you go.
              </Text>
            </>
          )}
        </Springy>
      </Rise>

      <Rise delay={240} style={{ marginBottom: 32 }}>
        <SectionHeader
          title="Achievements"
          subtitle={`${earnedAchievements.length} of ${achievementProgress.length} earned`}
          actionLabel="See all"
          onAction={() => setAchievementsVisible(true)}
        />
        <View style={{ flexDirection: 'row', gap: spacing.xs }}>
          {shownAchievements.map((achievement) => (
            <AchievementBadge
              key={achievement.id}
              achievement={achievement}
              onPress={() => setAchievementsVisible(true)}
            />
          ))}
        </View>
      </Rise>

      <SettingsGroup title="Your collection" order={5}>
        <SettingsRow
          icon="list-outline"
          title="Playlists"
          value={`${playlists.length}`}
          onPress={() => openLibrary('Playlists')}
        />
        <SettingsRow
          icon="heart-outline"
          title="Liked songs"
          value={`${favorites.length}`}
          onPress={() => openLibrary('Liked')}
        />
        <SettingsRow
          icon="download-outline"
          title="Downloads"
          value={`${completedDownloads.length}`}
          onPress={() => navigation.navigate('Downloads')}
        />
        <SettingsRow
          icon="time-outline"
          title="Listening history"
          value={recentlyPlayed.length > 0 ? `${recentlyPlayed.length}` : undefined}
          onPress={() => navigation.navigate('RecentlyPlayed')}
        />
      </SettingsGroup>

      <SettingsGroup order={5}>
        <SettingsRow
          icon="shield-checkmark"
          tone="accent"
          title={isSavingBackup ? 'Backing up now…' : 'Back up to this phone'}
          detail={
            lastBackupTime
              ? 'Saved to Music/Sinc, survives reinstalling'
              : 'Your profile and downloads, in phone storage'
          }
          label="Back up library and profile to device storage"
          onPress={() => void handleManualBackup()}
        />
      </SettingsGroup>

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
    </SettingsPage>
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
        gap: 5,
        height: 72,
        marginVertical: spacing.lg,
      }}
    >
      {buckets.map((bucket, index) => (
        <View
          key={bucket.weekStartMs}
          style={{
            flex: 1,
            height: Math.max(8, Math.round((bucket.minutes / max) * 72)),
            borderRadius: 7,
            backgroundColor: index === buckets.length - 1 ? colors.accent : 'rgba(30,215,96,0.3)',
          }}
        />
      ))}
    </View>
  );
}

function JourneyFact({ label, value }: { label: string; value?: string | null }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md }}>
      <Text variant="body" color="textSecondary">
        {label}
      </Text>
      <Text variant="bodyStrong" numberOfLines={1} style={{ flex: 1, textAlign: 'right' }}>
        {value ?? 'Not enough plays yet'}
      </Text>
    </View>
  );
}

function achievementCount(achievement: AchievementProgress): string {
  return `${Math.min(achievement.progress, achievement.target)} of ${achievement.target}`;
}

/** Earned ones are lit like a record label, the rest wait in the dark. */
function AchievementMark({
  achievement,
  size,
}: {
  achievement: AchievementProgress;
  size: number;
}) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: achievement.earned ? colors.accent : colors.glassStrong,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Ionicons
        name={ACHIEVEMENT_ICONS[achievement.icon]}
        size={Math.round(size * 0.48)}
        color={achievement.earned ? colors.onAccent : colors.textMuted}
      />
    </View>
  );
}

function AchievementBadge({
  achievement,
  onPress,
}: {
  achievement: AchievementProgress;
  onPress: () => void;
}) {
  return (
    <Springy
      onPress={onPress}
      label={`Achievement: ${achievement.title}, ${
        achievement.earned ? 'earned' : achievementCount(achievement)
      }`}
      outerStyle={{ flex: 1, minWidth: 0 }}
      style={{
        alignItems: 'center',
        gap: spacing.xs,
        paddingVertical: spacing.md,
        paddingHorizontal: spacing.xs,
        borderRadius: 22,
        backgroundColor: colors.glass,
      }}
    >
      <AchievementMark achievement={achievement} size={54} />
      <View>
        <Text variant="bodyStrong" align="center" numberOfLines={1}>
          {achievement.title}
        </Text>
        <Text variant="caption" align="center" numberOfLines={1}>
          {achievement.earned ? 'Earned' : achievementCount(achievement)}
        </Text>
      </View>
    </Springy>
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
  const earned = achievements.filter((achievement) => achievement.earned).length;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title="Achievements"
      subtitle={`${earned} of ${achievements.length} earned, from what you play on this device`}
      scroll
    >
      <View style={{ paddingHorizontal: spacing.lg, gap: spacing.xs }}>
        {achievements.map((achievement) => (
          <View
            key={achievement.id}
            accessible
            accessibilityLabel={`${achievement.title}: ${
              achievement.earned ? 'earned' : achievementCount(achievement)
            }`}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              padding: spacing.sm,
              paddingRight: spacing.md,
              borderRadius: 22,
              backgroundColor: achievement.earned ? colors.accentSoft : colors.glass,
            }}
          >
            <AchievementMark achievement={achievement} size={48} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                <Text variant="bodyLarge" numberOfLines={1} style={{ flex: 1, fontWeight: '800' }}>
                  {achievement.title}
                </Text>
                <Text
                  variant="caption"
                  style={
                    achievement.earned
                      ? { color: colors.accentBright, fontWeight: '700' }
                      : undefined
                  }
                >
                  {achievement.earned ? 'Earned' : achievementCount(achievement)}
                </Text>
              </View>
              <Text variant="small">{achievement.description}</Text>
              {achievement.earned ? null : (
                <View
                  style={{
                    height: 5,
                    borderRadius: 3,
                    marginTop: 7,
                    overflow: 'hidden',
                    backgroundColor: colors.glassStrong,
                  }}
                >
                  <View
                    style={{
                      width: `${Math.round(achievement.ratio * 100)}%`,
                      height: '100%',
                      borderRadius: 3,
                      backgroundColor: colors.accent,
                    }}
                  />
                </View>
              )}
            </View>
          </View>
        ))}
      </View>
    </BottomSheet>
  );
}
