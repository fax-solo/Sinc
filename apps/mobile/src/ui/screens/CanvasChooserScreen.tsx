/** Which video a song shows, from which moment, and which part of the picture. */
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  View,
  type GestureResponderEvent,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useIsFocused, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { CanonicalTrack } from '@sinc/shared';
import type { RootStackParamList } from '../../app/navigation/types';
import { useDisplayPreferences } from '../../features/display/displayPreferences';
import { useAppActive } from '../../hooks/useAppActive';
import { usePageSize } from '../../hooks/usePageSize';
import { useCalmMotion } from '../../hooks/useReduceMotion';
import { findAppleVideo, isAppleVideo } from '../../services/canvas/appleVideo';
import { findMotionCover, isMotionCover } from '../../services/canvas/motionCover';
import {
  EVERY_SONG,
  MAX_ZOOM,
  framingIn,
  useCanvasChoices,
  videoIdFromLink,
  type CanvasChoice,
  type CanvasPlace,
  type Framing,
} from '../../services/canvas/canvasChoices';
import {
  LOOP_FROM,
  VideoUnavailableError,
  automaticVideo,
  chooseCanvas,
} from '../../services/canvas/musicVideoCanvas';
import {
  DirectRefusedError,
  findVideoChoices,
  PictureNotReadyError,
  prepareVideo,
  refusalPause,
  videoDetails,
  type VideoChoice,
} from '../../services/providers/ytmusic';
import { CanvasVideo } from '../canvas/CanvasVideo';
import { dragFraming, uprightHeight } from '../canvas/canvasFrame';
import { keepWithDownload, useCanvasPlayback } from '../canvas/useCanvasPlayback';
import { Artwork } from '../components/Artwork';
import { GlassButton, PrimaryButton, TextButton } from '../components/Buttons';
import { Field, FilterChip } from '../components/Fields';
import { Springy } from '../components/Motion';
import { toast } from '../components/Overlays';
import { MINI_CANVAS } from '../components/Playback';
import { SettingsGroup, SettingsPage, SettingsRow } from '../components/Settings';
import { Text } from '../components/Text';
import { colors, spacing } from '../theme';

type Candidate = Omit<VideoChoice, 'kind'> & {
  kind: VideoChoice['kind'] | 'cover' | 'apple' | 'own';
};
type Picked = Parameters<typeof chooseCanvas>[1];

const KIND: Record<Candidate['kind'], string> = {
  official: 'Official video',
  cover: 'Moving cover',
  apple: 'Preview from Apple',
  live: 'Live',
  other: 'Another upload',
  own: 'Your link',
};
const APPLE_SECONDS = 30;
/** The likeliest ones are looked at before anyone picks them. */
const PREPARED = 3;
/** Most videos are there sooner; after this the page says what it waits for. */
const SLOW_AFTER_MS = 5000;
const PREVIEW_HEIGHT = 250;
const WIDE = { width: 1280, height: 720 };

const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

function kindOfSaved(video: string): Candidate['kind'] {
  if (isMotionCover(video)) return 'cover';
  return isAppleVideo(video) ? 'apple' : 'own';
}

async function candidatesOf(
  track: CanonicalTrack,
  signal: AbortSignal
): Promise<{ list: Candidate[]; youTubeAnswered: boolean }> {
  const [videos, apple, cover] = await Promise.all([
    findVideoChoices(track, signal).catch(() => null),
    findAppleVideo(track).catch(() => null),
    findMotionCover(track).catch(() => null),
  ]);
  const list: Candidate[] = [...(videos ?? [])];
  if (apple) {
    const officials = list.filter((entry) => entry.kind === 'official').length;
    const entry = { video: apple, title: track.title, seconds: APPLE_SECONDS };
    list.splice(officials, 0, { ...entry, kind: 'apple' });
  }
  if (cover) {
    // It repeats as a whole, so its length is no choice.
    list.unshift({ video: cover, title: track.title, seconds: 0, kind: 'cover' });
  }
  return { list, youTubeAnswered: videos !== null };
}

function noAnswer(): string {
  const minutes = Math.ceil(refusalPause() / 60_000);
  return minutes > 0
    ? `YouTube is taking a break from answering. Try again in ${minutes} min.`
    : 'YouTube did not answer. Try again in a moment.';
}

