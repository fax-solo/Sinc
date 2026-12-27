import { memo, useCallback, useEffect, useState, type ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useVisiblePlayer } from '../../hooks/useVisiblePlayer';
import { GlassButton } from '../components/Buttons';
import { CoverLight } from '../components/CoverLight';
import { NoteBurst, Rise, Springy } from '../components/Motion';
import { CoverStage, coverSizeIn } from '../components/CoverStage';
import { Artwork } from '../components/Artwork';
import { CanvasLayer } from '../canvas/CanvasLayer';
import { useSongCanvas } from '../canvas/useSongCanvas';
import { useLyricsPreferences } from '../../services/lyrics/lyricsPreferences';
import { Text } from '../components/Text';
import { PlaybackControls, PreviewTag, SeekBar } from '../components/Playback';
import { ConfirmDialog, BottomSheet, SheetRow, toast } from '../components/Overlays';
import { EmptyState } from '../components/State';
import { colors, radii, spacing } from '../theme';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { usePlayerProgressStore } from '../../services/player/playerProgressStore';
import { playerService } from '../../services/player/PlayerService';
import { useLibraryStore } from '../../services/library/libraryStore';
import { isDownloadInProgress, useDownloadsStore } from '../../services/library/downloadsStore';
import { openSongMenu } from '../songMenu/songMenuStore';
import { formatDuration } from '../../utils/format';
import { shareEntity } from '../../utils/share';
import { musicApi } from '../../api/music';
import { prefetchArtworks } from '../../api/artwork';
import { nativeBridge } from '../../services/native';
import type { AudioOutputDevice } from '../../services/native/types';
import type { RootStackParamList } from '../../app/navigation/types';
import { usePageSides } from '../../hooks/usePageSides';
import { usePageSize } from '../../hooks/usePageSize';

/** Dark behind the buttons and the title, clear in the middle. */
const CANVAS_SHADE = [
  'rgba(11,15,14,0.55)',
  'rgba(11,15,14,0)',
  'rgba(11,15,14,0)',
  'rgba(11,15,14,0.72)',
  'rgba(11,15,14,0.94)',
];
const CANVAS_SHADE_AT = [0, 0.2, 0.42, 0.68, 1];

const canvasStyles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radii.full,
    backgroundColor: 'rgba(11,15,14,0.72)',
  },
});

const LIKE_TINTS = [colors.accent, colors.accentBright, colors.white];

