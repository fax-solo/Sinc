/**
 * Share-link helpers (M7.1). The public link space mirrors the app's
 * deep-link routes (see app/navigation/linking.ts), so a shared link opens
 * straight into the matching screen when tapped on a device with the app
 * installed. Everyone else gets a small page from the Worker in infra/links.
 */
import { Share } from 'react-native';

export type ShareableType = 'song' | 'album' | 'artist' | 'playlist' | 'mix';

/** The public host for shareable links. AndroidManifest.xml names it too. */
export const SHARE_HOST = 'https://sinc.faxsolo2214.workers.dev';

/** Ids another phone can look up. Any other id only means something on this one. */
const SHARED_IDS: Record<Exclude<ShareableType, 'mix'>, RegExp> = {
  song: /^(deezer|itunes):\d+$/,
  album: /^(deezer|itunes):\d+$/,
  artist: /^(deezer|itunes):\d+$/,
  playlist: /^(deezer:\d+|ytmusic:.+|audius:.+|shared:[A-Z0-9]+)$/,
};

/** Cuts between characters: half an emoji cannot be put in a link. */
function shorten(value: string): string {
  return Array.from(value).slice(0, 150).join('');
}

/** Builds a link the receiver can open, e.g. `…/album/deezer%3A123`. */
export function buildShareLink({ type, id, title, subtitle }: ShareEntity): string {
  // A mix is made from the sharer's own listening: there is nothing to open.
  if (type === 'mix') return SHARE_HOST;
  if (SHARED_IDS[type].test(id)) return `${SHARE_HOST}/${type}/${encodeURIComponent(id)}`;
  if (type === 'playlist') return SHARE_HOST;
  const query = type === 'artist' ? title : [title, subtitle].filter(Boolean).join(' ');
  return `${SHARE_HOST}/search?query=${encodeURIComponent(shorten(query))}`;
}

export interface ShareEntity {
  type: ShareableType;
  id: string;
  title: string;
  subtitle?: string;
  /** Songs to name in the message, for things a link cannot open. */
  songs?: string[];
}

/**
 * Opens the native share sheet with a Sinc link for the given entity.
 * Resolves to false when the user dismisses the sheet without sharing.
 * Never rejects: dismissing the sheet on iOS throws ("User did not share"),
 * and every call site is `void shareEntity(...)` — without this catch every
 * cancel would surface as an unhandled promise rejection.
 */
export async function shareEntity(entity: ShareEntity): Promise<boolean> {
  const url = buildShareLink(entity);
  const heading = entity.subtitle ? `${entity.title} — ${entity.subtitle}` : entity.title;
  const message = [heading, ...(entity.songs ?? []), url].join('\n');
  try {
    const result = await Share.share({ message, url });
    return result.action === Share.sharedAction;
  } catch (e) {
    // User cancelled the sheet — not an error. Report and squelch.
    const dismissed = e instanceof Error && /did not share|cancel/i.test(e.message || '');
    if (!dismissed) {
      console.warn('Share sheet failed', e);
    }
    return false;
  }
}