function reasonOf(error: unknown): string {
  if (error instanceof DirectRefusedError) return noAnswer();
  if (error instanceof VideoUnavailableError) {
    return 'YouTube only plays this video on its own site. Try another one.';
  }
  if (error instanceof PictureNotReadyError) {
    return 'YouTube is holding this video back right now. Try it again later.';
  }
  return 'The clip could not be loaded. Check your connection and try again.';
}

export function CanvasChooserScreen() {
  const navigation = useNavigation();
  const { track } = useRoute<RouteProp<RootStackParamList, 'CanvasChooser'>>().params;
  const choice = useCanvasChoices((state) => state.choices[track.id]);
  const length = useDisplayPreferences((state) => state.canvasLength);
  const [found, setFound] = useState<Candidate[] | null>(null);
  const [searching, setSearching] = useState(true);
  /** Why the videos from YouTube are missing. */
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  /** The video whose clip is being made. */
  const [busy, setBusy] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const control = new AbortController();
    void candidatesOf(track, control.signal).then(({ list, youTubeAnswered }) => {
      if (control.signal.aborted) return;
      setFound(list);
      setProblem(youTubeAnswered ? null : noAnswer());
      setSearching(false);
    });
    return () => control.abort();
  }, [track, round]);

  useEffect(() => {
    if (!found) return;
    let left = false;
    const videos = found.filter((entry) => !isAppleVideo(entry.video)).slice(0, PREPARED);
    const lookAt = async () => {
      // One after another, so that YouTube does not take it for a robot.
      for (const { video } of videos) {
        if (left) return;
        const { usable, clip } = await prepareVideo(track, video);
        if (left) return;
        setFound((now) => {
          const entry = now?.find((one) => one.video === video);
          if (!now || !entry) return now;
          if (!usable) return now.filter((one) => one !== entry);
          // Fans' lyric videos are often marked as official ones.
          if (entry.kind !== 'official' || clip) return now;
          return [...now.filter((one) => one !== entry), { ...entry, kind: 'other' }];
        });
      }
    };
    lookAt().catch(() => undefined);
    return () => {
      left = true;
    };
    // Only a new search brings other videos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track, searching]);

  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [busy]);

  const latestPick = useRef(0);
  const pick = async (mark: string, picked: Picked | (() => Promise<Picked>)) => {
    if (busy === mark) return;
    latestPick.current += 1;
    const mine = latestPick.current;
    setBusy(mark);
    try {
      const next = typeof picked === 'function' ? await picked() : picked;
      // Another tap goes before this one.
      if (mine !== latestPick.current || !(await chooseCanvas(track, next))) return;
      if (next?.video !== null) keepWithDownload(track.id);
      if (mark === 'link') setLink('');
      toast(next?.video === null ? 'No Canvas for this song' : 'Canvas changed', 'success');
    } catch (error) {
      if (mine === latestPick.current) toast(reasonOf(error), 'error');
    } finally {
      if (mine === latestPick.current) setBusy(null);
    }
  };

  const useLink = () => {
    const video = videoIdFromLink(link);
    setLinkError(video ? null : 'That is not a link to a YouTube video');
    if (!video) return;
    void pick('link', async () => {
      const details = await videoDetails(video);
      if (!details) throw new VideoUnavailableError();
      return { video, ...details };
    });
  };

  const chosen = choice?.video;
  const shown = chosen === null ? null : (chosen ?? automaticVideo(track.id));
  const listed = found?.find((entry) => entry.video === shown);
  const list: Candidate[] = [
    // A video of the user's own is not among the ones that were found.
    ...(chosen && !searching && !listed
      ? [
          {
            video: chosen,
            title: choice?.title ?? 'Chosen video',
            seconds: choice?.seconds ?? 0,
            kind: kindOfSaved(chosen),
          },
        ]
      : []),
    ...(found ?? []),
  ];
  const seconds =
    (chosen ? choice?.seconds : undefined) ??
    listed?.seconds ??
    (shown && kindOfSaved(shown) === 'apple' ? APPLE_SECONDS : 0);
  const latest = seconds - length;
  const start = Math.min(choice?.start ?? seconds * LOOP_FROM, Math.max(0, latest));

  return (
    <SettingsPage title="Canvas" subtitle={track.title} onBack={() => navigation.goBack()}>
      <FramingGroup track={track} choice={choice} working={busy !== null} />

      {shown && latest >= 1 ? (
        <SettingsGroup
          title="Where it starts"
          order={1}
          plain
          note={`The clip is ${length} seconds long. You can change that for all songs in Settings → Appearance.`}
        >
          <StartPicker
            key={`${shown}@${start}`}
            start={start}
            latest={latest}
            busy={busy === 'start'}
            onUse={(from) =>
              void pick('start', {
                video: shown,
                title: listed?.title ?? choice?.title,
                start: from,
                seconds,
              })
            }
          />
        </SettingsGroup>
      ) : null}

      <SettingsGroup title="Which video" order={2}>
        <SettingsRow
          icon="sparkles-outline"
          title="Automatic"
          detail="Only the official music video, or else the moving cover"
          role="radio"
          selected={chosen === undefined}
          right={busy === 'auto' ? <ActivityIndicator color={colors.accent} /> : undefined}
          onPress={() => void pick('auto', null)}
        />
        <SettingsRow
          icon="image-outline"
          title="No Canvas"
          detail="This song keeps its cover"
          role="radio"
          selected={chosen === null}
          onPress={() => void pick('off', { video: null })}
        />
        {list.map((entry) => (
          <CandidateRow
            key={entry.video}
            entry={entry}
            selected={chosen === entry.video}
            automatic={chosen === undefined && shown === entry.video}
            busy={busy === entry.video}
            slow={slow}
            onPress={() =>
              void pick(entry.video, {
                video: entry.video,
                title: entry.title,
                seconds: entry.seconds,
              })
            }
          />
        ))}
        {searching ? (
          <View style={styles.message}>
            <ActivityIndicator color={colors.accent} />
            <Text color="textSecondary">Looking for videos</Text>
          </View>
        ) : problem || list.length === 0 ? (
          <View style={styles.message}>
            <Text color="textSecondary" style={{ flex: 1 }}>
              {problem ?? 'No videos found for this song.'}
            </Text>
            {!problem ? null : (
              <TextButton
                label="Try again"
                onPress={() => {
                  setSearching(true);
                  setRound((now) => now + 1);
                }}
              />
            )}
          </View>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="Your own link" order={3} plain>
        <View style={{ gap: spacing.sm }}>
          <Field
            value={link}
            onChangeText={(text) => {
              setLink(text);
              setLinkError(null);
            }}
            placeholder="Paste a YouTube link"
            accessibilityLabel="YouTube link"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            error={linkError}
            onSubmitEditing={useLink}
          />
          <PrimaryButton
            label={busy === 'link' ? 'Making the clip' : 'Use this video'}
            onPress={useLink}
            disabled={busy === 'link' || link.trim() === ''}
          />
        </View>
      </SettingsGroup>
    </SettingsPage>
  );
}

function CandidateRow({
  entry,
  selected,
  automatic,
  busy,
  slow,
  onPress,
}: {
  entry: Candidate;
  selected: boolean;
  automatic: boolean;
  busy: boolean;
  slow: boolean;
  onPress: () => void;
}) {
  const detail = busy
    ? slow
      ? 'YouTube is still preparing it. You can leave this page.'
      : 'Getting the clip'
    : [
        KIND[entry.kind],
        entry.seconds > 0 ? clock(entry.seconds) : null,
        automatic ? 'on now' : null,
      ]
        .filter(Boolean)
        .join(' · ');
  return (
    <Springy
      onPress={onPress}
      role="radio"
      label={`${entry.title}, ${detail}`}
      state={{ checked: selected, busy }}
      give={0.98}
      style={styles.candidate}
    >
      <View style={styles.thumb}>
        {isAppleVideo(entry.video) ? (
          <Ionicons
            name={entry.kind === 'cover' ? 'albums-outline' : 'logo-apple'}
            size={22}
            color={colors.textSecondary}
          />
        ) : (
          <Image
            source={{ uri: `https://i.ytimg.com/vi/${entry.video}/mqdefault.jpg` }}
            style={StyleSheet.absoluteFill}
          />
        )}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="bodyStrong" numberOfLines={2}>
          {entry.title}
        </Text>
        <Text variant="small" numberOfLines={1}>
          {detail}
        </Text>
      </View>
      {busy ? (
        <ActivityIndicator color={colors.accent} />
      ) : selected ? (
        <Ionicons name="checkmark-circle" size={22} color={colors.accent} />
      ) : null}
    </Springy>
  );
}

/** Lets go only when the finger does: the page behind must not scroll away. */
const HELD = {
  onStartShouldSetResponder: () => true,
  onMoveShouldSetResponder: () => true,
  onResponderTerminationRequest: () => false,
} satisfies ComponentProps<typeof View>;

function StartPicker({
  start,
  latest,
  busy,
  onUse,
}: {
  start: number;
  latest: number;
  busy: boolean;
  onUse: (start: number) => void;
}) {
  const [at, setAt] = useState(start);
  const [width, setWidth] = useState(0);
  const touch = useRef({ x: 0, at: 0 });
  const put = (seconds: number) => setAt(Math.min(latest, Math.max(0, Math.round(seconds))));
  const share = latest > 0 ? at / latest : 0;
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={styles.startRow}>
        <GlassButton icon="remove" label="Five seconds earlier" onPress={() => put(at - 5)} />
        <View
          {...HELD}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Start of the clip"
          accessibilityValue={{ text: clock(at) }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent }) =>
            put(at + (nativeEvent.actionName === 'increment' ? 5 : -5))
          }
          onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
          onResponderGrant={({ nativeEvent }) => {
            if (width <= 0) return;
            const seconds = (nativeEvent.locationX / width) * latest;
            touch.current = { x: nativeEvent.pageX, at: seconds };
            put(seconds);
          }}
          onResponderMove={({ nativeEvent }) => {
            if (width <= 0) return;
            put(touch.current.at + ((nativeEvent.pageX - touch.current.x) / width) * latest);
          }}
          style={styles.slider}
        >
          <View pointerEvents="none" style={styles.rail}>
            <View style={[styles.passed, { width: `${share * 100}%` }]} />
          </View>
          <View pointerEvents="none" style={[styles.thumbDot, { left: share * width - 9 }]} />
        </View>
        <GlassButton icon="add" label="Five seconds later" onPress={() => put(at + 5)} />
      </View>
      <View style={styles.startRow}>
        <Text variant="bodyStrong" style={{ flex: 1 }}>
          {`From ${clock(at)}`}
        </Text>
        {busy ? (
          <ActivityIndicator color={colors.accent} />
        ) : Math.round(at) !== Math.round(start) ? (
          <FilterChip label="Start here" active onPress={() => onUse(at)} />
        ) : null}
      </View>
    </View>
  );
}

