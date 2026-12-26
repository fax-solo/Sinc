import { useEffect, useRef, useState } from 'react';
import { FlatList, Keyboard, Linking, Pressable, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { Text } from '../components/Text';
import { PageHeader, SectionHeader } from '../components/Screen';
import { RoomLight } from '../components/RoomLight';
import { MiniSleeve } from '../components/Sleeve';
import { PrimaryButton } from '../components/Buttons';
import { Field } from '../components/Fields';
import { SongRow } from '../components/SongRow';
import { toast } from '../components/Overlays';
import { EmptyState, ErrorState, Pill, ListSkeleton } from '../components/State';
import { colors, pageGutter, spacing } from '../theme';
import {
  importSpotifyPlaylist,
  type SpotifyImportProgress,
  type SpotifyImportResult,
} from '../../api/music';
import { useLibraryStore } from '../../services/library/libraryStore';
import { queueTracksForDownload } from '../../services/library/downloadQueue';
import { useNotificationStore } from '../../features/notifications/notificationStore';
import { usePreferencesStore } from '../../features/preferences/preferencesStore';
import { selectCurrentTrack } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import { useTrackSelection } from '../selection/useTrackSelection';
import type { RootStackParamList } from '../../app/navigation/types';
import { usePageSides } from '../../hooks/usePageSides';

type Status =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; result: SpotifyImportResult };

