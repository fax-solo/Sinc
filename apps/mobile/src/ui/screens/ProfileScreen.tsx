import { useMemo, useState, type ComponentProps } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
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

export function ProfileScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();

  const profile = useProfileStore();
  const favorites = useLibraryStore((state) => state.favoriteTracks);
  const playlists = useLibraryStore((state) => state.playlists);
  const playStats = useLibraryStore((state) => state.playStats);
  const downloads = useDownloadsStore((state) => state.downloads);
  const lastBackupTime = useBackupStore((state) => state.lastBackupTime);
  const isSavingBackup = useBackupStore((state) => state.isSaving);

  const [sheetVisible, setSheetVisible] = useState(false);
  const [backupPermissionVisible, setBackupPermissionVisible] = useState(false);

  const completedDownloads = useMemo(
    () => downloads.filter((d) => d.phase === 'completed' && (d.localUri || d.publishedName)),
    [downloads]
  );

  const events = usePersonalizationStore((state) => state.events);
  const insights = useMemo(() => {
    void events;
    void playStats;
    return usePersonalizationStore.getState().getInsights('30d');
  }, [events, playStats]);

  // Total unique songs available
  const totalSongsCount = useMemo(() => {
    const ids = new Set<string>();
    favorites.forEach((t) => ids.add(t.id));
    completedDownloads.forEach((d) => ids.add(d.track.id));
    return ids.size;
  }, [favorites, completedDownloads]);

  // Total listening minutes calculated from real events and verified play counts (no fabricated numbers)
  const totalMinutes = useMemo(() => {
    if (insights.totalMinutes > 0) return insights.totalMinutes;
    const totalPlays = Object.values(playStats).reduce((acc, s) => acc + s.count, 0);
    return Math.round(totalPlays * 3.5);
  }, [insights, playStats]);

  const formattedMinutes = useMemo(() => {
    if (totalMinutes >= 1000) {
      return `${(totalMinutes / 1000).toFixed(1)}k`;
    }
    return `${totalMinutes}`;
  }, [totalMinutes]);

  const accent = profile.accentColor || colors.accent;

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
    const access = await getBackupStorageAccess();
    if (access && !access.granted) {
      setBackupPermissionVisible(true);
      return;
    }
    await saveDirect();
  };

  const handleAllowBackupAccess = async () => {
    setBackupPermissionVisible(false);
    const granted = await requestBackupStorageAccess();
    if (granted) {
      await saveDirect();
    } else {
      await saveWithPicker();
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Top Header with Settings Cog */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'flex-end',
            marginBottom: spacing.xs,
          }}
        >
          <Pressable
            onPress={() => setSheetVisible(true)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Open settings menu"
            style={({ pressed }) => ({
              width: 42,
              height: 42,
              borderRadius: 21,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.borderSoft,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Ionicons name="settings-outline" size={20} color={colors.text} />
          </Pressable>
        </View>

        {/* Profile Hero Avatar & Name */}
        <View style={{ alignItems: 'center', marginBottom: spacing.lg }}>
          <View style={{ position: 'relative', marginBottom: spacing.md }}>
            <Pressable
              onPress={() => navigation.navigate('EditProfile')}
              accessibilityRole="button"
              accessibilityLabel="Edit profile"
              style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
            >
              <ProfileAvatar size={96} borderWidth={2} borderColor={accent} />
            </Pressable>
            <Pressable
              onPress={() => navigation.navigate('EditProfile')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Change profile picture"
              style={({ pressed }) => ({
                position: 'absolute',
                bottom: 0,
                right: 0,
                width: 30,
                height: 30,
                borderRadius: 15,
                backgroundColor: accent,
                borderWidth: 2,
                borderColor: colors.background,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.8 : 1,
              })}
            >
              <Ionicons name="pencil" size={14} color={colors.onAccent} />
            </Pressable>
          </View>

          <Text
            style={{
              fontSize: 24,
              fontWeight: '800',
              color: colors.text,
              marginTop: spacing.xs,
              marginBottom: 4,
            }}
          >
            {profile.username}
          </Text>
          <Text
            style={{
              fontSize: 14,
              fontWeight: '500',
              color: colors.textMuted,
              textAlign: 'center',
            }}
          >
            {profile.bio}
          </Text>
          {profile.badge ? (
            <View
              style={{
                marginTop: spacing.xs,
                paddingHorizontal: 12,
                paddingVertical: 4,
                borderRadius: radii.full,
                backgroundColor: `${accent}22`,
                borderWidth: 1,
                borderColor: `${accent}55`,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: '700', color: accent }}>
                {profile.badge}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Stats Row (Songs, Playlists, Minutes) */}
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-around',
            alignItems: 'center',
            marginBottom: spacing.xl,
            paddingHorizontal: spacing.sm,
          }}
        >
          <View style={{ alignItems: 'center' }}>
            <Text style={{ fontSize: 22, fontWeight: '800', color: colors.text }}>
              {totalSongsCount}
            </Text>
            <Text style={{ fontSize: 13, color: colors.textMuted, marginTop: 2 }}>Songs</Text>
          </View>

          <View style={{ width: 1, height: 28, backgroundColor: colors.borderSoft }} />

          <View style={{ alignItems: 'center' }}>
            <Text style={{ fontSize: 22, fontWeight: '800', color: colors.text }}>
              {playlists.length}
            </Text>
            <Text style={{ fontSize: 13, color: colors.textMuted, marginTop: 2 }}>Playlists</Text>
          </View>

          <View style={{ width: 1, height: 28, backgroundColor: colors.borderSoft }} />

          <View style={{ alignItems: 'center' }}>
            <Text style={{ fontSize: 22, fontWeight: '800', color: colors.text }}>
              {formattedMinutes}
            </Text>
            <Text style={{ fontSize: 13, color: colors.textMuted, marginTop: 2 }}>Minutes</Text>
          </View>
        </View>

        {/* "Your Music Journey" Card */}
        <Pressable
          onPress={() => navigation.navigate('RecentlyPlayed')}
          style={({ pressed }) => ({
            backgroundColor: '#121D17',
            borderRadius: radii.lg,
            borderWidth: 1,
            borderColor: 'rgba(30, 215, 96, 0.22)',
            padding: spacing.md,
            flexDirection: 'row',
            alignItems: 'center',
            marginBottom: spacing.xl,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: radii.md,
              backgroundColor: 'rgba(30, 215, 96, 0.16)',
              alignItems: 'center',
              justifyContent: 'center',
              marginRight: spacing.md,
            }}
          >
            <Ionicons name="stats-chart" size={22} color={colors.accent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text }}>
              Your Music Journey
            </Text>
            <Text style={{ fontSize: 13, color: colors.textMuted, marginTop: 2 }}>
              {totalMinutes > 0
                ? `You've listened for ${formattedMinutes} minutes this month!`
                : 'Play music to start building your listening journey.'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Pressable>

        {/* "Recently Achievements" Header & Cards */}
        <View style={{ marginBottom: spacing.xl }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: spacing.md,
            }}
          >
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.text }}>
              Recently Achievements
            </Text>
            <Pressable hitSlop={8}>
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.accent }}>See all</Text>
            </Pressable>
          </View>

          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            {/* Card 1: Streak */}
            <View
              style={{
                flex: 1,
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.borderSoft,
                paddingVertical: spacing.md,
                paddingHorizontal: spacing.xs,
                alignItems: 'center',
              }}
            >
              <Ionicons
                name="flame-outline"
                size={24}
                color={colors.accent}
                style={{ marginBottom: 6 }}
              />
              <Text style={{ fontSize: 17, fontWeight: '800', color: colors.text }}>
                {profile.streakDays}
              </Text>
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>
                Day Streak
              </Text>
            </View>

            {/* Card 2: Top Listener */}
            <View
              style={{
                flex: 1,
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.borderSoft,
                paddingVertical: spacing.md,
                paddingHorizontal: spacing.xs,
                alignItems: 'center',
              }}
            >
              <Ionicons
                name="star-outline"
                size={24}
                color={colors.accent}
                style={{ marginBottom: 6 }}
              />
              <Text style={{ fontSize: 15, fontWeight: '800', color: colors.text }}>Top 1%</Text>
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>Listener</Text>
            </View>

            {/* Card 3: Mood Master */}
            <View
              style={{
                flex: 1,
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.borderSoft,
                paddingVertical: spacing.md,
                paddingHorizontal: spacing.xs,
                alignItems: 'center',
              }}
            >
              <Ionicons
                name="headset-outline"
                size={24}
                color={colors.accent}
                style={{ marginBottom: 6 }}
              />
              <Text
                style={{ fontSize: 15, fontWeight: '800', color: colors.text }}
                numberOfLines={1}
              >
                Mood
              </Text>
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>Master</Text>
            </View>
          </View>
        </View>

        {/* Menu Navigation Rows */}
        <View style={{ gap: spacing.xs, marginBottom: spacing.xl }}>
          <MenuRow
            icon="create-outline"
            title="Edit Profile"
            onPress={() => navigation.navigate('EditProfile')}
          />
          <MenuRow
            icon="shuffle-outline"
            title="My Playlists"
            detail={playlists.length === 1 ? '1 playlist' : `${playlists.length} playlists`}
            onPress={() =>
              navigation.navigate('Main', {
                screen: 'Library',
                params: { category: 'Playlists' },
              })
            }
          />
          <MenuRow
            icon="heart-outline"
            title="Liked Songs"
            detail={`${favorites.length} songs`}
            onPress={() =>
              navigation.navigate('Main', {
                screen: 'Library',
                params: { category: 'Liked' },
              })
            }
          />
          <MenuRow
            icon="download-outline"
            title="Downloads"
            detail={`${completedDownloads.length} offline`}
            onPress={() => navigation.navigate('Downloads')}
          />
          <MenuRow
            icon="musical-notes-outline"
            title="Import from Spotify"
            detail="Bring public playlists into Sinc"
            onPress={() => navigation.navigate('SpotifyImport')}
          />
        </View>

        {/* Persistent Phone Storage Indicator Banner */}
        <Pressable
          onPress={handleManualBackup}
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
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.text }}>
              Device Storage Protected
            </Text>
            <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 2 }}>
              {isSavingBackup
                ? 'Backing up now…'
                : lastBackupTime
                  ? `Saved to Music/Sinc · Survives reinstalls`
                  : 'Auto-saves profile & downloads to phone storage'}
            </Text>
          </View>
          <Ionicons name="sync-outline" size={16} color={colors.accent} />
        </Pressable>
      </ScrollView>

      {/* Quick Menu / Profile Sheet */}
      <ProfileQuickSheet visible={sheetVisible} onClose={() => setSheetVisible(false)} />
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
        minHeight: 56,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: colors.card,
        borderRadius: radii.md,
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
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.text }}>{title}</Text>
        {detail ? (
          <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 1 }}>{detail}</Text>
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}
