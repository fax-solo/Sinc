import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  Share,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { Screen } from '../components/Screen';
import { Text } from '../components/Text';
import { Artwork } from '../components/Artwork';
import { IconButton, PrimaryButton, TextButton } from '../components/Buttons';
import { SongRow } from '../components/SongRow';
import { ConfirmDialog, toast } from '../components/Overlays';
import { EmptyState, Pill } from '../components/State';
import { colors, radii, spacing } from '../theme';
import {
  downloadFileName,
  isDownloadInProgress,
  recordAllowsEngine,
  recordRequestType,
  useDownloadsStore,
  type DownloadRecord,
} from '../../services/library/downloadsStore';
import {
  assetStateLabel,
  assetStateTone,
  isPendingAsset,
  summarizeOfflineAssets,
  type OptionalAssetInfo,
} from '../../services/library/downloadAssets';
import { useDownloadProgressStore } from '../../services/library/downloadProgressStore';
import {
  buildDownloadFailureReport,
  downloadFailureLabel,
} from '../../services/library/downloadDiagnostic';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { playerService } from '../../services/player/PlayerService';
import { openSongMenu } from '../songMenu/songMenuStore';
import { shuffled } from '../../services/local/affinity';
import { formatBytes } from '../../utils/format';
import { TrackSelectionFooter } from '../selection/TrackSelectionFooter';
import { useTrackSelection } from '../selection/useTrackSelection';
import type { RootStackParamList } from '../../app/navigation/types';

