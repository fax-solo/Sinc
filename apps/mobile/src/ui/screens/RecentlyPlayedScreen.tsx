import { useState } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { LIST_PACE } from '../components/listPace';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { PageHeader, Screen } from '../components/Screen';
import { GlassButton } from '../components/Buttons';
import { PlayActions } from '../components/Rows';
import { SongRow } from '../components/SongRow';
import { ConfirmDialog, toast } from '../components/Overlays';
import { EmptyState } from '../components/State';
import { spacing } from '../theme';
import { useLibraryStore } from '../../services/library/libraryStore';
import { useDownloadsStore } from '../../services/library/downloadsStore';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { shuffled } from '../../services/local/affinity';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import { useTrackSelection } from '../selection/useTrackSelection';
import type { RootStackParamList } from '../../app/navigation/types';

export function RecentlyPlayedScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const tracks = useLibraryStore((state) => state.recentlyPlayed);
  const removeFromHistory = useLibraryStore((state) => state.removeFromHistory);
  const clearHistory = useLibraryStore((state) => state.clearHistory);
  const downloads = useDownloadsStore((state) => state.downloads);
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');
  const [clearOpen, setClearOpen] = useState(false);
  const selection = useTrackSelection();

  const downloadedIds = new Set(
    downloads
      .filter((record) => record.phase === 'completed' && record.localUri)
      .map((record) => record.track.id)
  );

  const play = (index: number, shuffle = false) => {
    if (tracks.length === 0) return;
    void playerService.playQueue(
      shuffle ? shuffled(tracks, Math.random) : tracks,
      shuffle ? 0 : index
    );
  };

  return (
    <Screen light>
      <FlatList
        {...LIST_PACE}
        style={{ flex: 1 }}
        data={tracks}
        keyExtractor={(item) => item.id}
        extraData={selection.active ? selection.selectedIds : false}
        contentContainerStyle={{ paddingBottom: spacing.xxl + insets.bottom }}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <View>
            <PageHeader
              title="Recently played"
              subtitle={`${tracks.length} song${tracks.length === 1 ? '' : 's'} on this device`}
              onBack={() => navigation.goBack()}
              right={
                tracks.length > 0 ? (
                  <GlassButton
                    icon="trash-outline"
                    label="Clear listening history"
                    onPress={() => setClearOpen(true)}
                  />
                ) : null
              }
            />

            {tracks.length > 0 ? (
              <View style={{ marginBottom: spacing.md }}>
                <PlayActions
                  onPlay={() => play(0)}
                  onShuffle={() => play(0, true)}
                  selecting={selection.active}
                  onSelect={selection.active ? selection.cancel : () => selection.begin()}
                />
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <EmptyState
            icon="time-outline"
            title="No listening history yet"
            message="Songs you play will show up here, newest first."
            actionLabel="Find music"
            onAction={() => navigation.navigate('Main', { screen: 'Search' })}
          />
        }
        renderItem={({ item, index }) => (
          <SongRow
            track={item}
            downloaded={downloadedIds.has(item.id)}
            isCurrent={currentTrack?.id === item.id}
            isPlaying={playing}
            selectionMode={selection.active}
            selected={selection.isSelected(item.id)}
            onLongPress={() => selection.toggle(item.id)}
            onPress={() => {
              if (selection.active) {
                selection.toggle(item.id);
                return;
              }
              play(index);
            }}
            onMore={
              selection.active
                ? undefined
                : () =>
                    openSongMenu(item, {
                      sourceLabel: 'Recently played',
                      onRemoveFromHistory: () => {
                        removeFromHistory(item.id);
                        toast('Removed from listening history', 'success');
                      },
                    })
            }
          />
        )}
      />

      {selection.active ? (
        <TrackSelectionFooter
          selection={selection}
          tracks={tracks}
          removeFrom="your history"
          onRemoveSelected={(selected) => {
            for (const track of selected) removeFromHistory(track.id);
          }}
        />
      ) : null}

      <ConfirmDialog
        visible={clearOpen}
        title="Clear listening history?"
        message="This removes recently played songs from Home and History. Your likes, playlists and downloads stay untouched."
        confirmLabel="Clear history"
        destructive
        onCancel={() => setClearOpen(false)}
        onConfirm={() => {
          clearHistory();
          setClearOpen(false);
          toast('Listening history cleared', 'success');
        }}
      />
    </Screen>
  );
}
