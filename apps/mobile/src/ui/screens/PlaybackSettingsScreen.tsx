/** How songs follow each other: the crossfade, and what plays after the queue. */
import { View } from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { CrossfadePicture } from '../components/Crossfade';
import { SettingsGroup, SettingsPage, SettingsRow, ToggleRow } from '../components/Settings';
import { StepSlider } from '../components/StepSlider';
import { Text } from '../components/Text';
import { spacing } from '../theme';
import { useProfileStore } from '../../features/profile/profileStore';
import {
  CROSSFADE_SECONDS,
  CROSSFADE_STYLES,
  secondsLabel,
  useCrossfade,
} from '../../services/player/crossfade';
import type { RootStackParamList } from '../../app/navigation/types';

export function PlaybackSettingsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const crossfade = useCrossfade();
  const autoplaySimilar = useProfileStore((state) => state.autoplaySimilar);
  const setAutoplaySimilar = useProfileStore((state) => state.setAutoplaySimilar);
  const off = !crossfade.enabled;

  return (
    <SettingsPage title="Playback" onBack={() => navigation.goBack()}>
      <SettingsGroup
        title="Crossfade"
        note="The mini player has the same switch: two rings that overlap. Hold them to come back here."
      >
        <ToggleRow
          title="Blend songs together"
          detail="The next song fades in while this one fades out"
          value={crossfade.enabled}
          onChange={crossfade.setEnabled}
        />
        <View style={{ paddingHorizontal: 14, paddingTop: spacing.xs, paddingBottom: spacing.xs }}>
          <CrossfadePicture seconds={crossfade.seconds} style={crossfade.style} dimmed={off} />
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              marginTop: spacing.md,
            }}
          >
            <Text variant="bodyLarge" style={{ fontWeight: '700' }}>
              Length
            </Text>
            <Text variant="bodyLarge" style={{ fontWeight: '700' }}>
              {secondsLabel(crossfade.seconds)}
            </Text>
          </View>
          <StepSlider
            value={crossfade.seconds}
            min={CROSSFADE_SECONDS.min}
            max={CROSSFADE_SECONDS.max}
            onChange={crossfade.setSeconds}
            label="Crossfade length"
            valueText={secondsLabel(crossfade.seconds)}
          />
        </View>
      </SettingsGroup>

      <SettingsGroup title="How it blends" order={1}>
        {CROSSFADE_STYLES.map((style) => (
          <SettingsRow
            key={style.id}
            title={style.label}
            detail={style.description}
            role="radio"
            selected={crossfade.style === style.id}
            disabled={off}
            onPress={() => crossfade.setStyle(style.id)}
          />
        ))}
      </SettingsGroup>

      <SettingsGroup
        order={2}
        note="Crossfade is for songs that end by themselves. Skipping still changes the song at once."
      >
        <ToggleRow
          icon="disc-outline"
          title="Leave albums as they are"
          detail="No crossfade between songs that follow each other on an album"
          value={crossfade.keepAlbums}
          onChange={crossfade.setKeepAlbums}
          disabled={off}
        />
      </SettingsGroup>

      <SettingsGroup title="After your queue" order={3}>
        <ToggleRow
          icon="infinite-outline"
          title="Keep the music going"
          detail="Similar songs play when your queue ends"
          value={autoplaySimilar}
          onChange={setAutoplaySimilar}
        />
        <SettingsRow
          icon="list-outline"
          title="Your queue"
          onPress={() => navigation.navigate('Queue')}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}