function FramingGroup({
  track,
  choice,
  working,
}: {
  track: CanonicalTrack;
  choice: CanvasChoice | undefined;
  working: boolean;
}) {
  const [place, setPlace] = useState<CanvasPlace>('page');
  const choices = useCanvasChoices((state) => state.choices);
  const saved = framingIn(choices, track.id, place);
  const [dragged, setDragged] = useState<Framing | null>(null);
  const framing = dragged ?? saved;
  const [video, setVideo] = useState(WIDE);
  const [readyUri, setReadyUri] = useState<string | null>(null);
  const from = useRef({ x: 0, y: 0, framing });
  const focused = useIsFocused();
  const appActive = useAppActive();
  const active = focused && appActive;
  const calm = useCalmMotion();
  const off = choice?.video === null;
  const canvas = useCanvasPlayback(track, {
    enabled: !off,
    active,
    onlineEnabled: true,
    playing: true,
  });
  const uri = active && !off ? canvas.uri : null;
  const ready = uri !== null && readyUri === uri;

  const window = usePageSize();
  const page = {
    width: Math.min(window.width, window.height),
    height: Math.max(window.width, window.height),
  };
  const frame = useDisplayPreferences((state) => state.canvasFrame);
  const target =
    place === 'mini'
      ? MINI_CANVAS
      : { width: page.width, height: uprightHeight(page, video, frame) ?? page.height };
  const height = place === 'mini' ? PREVIEW_HEIGHT * 0.7 : PREVIEW_HEIGHT;
  const box = { width: Math.round((height * target.width) / target.height), height };

  const save = (next: Framing) => useCanvasChoices.getState().merge(track.id, { [place]: next });
  const reset = () => {
    const rest = { ...choice };
    delete rest[place];
    useCanvasChoices.getState().set(track.id, Object.keys(rest).length > 0 ? rest : null);
  };
  const zoomBy = (by: number) =>
    save({ ...framing, zoom: Math.min(MAX_ZOOM, Math.max(1, framing.zoom + by)) });
  const follow = ({ nativeEvent }: GestureResponderEvent): Framing =>
    dragFraming(
      from.current.framing,
      { x: nativeEvent.pageX - from.current.x, y: nativeEvent.pageY - from.current.y },
      box,
      video
    );

  return (
    <SettingsGroup title="How it looks" plain>
      <View style={{ gap: spacing.md }}>
        <View accessibilityRole="radiogroup" style={styles.row}>
          <FilterChip
            label="Lyrics and Player"
            active={place === 'page'}
            onPress={() => setPlace('page')}
          />
          <FilterChip
            label="Mini player"
            active={place === 'mini'}
            onPress={() => setPlace('mini')}
          />
        </View>
        <View style={styles.stage}>
          <View
            {...(ready ? HELD : {})}
            accessibilityLabel="Canvas preview. Drag to move the picture."
            onResponderGrant={({ nativeEvent }) => {
              from.current = { x: nativeEvent.pageX, y: nativeEvent.pageY, framing };
            }}
            onResponderMove={(event) => setDragged(follow(event))}
            onResponderRelease={(event) => {
              save(follow(event));
              setDragged(null);
            }}
            style={[styles.preview, box]}
          >
            <Artwork uri={track.artworkUrl} size={Math.max(box.width, box.height)} radius={0} />
            {uri ? (
              <View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, { opacity: ready ? 1 : 0 }]}
              >
                <CanvasVideo
                  key={uri}
                  uri={uri}
                  active={active && !calm}
                  framing={framing}
                  style={StyleSheet.absoluteFill}
                  onReady={(size) => {
                    if (size) setVideo(size);
                    setReadyUri(uri);
                  }}
                  onError={canvas.handleError}
                />
              </View>
            ) : null}
            {working || (!off && !ready && !canvas.settled) ? (
              <View style={styles.waiting}>
                <ActivityIndicator color="#FFFFFF" />
              </View>
            ) : null}
          </View>
        </View>
        {ready ? (
          <>
            <Text variant="small" align="center">
              Drag the picture to choose what shows
            </Text>
            <View style={[styles.row, { justifyContent: 'center' }]}>
              <GlassButton icon="remove" label="Zoom out" onPress={() => zoomBy(-0.25)} />
              <Text variant="bodyStrong" align="center" style={{ minWidth: 52 }}>
                {`${Math.round(framing.zoom * 100)}%`}
              </Text>
              <GlassButton icon="add" label="Zoom in" onPress={() => zoomBy(0.25)} />
            </View>
            <View style={[styles.row, { justifyContent: 'center' }]}>
              <TextButton
                label="Use for every song"
                onPress={() => {
                  useCanvasChoices.getState().merge(EVERY_SONG, { [place]: framing });
                  toast('Songs without their own position now use this one', 'success');
                }}
              />
              {choice?.[place] ? <TextButton label="Reset" onPress={reset} /> : null}
            </View>
          </>
        ) : (
          <Text variant="small" align="center">
            {off
              ? 'Canvas is off for this song'
              : canvas.settled
                ? 'No video was found. The cover moves gently on the lyrics page instead.'
                : 'Getting the clip'}
          </Text>
        )}
      </View>
    </SettingsGroup>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  stage: { height: PREVIEW_HEIGHT, alignItems: 'center', justifyContent: 'center' },
  preview: {
    borderRadius: 20,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0B0F0E',
  },
  waiting: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  startRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  slider: { flex: 1, height: 44, justifyContent: 'center' },
  rail: { height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.glassStrong },
  passed: { height: 6, borderRadius: 3, backgroundColor: colors.accent },
  thumbDot: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.accent,
  },
  candidate: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  thumb: {
    width: 88,
    height: 50,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.glassStrong,
  },
  message: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
});