export function DownloadsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const downloads = useDownloadsStore((state) => state.downloads);
  const pausedIds = useDownloadsStore((state) => state.pausedIds);
  const pauseDownload = useDownloadsStore((state) => state.pauseDownload);
  const resumeDownload = useDownloadsStore((state) => state.resumeDownload);
  const retryDownload = useDownloadsStore((state) => state.retryDownload);
  const removeDownload = useDownloadsStore((state) => state.removeDownload);
  const retryLyricsAsset = useDownloadsStore((state) => state.retryLyricsAsset);
  const retryCanvasAsset = useDownloadsStore((state) => state.retryCanvasAsset);
  const removeLyricsAsset = useDownloadsStore((state) => state.removeLyricsAsset);
  const removeCanvasAsset = useDownloadsStore((state) => state.removeCanvasAsset);
  const importFromUrl = useDownloadsStore((state) => state.importFromUrl);
  const liveProgress = useDownloadProgressStore((state) => state.progress);
  const liveIndeterminate = useDownloadProgressStore((state) => state.indeterminate);
  const liveSpeeds = useDownloadProgressStore((state) => state.speeds);
  const currentTrack = usePlayerStore(selectCurrentTrack);
  const playing = usePlayerStore((state) => state.status === 'playing');
  const [pendingRemove, setPendingRemove] = useState<DownloadRecord | null>(null);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [pendingCancelAll, setPendingCancelAll] = useState(false);
  const [importVisible, setImportVisible] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importTitle, setImportTitle] = useState('');
  const selection = useTrackSelection();

  // The concurrency cap is two *running* transfers, not a two-item queue.
  // Keep queued rows in their own section so overflow is visibly waiting, not
  // mistaken for a failure.
  const active = downloads.filter(
    (record) => isDownloadInProgress(record.phase) && record.phase !== 'queued'
  );
  const queued = downloads.filter((record) => record.phase === 'queued');
  const failed = downloads.filter((record) => record.phase === 'failed');
  const completed = useMemo(
    () =>
      downloads
        .filter((record) => record.phase === 'completed' && record.localUri)
        .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)),
    [downloads]
  );
  const completedTracks = completed.map((record) => record.track);
  const totalBytes = completed.reduce((sum, record) => sum + (record.sizeBytes ?? 0), 0);

  const playAll = (shuffle = false) => {
    if (completedTracks.length === 0) return;
    void playerService.playQueue(
      shuffle ? shuffled(completedTracks, Math.random) : completedTracks,
      0
    );
  };

  const retry = (record: DownloadRecord) => {
    // The store resolves retry when the entire transfer finishes. Queueing
    // begins synchronously, so acknowledge immediately and let the row's
    // live progress show the outcome.
    const pending = retryDownload(record.jobId);
    toast('Download retried', 'success');
    void pending.catch((error: unknown) => {
      toast(error instanceof Error ? error.message : 'Retry failed', 'error');
    });
  };

  /**
   * Opens the system share sheet with a sanitized report (stage, provider,
   * HTTP status, validation numbers - never URLs, tokens or paths). Sharing is
   * also how the user copies it to the clipboard on Android.
   */
  const shareFailureReport = (record: DownloadRecord) => {
    const message = buildDownloadFailureReport({ record });
    void Share.share({ message }).catch(() => toast('Could not open the share sheet', 'error'));
  };

  const togglePause = async (record: DownloadRecord) => {
    const paused = pausedIds.has(record.jobId);
    try {
      if (paused) {
        const pending = resumeDownload(record.jobId);
        toast('Download resumed', 'success');
        void pending.catch(() => toast('Could not resume download', 'error'));
      } else {
        await pauseDownload(record.jobId);
        toast('Download paused', 'default');
      }
    } catch {
      toast(paused ? 'Could not resume download' : 'Could not pause download', 'error');
    }
  };

  const retryAll = () => {
    const snapshot = failed;
    if (snapshot.length === 0) return;
    // Every row keeps its original request policy. Bulk/legacy rows retry
    // through licensed sources only; Retry All never mass-triggers the engine.
    const retryable = snapshot;
    toast(`Retrying ${retryable.length} download${retryable.length === 1 ? '' : 's'}`, 'success');
    for (const record of retryable) {
      void retryDownload(record.jobId, {
        allowEngine: recordAllowsEngine(record),
        requestType: recordRequestType(record),
      }).catch(() => undefined);
    }
  };

  const cancelAll = async () => {
    const snapshot = failed;
    setPendingCancelAll(false);
    if (snapshot.length === 0) return;
    const results = await Promise.allSettled(
      snapshot.map((record) => removeDownload(record.jobId))
    );
    const failures = results.filter((result) => result.status === 'rejected').length;
    if (failures === 0) {
      toast('Failed downloads cleared', 'success');
    } else {
      toast(`Cleared ${snapshot.length - failures}; ${failures} could not be removed`, 'error');
    }
  };

  const submitImport = () => {
    const url = importUrl.trim();
    if (!/^https?:\/\//i.test(url)) {
      toast('Enter a valid http(s) link', 'error');
      return;
    }
    void importFromUrl(url, importTitle.trim() || undefined).catch((error: unknown) => {
      toast(error instanceof Error ? error.message : 'Could not start the import', 'error');
    });
    setImportVisible(false);
    setImportUrl('');
    setImportTitle('');
    toast('Import queued', 'success');
  };

  const renderDownloadCard = (record: DownloadRecord, waiting = false) => {
    const paused = pausedIds.has(record.jobId);
    const percent = Math.max(0, liveProgress[record.jobId] ?? record.progress);
    const speed = liveSpeeds[record.jobId];
    const indeterminate = !waiting && liveIndeterminate[record.jobId] === true;
    const status = paused
      ? 'Paused'
      : waiting
        ? 'Queued · waiting for a slot'
        : record.error
          ? record.error
          : record.phase === 'source'
            ? 'Finding source'
            : record.phase === 'processing'
              ? 'Processing audio…'
              : record.phase === 'tagging'
                ? 'Writing tags…'
                : record.phase === 'converting'
                  ? 'Converting audio…'
                  : record.phase === 'validating'
                    ? 'Verifying audio…'
                    : record.phase === 'publishing'
                      ? 'Saving to Music…'
                      : indeterminate
                        ? `Downloading…${speed ? ` · ${speed}` : ''}`
                        : `${Math.round(percent)}%${speed ? ` · ${speed}` : ''}`;
    return (
      <View
        key={record.jobId}
        style={{
          backgroundColor: colors.card,
          borderRadius: radii.md,
          padding: spacing.sm,
          marginBottom: spacing.xs,
          gap: spacing.sm,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Artwork uri={record.track.artworkUrl} size={46} radius={7} />
          <View style={{ flex: 1 }}>
            <Text variant="bodyStrong" numberOfLines={1}>
              {record.track.title}
            </Text>
            <Text variant="caption" numberOfLines={1}>
              {record.track.artists.map((artist) => artist.name).join(', ')} · {status}
            </Text>
          </View>
          <IconButton
            icon={paused ? 'play' : 'pause'}
            label={paused ? 'Resume download' : 'Pause download'}
            size={36}
            background={colors.backgroundRaised}
            onPress={() => void togglePause(record)}
          />
          <IconButton
            icon="close"
            label="Cancel download"
            size={36}
            background={colors.backgroundRaised}
            color={colors.error}
            onPress={() => setPendingRemove(record)}
          />
        </View>
        {waiting ? null : indeterminate && !paused ? (
          <View style={{ height: 14, justifyContent: 'center' }}>
            <ActivityIndicator size="small" color={colors.accent} />
          </View>
        ) : (
          <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border }}>
            <View
              style={{
                width: `${Math.min(100, Math.max(2, percent))}%`,
                height: 4,
                borderRadius: 2,
                backgroundColor: paused ? colors.textMuted : colors.accent,
              }}
            />
          </View>
        )}
      </View>
    );
  };

  const header = (
    <View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          paddingTop: spacing.xs,
          marginBottom: spacing.sm,
        }}
      >
        <IconButton
          icon="chevron-back"
          label="Back"
          size={38}
          background={colors.card}
          onPress={() => navigation.goBack()}
        />
        <View style={{ flex: 1 }}>
          <Text variant="headline">Downloads</Text>
          <Text variant="caption">
            {completed.length} saved · {formatBytes(totalBytes)}
          </Text>
        </View>
        <IconButton
          icon="add"
          label="Import from a link"
          size={38}
          background={colors.card}
          onPress={() => setImportVisible(true)}
        />
      </View>

      {active.length > 0 ? (
        <View style={{ marginTop: spacing.md }}>
          <Text variant="micro" style={{ marginBottom: spacing.xs }}>
            IN PROGRESS · {active.length}
          </Text>
          {active.map((record) => renderDownloadCard(record))}
        </View>
      ) : null}

      {queued.length > 0 ? (
        <View style={{ marginTop: spacing.md }}>
          <Text variant="micro" style={{ marginBottom: spacing.xs }}>
            QUEUED · {queued.length}
          </Text>
          {queued.map((record) => renderDownloadCard(record, true))}
        </View>
      ) : null}

      {failed.length > 0 ? (
        <View style={{ marginTop: spacing.md }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.sm,
              marginBottom: spacing.xs,
            }}
          >
            <Text variant="micro">NEEDS ATTENTION · {failed.length}</Text>
            <View style={{ flexDirection: 'row', gap: spacing.md }}>
              <TextButton label="Retry all" onPress={retryAll} />
              <TextButton
                label="Cancel all"
                color={colors.error}
                onPress={() => setPendingCancelAll(true)}
              />
            </View>
          </View>
          {failed.map((record) => (
            <View
              key={record.jobId}
              style={{
                backgroundColor: 'rgba(255, 91, 101, 0.08)',
                borderRadius: radii.md,
                padding: spacing.sm,
                marginBottom: spacing.xs,
                gap: spacing.xs,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                <Artwork uri={record.track.artworkUrl} size={46} radius={7} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyStrong" numberOfLines={1}>
                    {record.track.title}
                  </Text>
                  <Text variant="small" style={{ color: colors.error }} numberOfLines={2}>
                    {record.failureCategory
                      ? `${downloadFailureLabel(record.failureCategory)} · `
                      : ''}
                    {record.error ?? 'The download failed.'}
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.md }}>
                <TextButton
                  label="Details"
                  color={colors.textSecondary}
                  onPress={() => shareFailureReport(record)}
                />
                <TextButton
                  label="Remove"
                  color={colors.textSecondary}
                  onPress={() => setPendingRemove(record)}
                />
                <TextButton label="Retry" onPress={() => retry(record)} />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {completed.length > 0 ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: spacing.lg,
            marginBottom: spacing.xs,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            <Text variant="micro">OFFLINE MUSIC</Text>
            <Pill
              label={
                completed.every((record) => record.verificationStatus === 'verified')
                  ? 'Verified'
                  : 'Some unverified'
              }
              tone={
                completed.every((record) => record.verificationStatus === 'verified')
                  ? 'accent'
                  : 'neutral'
              }
            />
          </View>
          <View style={{ flexDirection: 'row', gap: spacing.md }}>
            <TextButton label="Play" onPress={() => playAll(false)} />
            <TextButton label="Shuffle" onPress={() => playAll(true)} />
            <TextButton
              label={selection.active ? 'Done' : 'Select'}
              onPress={selection.active ? selection.cancel : () => selection.begin()}
            />
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <Screen padded>
      <FlatList
        style={{ flex: 1 }}
        data={completed}
        keyExtractor={(item) => item.jobId}
        extraData={selection.active ? selection.selectedIds : false}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingBottom: spacing.xxl + insets.bottom }}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          active.length === 0 && queued.length === 0 && failed.length === 0 ? (
            <EmptyState
              icon="cloud-download-outline"
              title="Nothing downloaded"
              message="Download songs to keep them on this device and play them without a connection."
              actionLabel="Find music"
              onAction={() => navigation.navigate('Main', { screen: 'Search' })}
            />
          ) : null
        }
        renderItem={({ item }) => (
          <View>
            <SongRow
              track={item.track}
              downloaded
              selectionMode={selection.active}
              selected={selection.isSelected(item.track.id)}
              subtitle={`${item.track.artists.map((artist) => artist.name).join(', ')} · ${formatBytes(
                item.sizeBytes ?? 0
              )}${
                item.provider === 'youtube' || item.provider === 'soundcloud'
                  ? ' · on-device engine'
                  : ''
              }${
                item.verificationStatus === 'verified'
                  ? ''
                  : item.verificationStatus === 'partially_verified'
                    ? ' · partially verified'
                    : ' · unverified'
              }`}
              isCurrent={currentTrack?.id === item.track.id}
              isPlaying={playing}
              onLongPress={() => selection.toggle(item.track.id)}
              onPress={() => {
                if (selection.active) {
                  selection.toggle(item.track.id);
                  return;
                }
                const index = completedTracks.findIndex((track) => track.id === item.track.id);
                void playerService.playQueue(completedTracks, Math.max(0, index));
              }}
              onMore={
                selection.active
                  ? undefined
                  : () => openSongMenu(item.track, { sourceLabel: 'Downloaded' })
              }
            />
            <Pressable
              onPress={() =>
                setExpandedJobId((current) => (current === item.jobId ? null : item.jobId))
              }
              accessibilityRole="button"
              accessibilityLabel="Show offline assets"
              style={({ pressed }) => ({
                paddingHorizontal: spacing.md,
                paddingBottom: spacing.xs,
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <Text variant="caption" numberOfLines={1}>
                {summarizeOfflineAssets(item).line} ·{' '}
                {expandedJobId === item.jobId ? 'Hide' : 'Details'}
              </Text>
            </Pressable>
            {expandedJobId === item.jobId ? (
              <DownloadAssetsPanel
                record={item}
                onRetryLyrics={() => void retryLyricsAsset(item.jobId)}
                onRetryCanvas={() => void retryCanvasAsset(item.jobId)}
                onRemoveLyrics={() => void removeLyricsAsset(item.jobId)}
                onRemoveCanvas={() => void removeCanvasAsset(item.jobId)}
              />
            ) : null}
          </View>
        )}
      />

      {selection.active ? (
        <TrackSelectionFooter selection={selection} tracks={completedTracks} showDownload={false} />
      ) : null}

      <ConfirmDialog
        visible={pendingRemove != null}
        title={pendingRemove?.phase === 'completed' ? 'Remove download?' : 'Cancel download?'}
        message={
          pendingRemove?.phase === 'completed'
            ? 'The downloaded audio and its saved Canvas are deleted from this device, and saved lyrics are released from the offline package. Imported lyrics are kept. The song stays in your library.'
            : 'The partial download and its temporary files will be removed.'
        }
        confirmLabel={pendingRemove?.phase === 'completed' ? 'Remove' : 'Cancel download'}
        destructive
        onCancel={() => setPendingRemove(null)}
        onConfirm={() => {
          const record = pendingRemove;
          setPendingRemove(null);
          if (!record) return;
          void removeDownload(record.jobId)
            .then(() =>
              toast(
                record.phase === 'completed' ? 'Download removed' : 'Download cancelled',
                'success'
              )
            )
            .catch(() => toast('Could not remove the download', 'error'));
        }}
      />

      <ConfirmDialog
        visible={pendingCancelAll}
        title="Cancel all failed downloads?"
        message={`This removes ${failed.length} failed download${
          failed.length === 1 ? '' : 's'
        } and any temporary files. Completed downloads are not affected.`}
        confirmLabel="Cancel all"
        destructive
        onCancel={() => setPendingCancelAll(false)}
        onConfirm={() => void cancelAll()}
      />
      <Modal
        visible={importVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setImportVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' }}>
          <Pressable style={{ flex: 1 }} onPress={() => setImportVisible(false)} />
          <View
            style={{
              backgroundColor: colors.background,
              borderTopLeftRadius: radii.xxl,
              borderTopRightRadius: radii.xxl,
              padding: spacing.lg,
              paddingBottom: insets.bottom + spacing.lg,
              gap: spacing.sm,
            }}
          >
            <Text variant="headline">Import from a link</Text>
            <Text variant="small">
              A direct audio file, or a page supported by the on-device engine (YouTube, SoundCloud,
              Bandcamp…). The same title, duration and audio checks apply.
            </Text>
            <TextInput
              value={importUrl}
              onChangeText={setImportUrl}
              placeholder="https://…"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={{
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.borderSoft,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
                color: colors.text,
                fontSize: 15,
              }}
            />
            <TextInput
              value={importTitle}
              onChangeText={setImportTitle}
              placeholder="Title (optional)"
              placeholderTextColor={colors.textMuted}
              style={{
                backgroundColor: colors.card,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: colors.borderSoft,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.sm,
                color: colors.text,
                fontSize: 15,
              }}
            />
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs }}>
              <PrimaryButton
                label="Cancel"
                variant="secondary"
                style={{ flex: 1 }}
                onPress={() => setImportVisible(false)}
              />
              <PrimaryButton label="Import" style={{ flex: 1 }} onPress={submitImport} />
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

const TONE_COLORS = {
  success: colors.accent,
  error: colors.error,
  warning: colors.warning,
  muted: colors.textMuted,
} as const;

function AssetChip({ label, info }: { label: string; info?: OptionalAssetInfo }) {
  const tone = assetStateTone(info?.state);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: colors.backgroundRaised,
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: TONE_COLORS[tone] }} />
      <Text variant="caption" style={{ color: colors.textSecondary }}>
        {label} · {assetStateLabel(info?.state)}
      </Text>
    </View>
  );
}

function DownloadAssetsPanel({
  record,
  onRetryLyrics,
  onRetryCanvas,
  onRemoveLyrics,
  onRemoveCanvas,
}: {
  record: DownloadRecord;
  onRetryLyrics: () => void;
  onRetryCanvas: () => void;
  onRemoveLyrics: () => void;
  onRemoveCanvas: () => void;
}) {
  const lyrics = record.lyricsAsset;
  const canvas = record.canvasAsset;
  const lyricsPending = isPendingAsset(lyrics?.state);
  const canvasPending = isPendingAsset(canvas?.state);
  const extension = downloadFileName(record)?.split('.').pop()?.toUpperCase();
  const audioInfo: OptionalAssetInfo = {
    state:
      record.phase === 'completed' && record.localUri
        ? 'downloaded'
        : record.phase === 'failed'
          ? 'failed'
          : 'waiting',
  };

  return (
    <View
      style={{
        marginHorizontal: spacing.md,
        marginBottom: spacing.sm,
        padding: spacing.sm,
        borderRadius: radii.md,
        backgroundColor: colors.backgroundRaised,
        gap: spacing.xs,
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <AssetChip label="Audio" info={audioInfo} />
        <AssetChip label="Lyrics" info={lyrics} />
        <AssetChip label="Canvas" info={canvas} />
      </View>
      <Text variant="caption" style={{ color: colors.textMuted }}>
        {record.audioQuality
          ? `Audio ${extension ? `${extension} container · ` : ''}${record.audioQuality.targetKbps} kbps target (source-dependent)`
          : `Audio ${extension ?? ''} saved`.trim()}
        {lyrics?.provider ? ` · Lyrics from ${lyrics.provider}` : ''}
        {lyrics?.synced === true ? ' (timed)' : lyrics?.synced === false ? ' (not timed)' : ''}
      </Text>
      {lyrics?.reason ? (
        <Text variant="caption" style={{ color: colors.textMuted }}>
          Lyrics: {lyrics.reason}
        </Text>
      ) : null}
      {canvas?.reason ? (
        <Text variant="caption" style={{ color: colors.textMuted }}>
          Canvas: {canvas.reason}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, marginTop: 2 }}>
        {lyricsPending ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : lyrics?.state === 'downloaded' ? (
          <TextButton label="Remove lyrics" color={colors.textSecondary} onPress={onRemoveLyrics} />
        ) : lyrics?.state === 'disabled' ? null : (
          <TextButton label="Retry lyrics" onPress={onRetryLyrics} />
        )}
        {canvasPending ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : canvas?.state === 'downloaded' ? (
          <TextButton label="Remove Canvas" color={colors.textSecondary} onPress={onRemoveCanvas} />
        ) : canvas?.state === 'disabled' ? null : (
          <TextButton label="Retry Canvas" onPress={onRetryCanvas} />
        )}
      </View>
    </View>
  );
}
