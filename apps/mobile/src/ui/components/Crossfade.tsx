import { StyleSheet, View } from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import type { RootStackParamList } from '../../app/navigation/types';
import {
  CROSSFADE_SECONDS,
  crossfadeGains,
  secondsLabel,
  useCrossfade,
  type CrossfadeStyle,
} from '../../services/player/crossfade';
import { colors } from '../theme';
import { Springy } from './Motion';
import { toast } from './Overlays';

const RING = 14;

/** Two songs that overlap. */
function CrossfadeIcon({ on }: { on: boolean }) {
  const color = on ? colors.accent : 'rgba(255,255,255,0.6)';
  return (
    <View style={{ flexDirection: 'row' }}>
      <View style={[styles.ring, { borderColor: color }]} />
      <View
        style={[
          styles.ring,
          { borderColor: color, marginLeft: -RING / 2 },
          on ? { backgroundColor: 'rgba(30,215,96,0.35)' } : null,
        ]}
      />
    </View>
  );
}

/** The switch in the mini player. Holding it opens the settings. */
export function CrossfadeButton() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const on = useCrossfade((state) => state.enabled);
  return (
    <Springy
      onPress={(event) => {
        event.stopPropagation();
        const { seconds, setEnabled } = useCrossfade.getState();
        setEnabled(!on);
        toast(on ? 'Crossfade off' : `Crossfade on, ${secondsLabel(seconds)}`);
      }}
      onLongPress={() => navigation.navigate('PlaybackSettings')}
      label={on ? 'Turn crossfade off' : 'Turn crossfade on'}
      state={{ selected: on }}
      hitSlop={6}
      give={0.82}
      style={{ width: 34, height: 40, alignItems: 'center', justifyContent: 'center' }}
    >
      <CrossfadeIcon on={on} />
    </Springy>
  );
}

const BARS = 44;
/** Bars of the picture that stay outside the longest overlap. */
const LEAD = 6;

/** The end of one song and the start of the next, as loud as they will be. */
export function CrossfadePicture({
  seconds,
  style,
  dimmed,
}: {
  seconds: number;
  style: CrossfadeStyle;
  dimmed: boolean;
}) {
  const overlap = ((BARS - LEAD * 2) * seconds) / CROSSFADE_SECONDS.max;
  const start = (BARS - overlap) / 2;
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.picture, { opacity: dimmed ? 0.35 : 1 }]}
    >
      {Array.from({ length: BARS }, (_, index) => {
        const { outgoing, incoming } = crossfadeGains(style, (index + 0.5 - start) / overlap);
        // An uneven outline, so it looks like music and not like a chart.
        const beat = 0.62 + 0.38 * Math.abs(Math.sin(index * 1.7) * Math.cos(index * 0.6));
        return (
          <View key={index} style={styles.column}>
            <View
              style={[styles.bar, { height: `${outgoing * beat * 100}%`, backgroundColor: OLD }]}
            />
            <View
              style={[
                styles.bar,
                { height: `${incoming * beat * 100}%`, backgroundColor: colors.accent },
              ]}
            />
          </View>
        );
      })}
    </View>
  );
}

const OLD = 'rgba(255,255,255,0.5)';

const styles = StyleSheet.create({
  ring: { width: RING, height: RING, borderRadius: RING / 2, borderWidth: 2 },
  picture: { flexDirection: 'row', height: 84, gap: 2 },
  column: { flex: 1, justifyContent: 'center' },
  bar: { position: 'absolute', left: 0, right: 0, alignSelf: 'center', borderRadius: 2 },
});
