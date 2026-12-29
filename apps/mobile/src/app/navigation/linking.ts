/**
 * Deep-link configuration (M7.1). Maps public URLs (`sinc://…` and
 * shared links, see utils/share.ts) onto the navigation tree. Routable entities:
 * song, album, artist, playlist and mix. Song links resolve to the Player
 * with a `trackId` that the screen loads and plays; mix links carry only the
 * mix id and are resolved against the personalized home feed.
 */
import type { LinkingOptions } from '@react-navigation/native';
import { SHARE_HOST } from '../../utils/share';
import type { RootStackParamList } from './types';

export const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['sinc://', SHARE_HOST, 'sincapp://'],
  config: {
    screens: {
      Main: {
        screens: {
          Home: 'home',
          Search: 'search',
          Library: 'library',
        },
      },
      Player: 'song/:trackId',
      Album: 'album/:id',
      Artist: 'artist/:id',
      Playlist: 'playlist/:id',
      Mix: 'mix/:mixId',
      // Notification/lockscreen Show Lyrics action; expects an already-restored
      // player session and never starts playback itself.
      Lyrics: 'lyrics',
      Downloads: 'downloads',
      // The page with the update, for the notification about a new release.
      About: 'updates',
    },
  },
};
