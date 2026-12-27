import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { LyricLine } from '@sinc/shared';
import { lineToListenFor, tappedOffset } from '../../../services/lyrics/lyricSync';
import { SYNC_MAX_MS, useLyricsStore } from '../../../services/lyrics/lyricsStore';
import { usePlayerProgressStore } from '../../../services/player/playerProgressStore';
import { IconButton } from '../../components/Buttons';
import { Springy } from '../../components/Motion';
import { toast } from '../../components/Overlays';
import { Text } from '../../components/Text';
import { colors, spacing } from '../../theme';

/** The player reports its position twice a second. */
const MAX_AHEAD_MS = 600;

/**
 * Fixes the timing by ear: shows a line that comes next, and the moment the
 * user hears it says how far off the lyrics are.
 */
export function SyncTap({
  trackId,
  lines,
  offset,
  playing,
}: {
  trackId: string;
  lines: LyricLine[];
  offset: number;
  playing: boolean;
}) {
  const [target, setTarget] = useState<number | null>(null);
  const clock = useRef({ positionMs: 0, atMs: 0 });

  useEffect(() => {
    const read = () => {
      clock.current = {
        positionMs: usePlayerProgressStore.getState().positionMs,
        atMs: Date.now(),
      };
    };
    read();
    return usePlayerProgressStore.subscribe(read);
  }, []);

  const position = () =>
    clock.current.positionMs +
    (playing ? Math.min(MAX_AHEAD_MS, Date.now() - clock.current.atMs) : 0);

  const line = target === null ? undefined : lines[target];

  if (target === null || !line) {
    return (
      <Springy
        onPress={() => {
          const next = lineToListenFor(lines, position() + offset);
          if (next === null) toast('No lines are left in this song');
          else setTarget(next);
        }}
        label="Fix the lyrics timing by ear"
        style={styles.start}
      >
        <Text variant="small" style={styles.startText}>
          Fix by ear
        </Text>
      </Springy>
    );
  }

  const tap = () => {
    const next = tappedOffset(line.timeMs, position());
    if (Math.abs(next) > SYNC_MAX_MS) {
      toast('That is more than 5 seconds off. Try the next line.', 'error');
      return;
    }
    useLyricsStore.getState().setSyncOffset(trackId, next);
    setTarget(null);
    toast('Timing saved for this song', 'success');
  };
  const move = (by: number) => {
    const next = lineToListenFor(lines, 0, target + by, by);
    if (next !== null) setTarget(next);
  };

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <IconButton icon="chevron-back" label="Earlier line" size={40} onPress={() => move(-1)} />
        <Text variant="bodyStrong" numberOfLines={2} align="center" style={styles.line}>
          {line.text.trim()}
        </Text>
        <IconButton icon="chevron-forward" label="Later line" size={40} onPress={() => move(1)} />
      </View>
      <Springy onPress={tap} label="Tap when you hear this line" style={styles.tap}>
        <Text variant="bodyStrong" style={{ color: colors.onAccent }}>
          {playing ? 'Tap when you hear this line' : 'Play the song first'}
        </Text>
      </Springy>
      <Springy onPress={() => setTarget(null)} label="Cancel" style={styles.start}>
        <Text variant="small" style={styles.startText}>
          Cancel
        </Text>
      </Springy>
    </View>
  );
}

const styles = StyleSheet.create({
  start: { alignSelf: 'center', paddingHorizontal: spacing.md, paddingVertical: 6 },
  startText: { color: colors.text, fontWeight: '700' },
  card: { gap: spacing.xs, paddingTop: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  line: { flex: 1 },
  tap: {
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
});
