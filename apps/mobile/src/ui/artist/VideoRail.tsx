import { useState } from 'react';
import { Image, StyleSheet, View, useWindowDimensions } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { formatCompactNumber } from '@sinc/shared';
import type { ArtistVideo } from '../../services/providers/ytmusicArtist';
import { IconButton } from '../components/Buttons';
import { SectionRail } from '../components/Cards';
import { Springy } from '../components/Motion';
import { SectionHeader } from '../components/Screen';
import { Text } from '../components/Text';
import { colors, pageGutter, radii, spacing } from '../theme';

function VideoCard({
  video,
  width,
  current,
  onPlay,
  onWatch,
}: {
  video: ArtistVideo;
  width: number;
  current: boolean;
  onPlay: () => void;
  onWatch: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const views = video.views ? `${formatCompactNumber(video.views)} views` : '';
  return (
    <View style={{ width }}>
      <Springy
        onPress={onPlay}
        label={`Play ${video.title}${views ? `, ${views}` : ''}`}
        give={0.96}
        style={{ gap: 9 }}
      >
        <View style={[styles.frame, { height: Math.round((width * 9) / 16) }]}>
          {failed ? null : (
            <Image
              source={{ uri: video.thumbnailUrl }}
              resizeMode="cover"
              style={StyleSheet.absoluteFill}
              onError={() => setFailed(true)}
              accessibilityIgnoresInvertColors
            />
          )}
          <View style={[styles.play, current && { backgroundColor: colors.accent }]}>
            <Ionicons
              name={current ? 'volume-high' : 'play'}
              size={18}
              color={current ? colors.onAccent : colors.white}
              style={current ? undefined : { marginLeft: 2 }}
            />
          </View>
        </View>
        <View style={{ gap: 2 }}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {video.title}
          </Text>
          {views ? <Text variant="small">{views}</Text> : null}
        </View>
      </Springy>
      <IconButton
        icon="logo-youtube"
        label={`Watch ${video.title} on YouTube`}
        size={40}
        iconSize={19}
        background="rgba(0,0,0,0.55)"
        style={styles.watch}
        onPress={onWatch}
      />
    </View>
  );
}

/** Videos from YouTube. A tap plays the sound here, the red mark opens YouTube. */
export function VideoRail({
  title,
  videos,
  currentId,
  onPlay,
  onWatch,
}: {
  title: string;
  videos: ArtistVideo[];
  /** The song that is on right now. */
  currentId?: string;
  onPlay: (index: number) => void;
  onWatch: (video: ArtistVideo) => void;
}) {
  const { width } = useWindowDimensions();
  const card = width >= 600 ? 300 : Math.round(Math.min(width * 0.66, 260));
  return (
    <View>
      <SectionHeader title={title} subtitle="Tap to listen here, or watch on YouTube" />
      <SectionRail bleed={pageGutter}>
        {videos.map((video, index) => (
          <VideoCard
            key={video.videoId}
            video={video}
            width={card}
            current={currentId === `ytmusic:${video.videoId}`}
            onPlay={() => onPlay(index)}
            onWatch={() => onWatch(video)}
          />
        ))}
      </SectionRail>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: radii.lg, overflow: 'hidden', backgroundColor: colors.card },
  play: {
    position: 'absolute',
    // Labels print their name at the bottom left.
    right: spacing.xs,
    bottom: spacing.xs,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  watch: { position: 'absolute', top: spacing.xs, right: spacing.xs },
});
