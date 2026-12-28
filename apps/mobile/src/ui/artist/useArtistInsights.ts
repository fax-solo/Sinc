import { useCallback, useMemo } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ArtistDetail } from '@sinc/shared';
import { artistInsights, playsBySong } from '../../services/local/artistInsights';

const STALE_MS = 60 * 60 * 1000;

const profileKey = (detail: ArtistDetail | undefined) => [
  'artist-profile',
  detail?.artist.id,
  detail?.externalLinks.spotify,
];
const youtubeKey = (detail: ArtistDetail | undefined) => ['artist-youtube', detail?.artist.id];

/** The first songs of the page, which everybody sees. */
const FIRST_SONGS = 5;

/**
 * Spotify, Wikidata and YouTube, each as soon as it answers. `allSongs` says
 * that the whole list of popular songs is open.
 */
export function useArtistInsights(detail: ArtistDetail | undefined, allSongs: boolean) {
  const queryClient = useQueryClient();
  const profile = useQuery({
    queryKey: profileKey(detail),
    queryFn: () => artistInsights.profile(detail!),
    enabled: Boolean(detail),
    staleTime: STALE_MS,
    retry: 1,
    // The Spotify link of MusicBrainz arrives late and asks again.
    placeholderData: keepPreviousData,
  });
  const youtube = useQuery({
    queryKey: youtubeKey(detail),
    queryFn: () => artistInsights.youtube(detail!),
    enabled: Boolean(detail),
    staleTime: STALE_MS,
    retry: 1,
  });

  const page = youtube.data;
  const topPlays = useMemo(
    () => playsBySong(detail?.topTracks ?? [], profile.data?.spotify?.topSongs, page?.topSongs),
    [detail?.topTracks, page?.topSongs, profile.data?.spotify?.topSongs]
  );
  const isMissing = (detail?.topTracks ?? [])
    .slice(0, allSongs ? undefined : FIRST_SONGS)
    .some((track) => !topPlays.has(track.id));
  const more = useQuery({
    queryKey: ['artist-song-plays', page?.channelId],
    queryFn: () => artistInsights.songPlays(page!),
    enabled: Boolean(page?.allSongs) && !profile.isPending && isMissing,
    staleTime: STALE_MS,
    retry: false,
  });
  const plays = useMemo(() => {
    if (!more.data) return topPlays;
    return new Map([...playsBySong(detail?.topTracks ?? [], [], more.data), ...topPlays]);
  }, [detail?.topTracks, more.data, topPlays]);

  const refresh = useCallback(async () => {
    if (!detail) return;
    const options = { forceRefresh: true };
    // The songs and albums decide whether a pull has worked.
    await Promise.allSettled([
      artistInsights
        .profile(detail, options)
        .then((fresh) => queryClient.setQueryData(profileKey(detail), fresh)),
      artistInsights
        .youtube(detail, options)
        .then((fresh) => queryClient.setQueryData(youtubeKey(detail), fresh)),
    ]);
  }, [detail, queryClient]);

  return {
    profile: profile.data,
    profileLoading: profile.isPending,
    youtube: youtube.data,
    youtubeLoading: youtube.isPending,
    plays,
    refresh,
  };
}
