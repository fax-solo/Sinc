import { useCallback, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { ReorderList } from '../components/ReorderList';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { PageHeader, Screen, SectionHeader } from '../components/Screen';
import { Text } from '../components/Text';
import { Artwork } from '../components/Artwork';
import { GlassButton, PrimaryButton, RoundPlayButton } from '../components/Buttons';
import { Rise } from '../components/Motion';
import { PillButton } from '../components/Rows';
import { Toggle } from '../components/Settings';
import { Field } from '../components/Fields';
import { MiniProgress } from '../components/Playback';
import { BottomSheet, ConfirmDialog, toast } from '../components/Overlays';
import { EmptyState } from '../components/State';
import { colors, spacing } from '../theme';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useProfileStore } from '../../features/profile/profileStore';
import { openSongMenu } from '../songMenu/songMenuStore';
import type { RootStackParamList } from '../../app/navigation/types';

export function QueueScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const queue = useVisiblePlayer((state) => state.queue);
  const currentIndex = useVisiblePlayer((state) => state.currentIndex);
  const status = useVisiblePlayer((state) => state.status);
  const shuffle = useVisiblePlayer((state) => state.shuffle);
  const current = useVisiblePlayer(selectCurrentTrack);
  const addPlaylist = useLibraryStore((state) => state.addPlaylist);
  const autoplaySimilar = useProfileStore((state) => state.autoplaySimilar);
  const setAutoplaySimilar = useProfileStore((state) => state.setAutoplaySimilar);

  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState('');
  const [clearOpen, setClearOpen] = useState(false);

  const upcoming = useMemo(() => queue.slice(currentIndex + 1), [queue, currentIndex]);
  const move = useCallback(
    (from: number, to: number) => {
      // Playback may have gone on since the song was picked up.
      const live = usePlayerStore.getState();
      if (live.queue !== queue || live.currentIndex !== currentIndex) return false;
      return playerService.reorderQueue(currentIndex + 1 + from, currentIndex + 1 + to);
    },
    [queue, currentIndex]
  );
  const played = queue.slice(0, Math.max(0, currentIndex));

  const saveQueue = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    addPlaylist(trimmed, queue);
    setSaveOpen(false);
    setName('');
    toast('Queue saved as a playlist', 'success');
  };

  const toggleShuffle = () => playerService.setShuffle(shuffle !== 'on');

  const header = (
    <View>
      <PageHeader
        title="Queue"
        subtitle={
          queue.length === 0
            ? 'Nothing lined up yet'
            : `${queue.length} song${queue.length === 1 ? '' : 's'}${
                shuffle === 'on' ? ' · Shuffled' : ''
              }`
        }
        backIcon="chevron-down"
        onBack={() => navigation.goBack()}
        right={
          queue.length > 0 ? (
            <>
              <GlassButton
                icon="save-outline"
                label="Save queue as playlist"
                onPress={() => setSaveOpen(true)}
              />
              <GlassButton
                icon="trash-outline"
                label="Clear queue"
                onPress={() => setClearOpen(true)}
              />
            </>
          ) : null
        }
      />

      {current ? (
        <Rise style={{ marginBottom: spacing.md }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
              backgroundColor: colors.glass,
              borderRadius: 24,
              padding: spacing.sm,
              paddingRight: spacing.md,
            }}
          >
            <Artwork uri={current.artworkUrl} size={76} radius={16} />
            <View style={{ flex: 1, gap: 1 }}>
              <Text
                numberOfLines={1}
                style={{ fontSize: 18, lineHeight: 23, fontWeight: '900', letterSpacing: -0.4 }}
              >
                {current.title}
              </Text>
              <Text variant="small" numberOfLines={1} style={{ marginBottom: 6 }}>
                {current.artists.map((artist) => artist.name).join(', ')}
              </Text>
              <MiniProgress trackId={current.id} />
            </View>
            <RoundPlayButton
              playing={status === 'playing'}
              size={48}
              onPress={() => void playerService.togglePlayPause()}
            />
          </View>
        </Rise>
      ) : null}

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          marginBottom: 32,
          paddingVertical: spacing.sm,
          paddingHorizontal: spacing.md,
          borderRadius: 24,
          backgroundColor: colors.glass,
        }}
      >
        <View style={{ flex: 1, gap: 1 }}>
          <Text variant="bodyLarge" style={{ fontWeight: '700' }}>
            Keep the music going
          </Text>
          <Text variant="small">Similar songs play when your queue ends.</Text>
        </View>
        <Toggle
          value={autoplaySimilar}
          onChange={setAutoplaySimilar}
          label="Play similar songs when the queue ends"
        />
      </View>

      {upcoming.length > 0 ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: spacing.sm,
          }}
        >
          <Text
            accessibilityRole="header"
            style={{ fontSize: 23, lineHeight: 28, fontWeight: '900', letterSpacing: -0.7 }}
          >
            Next up
          </Text>
          <PillButton
            label={shuffle === 'on' ? 'Shuffle on' : 'Shuffle'}
            accessibilityLabel={
              shuffle === 'on' ? 'Turn shuffle off' : 'Turn shuffle on for upcoming songs'
            }
            active={shuffle === 'on'}
            onPress={toggleShuffle}
          />
        </View>
      ) : null}
    </View>
  );

  return (
    <Screen light>
      <ReorderList
        rows={upcoming}
        onMove={move}
        header={header}
        contentContainerStyle={{ paddingBottom: spacing.xxl + insets.bottom }}
        renderRow={(item, index, grip) => {
          const absoluteIndex = currentIndex + 1 + index;
          return (
            <Pressable
              onPress={() => void playerService.jumpToQueueIndex(absoluteIndex)}
              onLongPress={grip.lift}
              delayLongPress={260}
              onPressOut={grip.release}
              accessibilityRole="button"
              accessibilityHint="Hold and drag to move it"
              accessibilityLabel={`Play ${item.title} by ${item.artists.map((artist) => artist.name).join(', ')}`}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.sm,
                paddingVertical: 7,
                borderRadius: 16,
                backgroundColor: grip.carried ? colors.cardPressed : 'transparent',
                opacity: pressed && !grip.carried ? 0.68 : 1,
              })}
            >
              <Artwork uri={item.artworkUrl} size={54} radius={10} />
              <View style={{ flex: 1, gap: 1 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {item.title}
                </Text>
                <Text variant="small" numberOfLines={1}>
                  {item.artists.map((artist) => artist.name).join(', ')}
                </Text>
              </View>
              <Pressable
                onPressIn={grip.lift}
                onPressOut={grip.release}
                unstable_pressDelay={0}
                accessible={false}
                style={{ width: 36, height: 44, alignItems: 'center', justifyContent: 'center' }}
              >
                <Ionicons name="reorder-two" size={22} color={colors.textMuted} />
              </Pressable>
              <Pressable
                onPress={(event) => {
                  event.stopPropagation();
                  openSongMenu(item, {
                    sourceLabel: 'In your queue',
                    onRemoveFromQueue: () => {
                      // Resolve against the live queue: playback may have
                      // advanced while this menu was open.
                      const live = usePlayerStore.getState();
                      const index = live.queue.findIndex(
                        (candidate, candidateIndex) =>
                          candidateIndex > live.currentIndex && candidate.id === item.id
                      );
                      const removed = index >= 0 ? playerService.removeFromQueue(index) : false;
                      toast(
                        removed ? 'Removed from queue' : 'That song is no longer in the queue',
                        removed ? 'success' : 'default'
                      );
                    },
                    onMoveUp:
                      absoluteIndex > currentIndex + 1
                        ? () => playerService.reorderQueue(absoluteIndex, absoluteIndex - 1)
                        : undefined,
                    onMoveDown:
                      absoluteIndex < queue.length - 1
                        ? () => playerService.reorderQueue(absoluteIndex, absoluteIndex + 1)
                        : undefined,
                  });
                }}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Queue options for ${item.title}`}
                style={({ pressed }) => ({
                  width: 32,
                  height: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: pressed ? 0.55 : 1,
                })}
              >
                <Ionicons name="ellipsis-vertical" size={18} color={colors.textMuted} />
              </Pressable>
            </Pressable>
          );
        }}
        footer={
          queue.length === 0 ? (
            <EmptyState
              icon="list-outline"
              title="Your queue is empty"
              message="Choose a song and use “Add to queue” to line up what comes next."
              actionLabel="Find music"
              onAction={() => navigation.navigate('Main', { screen: 'Search' })}
            />
          ) : played.length > 0 ? (
            <View style={{ marginTop: spacing.xl }}>
              <SectionHeader title="Already played" />
              {played
                .slice(-5)
                .reverse()
                .map((track, index) => (
                  <Pressable
                    key={`played-${track.id}-${index}`}
                    onPress={() => void playerService.jumpToQueueIndex(currentIndex - 1 - index)}
                    accessibilityRole="button"
                    accessibilityLabel={`Play ${track.title} again`}
                    style={({ pressed }) => ({
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: spacing.sm,
                      paddingVertical: 7,
                      opacity: pressed ? 0.45 : 0.6,
                    })}
                  >
                    <Artwork uri={track.artworkUrl} size={44} radius={8} />
                    <View style={{ flex: 1, gap: 1 }}>
                      <Text variant="bodyStrong" numberOfLines={1}>
                        {track.title}
                      </Text>
                      <Text variant="small" numberOfLines={1}>
                        {track.artists[0]?.name ?? ''}
                      </Text>
                    </View>
                  </Pressable>
                ))}
            </View>
          ) : null
        }
      />

      <BottomSheet
        visible={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="Save queue as playlist"
        subtitle={`${queue.length} songs will be copied into a new playlist.`}
      >
        <View style={{ paddingHorizontal: spacing.lg, gap: spacing.md }}>
          <Field
            label="Playlist name"
            value={name}
            onChangeText={setName}
            placeholder="My queue"
            autoFocus
            maxLength={80}
            returnKeyType="done"
            onSubmitEditing={saveQueue}
          />
          <PrimaryButton
            label="Save playlist"
            onPress={saveQueue}
            disabled={!name.trim() || queue.length === 0}
          />
        </View>
      </BottomSheet>

      <ConfirmDialog
        visible={clearOpen}
        title="Clear the queue?"
        message="Playback will stop and every song will be removed from the queue."
        confirmLabel="Clear queue"
        destructive
        onCancel={() => setClearOpen(false)}
        onConfirm={() => {
          setClearOpen(false);
          void playerService.clearQueue().then(() => toast('Queue cleared', 'success'));
        }}
      />
    </Screen>
  );
}
