import type { ExternalLinks } from '@sinc/shared';
import type { ArtistProfile } from '../../services/local/artistInsights';
import type { YouTubeArtist } from '../../services/providers/ytmusicArtist';
import { colors } from '../theme';
import type { ArtistLink } from './ArtistAbout';

type Look = Pick<ArtistLink, 'label' | 'icon' | 'color'>;

/** The names Spotify gives to the pages of an artist. */
const SOCIAL: Record<string, Look> = {
  INSTAGRAM: { label: 'Instagram', icon: 'logo-instagram', color: '#F56A9E' },
  TIKTOK: { label: 'TikTok', icon: 'logo-tiktok', color: colors.text },
  TWITTER: { label: 'X', icon: 'logo-x', color: colors.text },
  FACEBOOK: { label: 'Facebook', icon: 'logo-facebook', color: '#6BA5FF' },
  SOUNDCLOUD: { label: 'SoundCloud', icon: 'logo-soundcloud', color: '#FF8A3D' },
  WHATSAPP: { label: 'WhatsApp', icon: 'logo-whatsapp', color: '#43E58B' },
  WIKIPEDIA: { label: 'Wikipedia', icon: 'library-outline', color: colors.textSecondary },
};

const CATALOGS: [keyof ExternalLinks, Look][] = [
  ['homepage', { label: 'Website', icon: 'globe-outline', color: colors.textSecondary }],
  ['deezer', { label: 'Deezer', icon: 'disc', color: '#C77DFF' }],
  ['lastfm', { label: 'Last.fm', icon: 'radio-outline', color: '#FF6B61' }],
  ['musicbrainz', { label: 'MusicBrainz', icon: 'book-outline', color: colors.textSecondary }],
];

/** Every page of the artist once, the ones people look for first. */
export function artistLinks(
  links: ExternalLinks,
  profile: ArtistProfile | undefined,
  youtube: YouTubeArtist | null | undefined
): ArtistLink[] {
  const found: ArtistLink[] = [];
  const add = (look: Look | undefined, url: string | undefined) => {
    if (look && url && !found.some((link) => link.label === look.label)) {
      found.push({ ...look, url });
    }
  };
  add(
    { label: 'Spotify', icon: 'musical-notes', color: '#1ED760' },
    profile?.spotify?.url ?? links.spotify
  );
  add({ label: 'YouTube Music', icon: 'logo-youtube', color: '#FF4E45' }, youtube?.url);
  const pages = profile?.spotify?.links ?? [];
  for (const [name, look] of Object.entries(SOCIAL)) {
    add(look, pages.find((page) => page.name.toUpperCase() === name)?.url);
  }
  add(SOCIAL.WIKIPEDIA, profile?.facts?.wikipediaUrl);
  for (const [key, look] of CATALOGS) add(look, links[key]);
  return found;
}
