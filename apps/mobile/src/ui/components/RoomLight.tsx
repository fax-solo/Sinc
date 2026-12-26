import { View } from 'react-native';
import { selectCurrentTrack, usePlayerStore } from '../../services/player/playerStore';
import { CoverLight } from './CoverLight';
import { usePageSize } from '../../hooks/usePageSize';

/** The same light Home has: it comes from a cover, or from what is playing. */
export function RoomLight({
  uri,
  height = 420,
  strength = 0.36,
}: {
  /** Leave out to follow the song that is on. */
  uri?: string | null;
  height?: number;
  strength?: number;
}) {
  const { width } = usePageSize();
  const current = usePlayerStore((state) => selectCurrentTrack(state)?.artworkUrl);
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0 }}>
      <CoverLight uri={uri ?? current} width={width} height={height} strength={strength} />
    </View>
  );
}
