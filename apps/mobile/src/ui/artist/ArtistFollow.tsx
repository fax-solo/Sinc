import { useEffect, useState } from 'react';
import { ActivityIndicator, View, type ViewStyle } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import type { ArtistFollowState, CanonicalArtist } from '@sinc/shared';
import { formatCompactNumber } from '@sinc/shared';
import { getArtistStatisticsClient } from '../../api/artistStatistics';
import { useLibraryStore } from '../../services/library/libraryStore';
import { Springy } from '../components/Motion';
import { Text } from '../components/Text';
import { isArtistFollowed } from '../screens/artistHubModel';
import { colors, radii } from '../theme';

const BUTTON: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: 6,
  height: 52,
  paddingHorizontal: 18,
  borderRadius: radii.full,
};

/**
 * Follow interaction.
 *
 * - Local build (no account backend): follows the on-device library entry.
 *   This is deliberately NOT presented as a global follower count.
 * - Hosted build (a registered statistics client): reads/writes the server
 *   follow state, with pending and error states. The button never shows
 *   "Following" before the server confirms it.
 */
export function useArtistFollow(artist: CanonicalArtist | undefined) {
  const followedArtists = useLibraryStore((state) => state.followedArtists);
  const toggleFollowArtist = useLibraryStore((state) => state.toggleFollowArtist);
  const client = getArtistStatisticsClient();
  const artistId = artist?.id;

  const [remote, setRemote] = useState<ArtistFollowState | null>(null);
  const [pending, setPending] = useState(false);
  const [errorState, setErrorState] = useState<{ artistId: string; message: string } | null>(null);

  useEffect(() => {
    if (!client || !artistId) return;
    let cancelled = false;
    client
      .getFollowState(artistId)
      .then((state) => {
        if (!cancelled) setRemote(state);
      })
      .catch(() => {
        if (!cancelled) setErrorState({ artistId, message: 'Could not load follow state' });
      });
    return () => {
      cancelled = true;
    };
  }, [client, artistId]);

  // Ignore state that belongs to a previously viewed artist.
  const currentRemote = remote && remote.artistId === artistId ? remote : null;
  const error = errorState && errorState.artistId === artistId ? errorState.message : null;
  const following = client
    ? Boolean(currentRemote?.following)
    : isArtistFollowed(followedArtists, artist);

  const toggle = async () => {
    if (!artist) return;
    if (!client) {
      // Synchronous local toggle: no loading state is faked.
      toggleFollowArtist(artist);
      return;
    }
    setPending(true);
    setErrorState(null);
    try {
      const next = following
        ? await client.unfollow(artist.id)
        : await client.follow(artist.id, artist.name);
      setRemote(next);
    } catch (err) {
      setErrorState({
        artistId: artist.id,
        message: err instanceof Error ? err.message : 'Follow failed',
      });
    } finally {
      setPending(false);
    }
  };

  return {
    following,
    followerCount: client ? currentRemote?.followerCount : undefined,
    pending,
    error,
    isRemote: Boolean(client),
    toggle: () => void toggle(),
  };
}

export function FollowButton({
  following,
  pending,
  error,
  followerCount,
  onPress,
}: {
  following: boolean;
  pending: boolean;
  error: string | null;
  followerCount?: number;
  onPress: () => void;
}) {
  return (
    <View style={{ alignItems: 'flex-start' }}>
      <Springy
        onPress={onPress}
        disabled={pending}
        label={following ? 'Unfollow artist' : 'Follow artist'}
        state={{ busy: pending, selected: following }}
        give={0.92}
        style={[
          BUTTON,
          {
            backgroundColor: following ? colors.accentSoft : colors.glassStrong,
            opacity: pending ? 0.6 : 1,
          },
        ]}
      >
        {pending ? (
          <ActivityIndicator size="small" color={following ? colors.accent : colors.text} />
        ) : (
          <Ionicons
            name={following ? 'heart' : 'heart-outline'}
            size={17}
            color={following ? colors.accent : colors.text}
          />
        )}
        <Text
          variant="bodyStrong"
          style={{ color: following ? colors.accent : colors.text }}
          numberOfLines={1}
        >
          {pending ? 'Saving…' : following ? 'Following' : 'Follow'}
        </Text>
      </Springy>
      {typeof followerCount === 'number' ? (
        <Text variant="caption" style={{ marginTop: 3 }}>
          {formatCompactNumber(followerCount)} followers
        </Text>
      ) : null}
      {error ? (
        <Text variant="caption" style={{ color: colors.error, marginTop: 3 }} numberOfLines={1}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}