export function PlayerScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Player'>>();
  const deepLinkId = route.params?.trackId;
  const insets = useSafeAreaInsets();
  const sides = usePageSides();
  const { width, height } = usePageSize();
  const track = useVisiblePlayer(selectCurrentTrack);
  const status = useVisiblePlayer((state) => state.status);
  const queue = useVisiblePlayer((state) => state.queue);
  const currentIndex = useVisiblePlayer((state) => state.currentIndex);
  const errorMessage = useVisiblePlayer((state) => state.errorMessage);
  const shuffle = useVisiblePlayer((state) => state.shuffle);
  const repeat = useVisiblePlayer((state) => state.repeat);
  const favoriteIds = useLibraryStore((state) => state.favoriteIds);
  const toggleFavorite = useLibraryStore((state) => state.toggleFavorite);
  const downloads = useDownloadsStore((state) => state.downloads);
  const downloadTrack = useDownloadsStore((state) => state.downloadTrack);
  const retryDownload = useDownloadsStore((state) => state.retryDownload);
  const removeDownload = useDownloadsStore((state) => state.removeDownload);

  const [confirmRemove, setConfirmRemove] = useState(false);
  const [outputSheet, setOutputSheet] = useState(false);
  const [outputs, setOutputs] = useState<AudioOutputDevice[]>([]);
  const [outputsLoading, setOutputsLoading] = useState(false);

  // `sinc://song/<id>` links load and play the linked track. The param is
  // consumed so reopening the player from the mini player does not replay it.
  useEffect(() => {
    if (!deepLinkId) return;
    const state = usePlayerStore.getState();
    if (state.queue[state.currentIndex]?.id === deepLinkId) {
      navigation.setParams({ trackId: undefined });
      return;
    }
    let cancelled = false;
    void musicApi
      .getTrack(deepLinkId)
      .then(({ track: linked }) => {
        if (cancelled) return;
        void playerService.playTrack(linked);
        navigation.setParams({ trackId: undefined });
      })
      .catch(() => {
        if (cancelled) return;
        navigation.setParams({ trackId: undefined });
        toast('That song could not be opened', 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [deepLinkId, navigation]);

  // Warm the next track's artwork while the current one is on screen, so
  // skipping shows the cover immediately instead of a placeholder flash.
  const availableHeight = height - insets.top - insets.bottom;
  // On a short window (landscape phone, split screen) the artwork would push
  // the transport controls off screen: drop it and tighten spacing instead.
  const compactLayout = availableHeight < 560;
  // Whatever the title and controls leave free belongs to the cover.
  const [stage, setStage] = useState({ width: 0, height: 0, windowHeight: 0 });
  const upcomingSize = coverSizeIn(stage.width, stage.height);
  useEffect(() => {
    const upcoming = queue[currentIndex + 1];
    if (upcomingSize > 0 && upcoming && upcoming.id !== queue[currentIndex]?.id) {
      prefetchArtworks([upcoming.artworkUrl], 1, upcomingSize);
    }
  }, [queue, currentIndex, upcomingSize]);
  const [likes, setLikes] = useState(0);
  const canvas = useSongCanvas(track ?? null);
  const canvasWanted = useLyricsPreferences((state) => state.playerCanvas);
  const setCanvasWanted = useLyricsPreferences((state) => state.setPlayerCanvas);
  const [canvasReady, setCanvasShowing] = useState(false);
  // Coming back to a Canvas: the cover must not flash up before it.
  const canvasShowing = canvasReady || (canvasWanted && canvas.familiar);
  const playNext = useCallback(() => void playerService.next(), []);
  const playPrevious = useCallback(() => void playerService.previous(), []);

  if (!track) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: colors.background,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          ...sides.pad(),
        }}
      >
        <View style={{ paddingHorizontal: spacing.md, flexDirection: 'row' }}>
          <GlassButton
            icon="chevron-down"
            label="Close player"
            onPress={() => navigation.goBack()}
          />
        </View>
        <EmptyState
          icon="musical-notes-outline"
          title="Nothing playing"
          message="Pick a song from Home, Search or your Library and it will appear here."
          actionLabel="Find music"
          onAction={() => navigation.navigate('Main', { screen: 'Search' })}
        />
      </View>
    );
  }

  const favorite = favoriteIds.has(track.id);
  const download = downloads.find((record) => record.track.id === track.id);
  const downloaded = download?.phase === 'completed' && Boolean(download.localUri);
  const downloading = download ? isDownloadInProgress(download.phase) : false;
  const playing = status === 'playing';
  const loading = status === 'loading';
  const artist = track.artists[0];
  const source = track.providerIds.deezer ? 'Deezer' : track.providerIds.itunes ? 'iTunes' : 'Sinc';
  const error = status === 'error' ? (errorMessage ?? 'This track could not be played.') : null;

  const refreshOutputs = () =>
    nativeBridge.audioOutput
      .getOutputs()
      .then((devices) => setOutputs(Array.from(devices)))
      .catch(() => toast('Could not list audio outputs', 'error'));

  const openOutputSheet = () => {
    if (!nativeBridge.audioOutput.available()) {
      toast('Audio output switching is unavailable on this device', 'error');
      return;
    }
    setOutputSheet(true);
    setOutputsLoading(true);
    void refreshOutputs().finally(() => setOutputsLoading(false));
  };

  const selectOutput = (deviceId: number, automatic: boolean) => {
    void nativeBridge.audioOutput
      .setOutput(deviceId)
      .then((ok) => {
        if (!ok) throw new Error('no playback session');
        toast(automatic ? 'Audio output set to automatic' : 'Audio output switched', 'success');
        return refreshOutputs();
      })
      .catch(() => toast('Could not switch audio output', 'error'));
  };

  const handleDownload = () => {
    if (downloaded) {
      setConfirmRemove(true);
      return;
    }
    if (downloading) {
      navigation.navigate('Downloads');
      return;
    }
    // Both store actions resolve only when the whole transfer completes.
    // Queueing is synchronous, so give immediate feedback instead of making
    // the button look unresponsive for the download's full duration.
    const failedDownload = download?.phase === 'failed' ? download : null;
    const pending = failedDownload ? retryDownload(failedDownload.jobId) : downloadTrack(track);
    toast(failedDownload ? 'Download retried' : 'Download started', 'success');
    void pending.catch((caught: unknown) => {
      toast(caught instanceof Error ? caught.message : 'Could not start download', 'error');
    });
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <CoverLight
        uri={track.artworkUrl}
        width={width}
        height={Math.round(height * 0.82)}
        strength={0.7}
        style={{ position: 'absolute', top: 0, left: 0 }}
      />
      <CanvasLayer
        uri={canvasWanted ? canvas.uri : null}
        playing={canvas.playing}
        framing={canvas.framing}
        onError={canvas.handleError}
        onShowing={setCanvasShowing}
        ground={colors.background}
      >
        <LinearGradient
          colors={CANVAS_SHADE}
          locations={CANVAS_SHADE_AT}
          style={StyleSheet.absoluteFill}
        />
      </CanvasLayer>
      <View
        style={{
          flex: 1,
          paddingTop: insets.top + spacing.xs,
          paddingBottom: insets.bottom + spacing.sm,
          ...sides.pad(spacing.lg),
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: spacing.sm,
          }}
        >
          <GlassButton
            icon="chevron-down"
            label="Close player"
            onPress={() => navigation.goBack()}
          />
          <View style={{ alignItems: 'center', flex: 1 }}>
            <Text variant="bodyStrong">Now playing</Text>
            <Text variant="small" numberOfLines={1} style={{ color: 'rgba(255,255,255,0.72)' }}>
              {source} · {currentIndex + 1} of {queue.length}
            </Text>
          </View>
          <GlassButton
            icon="ellipsis-horizontal"
            label="Song options"
            onPress={() => openSongMenu(track, { sourceLabel: 'Now playing' })}
          />
        </View>

        <View
          onLayout={(event) => {
            const { width: w, height: h } = event.nativeEvent.layout;
            setStage((now) => {
              // A longer title leaves less room. Keep the smaller size after
              // that, or the cover would resize with every other song.
              const same = now.width === w && now.windowHeight === height;
              if (same && now.height <= h) return now;
              return { width: w, height: h, windowHeight: height };
            });
          }}
          style={{ flex: 1, marginVertical: compactLayout ? spacing.xs : spacing.md }}
        >
          <CoverStage
            track={track}
            index={currentIndex}
            width={stage.width}
            height={stage.height}
            onNext={playNext}
            onPrevious={playPrevious}
            hidden={canvasShowing}
          />
          {canvas.uri && !canvasWanted ? (
            <Springy
              onPress={() => setCanvasWanted(true)}
              label="Show Canvas"
              outerStyle={{ position: 'absolute', bottom: 0, alignSelf: 'center' }}
              style={canvasStyles.pill}
            >
              <Ionicons name="film-outline" size={15} color={colors.text} />
              <Text variant="small" style={{ fontWeight: '800', color: colors.text }}>
                Canvas
              </Text>
            </Springy>
          ) : null}
        </View>

        <View style={{ gap: compactLayout ? spacing.sm : spacing.md }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.md,
            }}
          >
            {canvasShowing ? (
              <Rise key={`cover-${track.id}`}>
                <Springy onPress={() => setCanvasWanted(false)} label="Show the cover">
                  <Artwork uri={track.artworkUrl} size={58} radius={12} />
                </Springy>
              </Rise>
            ) : null}
            <Rise key={track.id} style={{ flex: 1, gap: 3 }}>
              <Text
                accessibilityRole="header"
                numberOfLines={2}
                style={{
                  // Two lines hold about 26 characters at full size.
                  fontSize: canvasShowing ? 21 : track.title.length > 26 ? 22 : 28,
                  lineHeight: canvasShowing ? 25 : track.title.length > 26 ? 27 : 33,
                  fontWeight: '900',
                  letterSpacing: -0.8,
                }}
              >
                {track.title}
              </Text>
              <Pressable
                onPress={() => {
                  if (!artist) return;
                  navigation.navigate('Artist', { id: artist.id, name: artist.name });
                }}
                accessibilityRole="button"
                accessibilityLabel={`Go to ${artist?.name ?? 'artist'}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  alignSelf: 'flex-start',
                }}
              >
                <Text variant="bodyLarge" color="textSecondary" numberOfLines={1}>
                  {track.artists.map((item) => item.name).join(', ')}
                </Text>
                {track.explicit ? (
                  <View
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 3,
                      backgroundColor: colors.textMuted,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 9,
                        lineHeight: 12,
                        fontWeight: '900',
                        color: colors.background,
                      }}
                    >
                      E
                    </Text>
                  </View>
                ) : null}
              </Pressable>
              {track.album?.id ? (
                <Pressable
                  onPress={() =>
                    navigation.navigate('Album', {
                      id: track.album?.id ?? '',
                      title: track.album?.title,
                    })
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`Go to album ${track.album.title}`}
                  style={{ alignSelf: 'flex-start' }}
                >
                  <Text variant="caption" numberOfLines={1}>
                    {track.album.title}
                  </Text>
                </Pressable>
              ) : null}
              <PreviewTag />
            </Rise>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
              <View>
                <NoteBurst trigger={likes} tints={LIKE_TINTS} count={9} spread={0.3} hearts />
                <GlassButton
                  icon={favorite ? 'heart' : 'heart-outline'}
                  label={favorite ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
                  color={favorite ? colors.accent : colors.text}
                  onPress={() => {
                    toggleFavorite(track);
                    if (!favorite) setLikes((count) => count + 1);
                    toast(
                      favorite ? 'Removed from Liked Songs' : 'Added to Liked Songs',
                      'success'
                    );
                  }}
                />
              </View>
              <GlassButton
                icon={
                  downloaded
                    ? 'checkmark-circle'
                    : downloading
                      ? 'cloud-download'
                      : download?.phase === 'failed'
                        ? 'refresh'
                        : 'download-outline'
                }
                label={
                  downloaded
                    ? 'Downloaded, remove download'
                    : downloading
                      ? 'Download in progress'
                      : download?.phase === 'failed'
                        ? 'Retry download'
                        : 'Download song'
                }
                color={downloaded ? colors.accent : downloading ? colors.accentBright : colors.text}
                onPress={handleDownload}
              />
            </View>
          </View>

          {error ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.sm,
                backgroundColor: 'rgba(255, 91, 101, 0.12)',
                borderRadius: radii.md,
                padding: spacing.sm,
              }}
            >
              <Ionicons name="warning-outline" size={18} color={colors.error} />
              <Text variant="small" style={{ color: colors.error, flex: 1 }}>
                {error}
              </Text>
              <Pressable
                onPress={() => void playerService.retry()}
                accessibilityRole="button"
                accessibilityLabel="Retry playback"
                style={{ paddingHorizontal: spacing.sm, paddingVertical: 5 }}
              >
                <Text variant="small" style={{ color: colors.error, fontWeight: '800' }}>
                  Retry
                </Text>
              </Pressable>
            </View>
          ) : null}

          <View>
            <SeekBar
              large
              trackColor="rgba(255,255,255,0.16)"
              onSeek={(value) => void playerService.seekTo(value)}
            />
            <PlayerTimeLabels fallbackDurationMs={track.durationMs} />
          </View>

          <PlaybackControls
            playing={playing}
            loading={loading}
            shuffle={shuffle}
            repeat={repeat}
            onPlay={() => void playerService.togglePlayPause()}
            onPrevious={playPrevious}
            onNext={playNext}
            onShuffle={() => playerService.setShuffle(shuffle !== 'on')}
            onRepeat={() => {
              const next = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
              playerService.setRepeatMode(next);
            }}
          />

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderRadius: radii.xl,
              backgroundColor: 'rgba(255,255,255,0.06)',
              paddingHorizontal: spacing.xs,
            }}
          >
            <FooterButton icon="mic" label="Lyrics" onPress={() => navigation.navigate('Lyrics')} />
            <FooterButton
              icon="list"
              label={`Queue${queue.length > 0 ? ` · ${queue.length}` : ''}`}
              onPress={() => navigation.navigate('Queue')}
            />
            <FooterButton icon="volume-high-outline" label="Output" onPress={openOutputSheet} />
            <FooterButton
              icon="share-outline"
              label="Share"
              onPress={() => {
                void shareEntity({
                  type: 'song',
                  id: track.id,
                  title: track.title,
                  subtitle: track.artists.map((item) => item.name).join(', '),
                });
              }}
            />
          </View>
        </View>
      </View>

      <BottomSheet
        visible={outputSheet}
        onClose={() => setOutputSheet(false)}
        title="Audio output"
        subtitle="Play through a connected speaker"
      >
        <SheetRow
          icon="options-outline"
          label="Automatic"
          detail="Follow Android's default routing"
          tone="accent"
          onPress={() => selectOutput(-1, true)}
        />
        {outputsLoading && outputs.length === 0 ? (
          <Text
            variant="caption"
            style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md }}
          >
            Looking for devices…
          </Text>
        ) : null}
        {outputs.map((device) => {
          const detail =
            device.productName && device.productName !== device.name
              ? device.productName
              : undefined;
          return (
            <SheetRow
              key={device.id}
              icon={outputIcon(device.name)}
              label={device.name}
              detail={detail}
              tone={device.isCurrent ? 'accent' : 'default'}
              onPress={() => selectOutput(device.id, false)}
            />
          );
        })}
      </BottomSheet>

      <ConfirmDialog
        visible={confirmRemove}
        title="Remove download?"
        message="The downloaded audio will be deleted from this device. You can stream the song or download it again later."
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          if (!download) return;
          setConfirmRemove(false);
          void removeDownload(download.jobId)
            .then(() => toast('Download removed', 'success'))
            .catch(() => toast('Could not remove the download', 'error'));
        }}
      />
    </View>
  );
}

/**
 * Elapsed / remaining labels. Isolated so the 500 ms native progress tick
 * re-renders two Text nodes instead of the entire player screen.
 */
const PlayerTimeLabels = memo(function PlayerTimeLabels({
  fallbackDurationMs,
}: {
  fallbackDurationMs: number;
}) {
  const positionMs = usePlayerProgressStore((state) => state.positionMs);
  const durationMs = usePlayerProgressStore((state) => state.durationMs);
  const total = durationMs > 0 ? durationMs : fallbackDurationMs;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
      <Text variant="small">{formatDuration(positionMs)}</Text>
      <Text variant="small">
        {total > 0 ? `-${formatDuration(Math.max(0, total - positionMs))}` : '--:--'}
      </Text>
    </View>
  );
});

function outputIcon(name: string): ComponentProps<typeof Ionicons>['name'] {
  if (name.includes('Bluetooth')) return 'bluetooth-outline';
  if (name.includes('USB')) return 'hardware-chip-outline';
  if (name.includes('HDMI')) return 'tv-outline';
  if (name.includes('Wired')) return 'headset-outline';
  return 'volume-medium-outline';
}

function FooterButton({
  icon,
  label,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
}) {
  return (
    <Springy
      onPress={onPress}
      label={label}
      give={0.88}
      outerStyle={{ flex: 1 }}
      style={{ alignItems: 'center', gap: 4, paddingVertical: 11 }}
    >
      <Ionicons name={icon} size={20} color={colors.text} />
      <Text variant="caption" numberOfLines={1} style={{ color: colors.textSecondary }}>
        {label}
      </Text>
    </Springy>
  );
}