export function SpotifyImportScreen({
  route,
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'SpotifyImport'>) {
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const [url, setUrl] = useState(route.params?.initialUrl ?? '');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [savedId, setSavedId] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<SpotifyImportProgress | null>(null);
  const [downloadSummary, setDownloadSummary] = useState<{
    queued: number;
    skipped: number;
  } | null>(null);
  const aliveRef = useRef(true);
  const fetchSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const addPlaylist = useLibraryStore((state) => state.addPlaylist);
  const currentTrack = useVisiblePlayer(selectCurrentTrack);
  const playing = useVisiblePlayer((state) => state.status === 'playing');
  const selection = useTrackSelection();

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      fetchSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const fetchPlaylist = async (overrideUrl?: string) => {
    const link = (overrideUrl ?? url).trim();
    if (!link) return;
    selection.cancel();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++fetchSeqRef.current;
    Keyboard.dismiss();
    setStatus({ kind: 'loading' });
    setProgress(null);
    setSavedId(null);
    setDownloadSummary(null);
    try {
      const result = await importSpotifyPlaylist(link, {
        signal: controller.signal,
        onProgress: (next) => {
          if (seq === fetchSeqRef.current && aliveRef.current) setProgress(next);
        },
      });
      if (seq !== fetchSeqRef.current || !aliveRef.current) return;
      setStatus({ kind: 'done', result });
    } catch (error) {
      if (seq !== fetchSeqRef.current || !aliveRef.current) return;
      if (controller.signal.aborted) {
        setStatus({ kind: 'idle' });
        return;
      }
      setStatus({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Import failed',
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  useEffect(() => {
    const initialUrl = route.params?.initialUrl;
    if (initialUrl) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void fetchPlaylist(initialUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.params?.initialUrl]);

  const savePlaylist = () => {
    if (status.kind !== 'done' || savedId) return;
    const playlistId = addPlaylist(
      status.result.playlist.name || 'Imported from Spotify',
      status.result.tracks,
      `Imported from Spotify${status.result.playlist.owner ? ` · ${status.result.playlist.owner}` : ''}`
    );
    setSavedId(playlistId);
    toast('Playlist saved to your library', 'success');
    if (usePreferencesStore.getState().notifications.imports) {
      const count = status.result.tracks.length;
      useNotificationStore.getState().add({
        id: `spotify-import-${playlistId}`,
        kind: 'import',
        title: 'Spotify import complete',
        body: `${status.result.playlist.name || 'Your playlist'} was saved with ${count} song${
          count === 1 ? '' : 's'
        }.`,
        action: { type: 'playlist', playlistId },
      });
    }
  };

  const downloadAll = async () => {
    if (status.kind !== 'done' || downloading) return;
    setDownloading(true);
    try {
      // The download scheduler already caps concurrency; enqueue instantly
      // instead of sleeping per track in the UI.
      const result = await queueTracksForDownload(status.result.tracks, {
        priority: 'bulk',
        allowEngine: true,
        requestType: 'bulk',
      });
      if (!aliveRef.current) return;
      setDownloadSummary(result);
      toast(
        result.queued > 0
          ? `Queued ${result.queued} download${result.queued === 1 ? '' : 's'}`
          : 'Nothing new to download',
        result.queued > 0 ? 'success' : 'default'
      );
    } finally {
      if (aliveRef.current) setDownloading(false);
    }
  };

  const play = (index: number) => {
    if (status.kind !== 'done' || status.result.tracks.length === 0) return;
    void playerService.playQueue(status.result.tracks, index);
    navigation.navigate('Player');
  };

  const header = (
    <View>
      <PageHeader
        title="Bring a playlist over"
        subtitle="Paste a public Spotify playlist link. Sinc finds each song in its own catalog."
        onBack={() => navigation.goBack()}
      />

      <View style={{ gap: spacing.md }}>
        <Field
          label="Playlist link"
          value={url}
          onChangeText={(value) => {
            setUrl(value);
            if (status.kind === 'error') setStatus({ kind: 'idle' });
          }}
          placeholder="https://open.spotify.com/playlist/…"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          onSubmitEditing={() => void fetchPlaylist()}
        />
        <PrimaryButton
          label={status.kind === 'loading' ? 'Importing…' : 'Find the songs'}
          icon="search"
          loading={status.kind === 'loading'}
          disabled={!url.trim()}
          onPress={() => void fetchPlaylist()}
        />
      </View>

      <Pressable
        onPress={() => void Linking.openURL('https://open.spotify.com')}
        accessibilityRole="link"
        accessibilityLabel="Open Spotify to copy a playlist link"
        style={{ alignSelf: 'center', paddingVertical: spacing.sm, marginTop: spacing.xs }}
      >
        <Text variant="bodyStrong" style={{ color: colors.accentBright }}>
          Open Spotify to copy a link
        </Text>
      </Pressable>

      {status.kind === 'loading' ? (
        <View
          style={{
            marginTop: spacing.md,
            backgroundColor: colors.glass,
            borderRadius: 22,
            padding: spacing.lg,
            gap: spacing.sm,
          }}
        >
          <Text variant="bodyStrong">Reading the playlist…</Text>
          <Text variant="caption">
            Large playlists can take a little while while Sinc matches songs.
          </Text>
          {progress?.stage === 'matching' ? (
            <>
              <Text variant="bodyStrong">
                Matching songs… {progress.matched}/{progress.total}
              </Text>
              <View
                style={{
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: colors.glassStrong,
                  overflow: 'hidden',
                }}
              >
                <View
                  style={{
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: colors.accent,
                    width: `${
                      progress.total > 0
                        ? Math.min(100, Math.round((progress.matched / progress.total) * 100))
                        : 0
                    }%`,
                  }}
                />
              </View>
            </>
          ) : null}
          <ListSkeleton rows={4} />
          <Pressable
            onPress={() => abortRef.current?.abort()}
            accessibilityRole="button"
            accessibilityLabel="Cancel import"
            style={{ alignSelf: 'center', paddingVertical: spacing.xs }}
          >
            <Text variant="small" style={{ color: colors.textMuted, fontWeight: '700' }}>
              Cancel import
            </Text>
          </Pressable>
        </View>
      ) : null}

      {status.kind === 'error' ? (
        <View style={{ marginTop: spacing.md }}>
          <ErrorState
            compact
            title="Could not import that playlist"
            message={status.message}
            onRetry={() => void fetchPlaylist()}
          />
        </View>
      ) : null}

      {status.kind === 'done' ? (
        <View style={{ marginTop: spacing.md, gap: spacing.md }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.md,
            }}
          >
            <MiniSleeve uri={status.result.playlist.artworkUrl} size={112} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text variant="title" numberOfLines={2} style={{ fontWeight: '900' }}>
                {status.result.playlist.name}
              </Text>
              <Text variant="small" numberOfLines={1}>
                {status.result.playlist.owner || 'Spotify'}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                <Pill label={`${status.result.tracks.length} imported`} tone="accent" />
                {status.result.counts.unresolved > 0 ? (
                  <Pill label={`${status.result.counts.unresolved} unresolved`} />
                ) : (
                  <Pill label="All matched" tone="accent" />
                )}
              </View>
            </View>
          </View>

          {status.result.playlist.truncated ? (
            <Text variant="small" style={{ color: colors.warning }}>
              {status.result.playlist.partial
                ? `Spotify stopped responding after ${status.result.counts.fetched} songs; the rest could not be read.`
                : `Spotify limited this import to the first ${status.result.counts.fetched} songs.`}
            </Text>
          ) : null}

          {status.result.counts.unresolved > 0 ? (
            <Text variant="caption" style={{ lineHeight: 17 }}>
              Unmatched songs keep their Spotify details and try provider streaming when played or
              downloaded. They never show invented audio.
            </Text>
          ) : null}

          <View style={{ flexDirection: 'row', gap: spacing.xs }}>
            <PrimaryButton
              label={savedId ? 'Open' : 'Save'}
              icon={savedId ? 'arrow-forward' : 'add'}
              variant="secondary"
              disabled={status.result.tracks.length === 0}
              style={{ flex: 1 }}
              onPress={() => {
                if (savedId) navigation.navigate('LocalPlaylist', { id: savedId });
                else savePlaylist();
              }}
            />
            <PrimaryButton
              label="Download"
              icon="download-outline"
              loading={downloading}
              disabled={downloading || status.result.tracks.length === 0}
              style={{ flex: 1 }}
              onPress={() => void downloadAll()}
            />
          </View>

          {downloadSummary ? (
            <Text variant="caption">
              {downloadSummary.queued > 0
                ? `Queued ${downloadSummary.queued} downloads. `
                : 'No new downloads were needed. '}
              {downloadSummary.skipped > 0
                ? `${downloadSummary.skipped} were already saved or queued. `
                : ''}
              Downloads keep running when you leave this screen.
            </Text>
          ) : null}

          <View style={{ marginTop: spacing.md }}>
            <SectionHeader
              title="Songs"
              actionLabel={status.result.tracks.length > 0 ? 'Play all' : undefined}
              onAction={() => play(0)}
            />
          </View>
        </View>
      ) : null}

      {status.kind === 'idle' ? (
        <EmptyState
          icon="musical-notes-outline"
          title="Nothing here yet"
          message="Links look like open.spotify.com/playlist/… Private playlists cannot be read."
        />
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <RoomLight />
      <FlatList
        style={{ flex: 1 }}
        data={status.kind === 'done' ? status.result.tracks : []}
        keyExtractor={(track) => track.id}
        ListHeaderComponent={header}
        contentContainerStyle={{
          paddingTop: insets.top + spacing.xs,
          ...sides.pad(pageGutter),
          paddingBottom: insets.bottom + spacing.xxl,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        renderItem={({ item, index }) => (
          <SongRow
            track={item}
            showIndex={index + 1}
            isCurrent={currentTrack?.id === item.id}
            isPlaying={playing}
            selectionMode={selection.active}
            selected={selection.isSelected(item.id)}
            onLongPress={() => selection.toggle(item.id)}
            onPress={() => {
              if (selection.active) selection.toggle(item.id);
              else play(index);
            }}
            onMore={
              selection.active
                ? undefined
                : () => openSongMenu(item, { sourceLabel: 'Spotify import' })
            }
          />
        )}
      />
      {selection.active ? (
        <TrackSelectionFooter
          selection={selection}
          tracks={status.kind === 'done' ? status.result.tracks : []}
          bottomInset={insets.bottom}
        />
      ) : null}
    </View>
  );
}
