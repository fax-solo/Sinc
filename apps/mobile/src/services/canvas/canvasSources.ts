/**
 * Authorized Canvas source registry.
 *
 * Sinc never guesses a Canvas from a title search and never scrapes a random
 * video. A Canvas can only be used when an entry here proves, for the exact
 * recording, where the video came from and that the rights holder allows the
 * intended use (streaming and/or offline storage). Entries are validated on
 * read as well as on write, because this data is persisted across upgrades.
 *
 * The song's own music video is a separate matter: see musicVideoCanvas.ts.
 *
 * There is no public Canvas catalog configured in this build, so the registry
 * starts empty and the lyrics screen falls back to artwork. A deployment can
 * register authorized media (or point `config.canvasLookupUrl` at a
 * first-party lookup service that returns exact-track matches with an explicit
 * authorization). Nothing is downloaded without `offlineAllowed`.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { CanonicalTrack } from '@sinc/shared';
import { config } from '../../app/config';
import { storage, STORAGE_KEYS } from '../../utils/storage';
import { providerFetchJson } from '../providers/http';
import { canvasStorageKey, canvasTrackFingerprint } from './canvasIdentity';
import { forgetCanvasFailure } from './canvasFailureCache';

export interface AuthorizedCanvasSource {
  /** Exact-recording key (`canvasStorageKey`). */
  key: string;
  /** Canonical track id this entry was verified for. */
  trackId: string;
  /** Structured variant fingerprint captured at registration. */
  fingerprint: string;
  /** https URL of the short looping visual. */
  url: string;
  /** Who supplied it (for attribution/debugging). */
  provider: string;
  /**
   * Human-readable authorization, e.g. "artist-provided visual" or a license.
   * An entry without this is rejected: public availability is not permission.
   */
  authorization: string;
  /** May be streamed while online. */
  streamAllowed: boolean;
  /** May be persisted for offline playback. */
  offlineAllowed: boolean;
  registeredAt: number;
  /** Optional expiry; an expired entry is treated as unavailable. */
  expiresAt?: number;
}

interface CanvasSourcesState {
  sources: Record<string, AuthorizedCanvasSource>;
  register: (source: AuthorizedCanvasSource) => boolean;
  remove: (key: string) => void;
  reset: () => void;
}

const HTTPS_URL = /^https:\/\/[^\s]+$/i;

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Validates one persisted/registered entry. Returns null for anything that
 * cannot prove an exact, authorized match.
 */
export function normalizeCanvasSource(value: unknown): AuthorizedCanvasSource | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  const trackId = typeof raw.trackId === 'string' ? raw.trackId.trim() : '';
  const fingerprint = typeof raw.fingerprint === 'string' ? raw.fingerprint.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const authorization = typeof raw.authorization === 'string' ? raw.authorization.trim() : '';
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  if (!key || !trackId || !fingerprint || !authorization || !HTTPS_URL.test(url)) return null;
  if (!fingerprint.startsWith(`${trackId}::`)) return null;
  const registeredAt = finite(raw.registeredAt) ?? 0;
  const expiresAt = finite(raw.expiresAt);
  return {
    key,
    trackId,
    fingerprint,
    url,
    provider: provider || 'authorized',
    authorization,
    streamAllowed: raw.streamAllowed === true,
    offlineAllowed: raw.offlineAllowed === true,
    registeredAt,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

/** An entry is usable only while it is authorized and not expired. */
export function canvasSourceIsValid(
  source: AuthorizedCanvasSource | null | undefined,
  now = Date.now()
): source is AuthorizedCanvasSource {
  if (!source) return false;
  if (source.expiresAt !== undefined && source.expiresAt <= now) return false;
  return source.streamAllowed || source.offlineAllowed;
}

export const useCanvasSources = create<CanvasSourcesState>()(
  persist(
    (set, get) => ({
      sources: {},
      register: (source) => {
        const normalized = normalizeCanvasSource(source);
        if (!normalized) return false;
        forgetCanvasFailure(normalized.key);
        set({ sources: { ...get().sources, [normalized.key]: normalized } });
        return true;
      },
      remove: (key) => {
        if (!(key in get().sources)) return;
        const next = { ...get().sources };
        delete next[key];
        set({ sources: next });
      },
      reset: () => set({ sources: {} }),
    }),
    {
      name: STORAGE_KEYS.CANVAS_SOURCES,
      storage: createJSONStorage(() => ({
        getItem: (key) => storage.getString(key),
        setItem: (key, value) => storage.setString(key, value),
        removeItem: (key) => storage.remove(key),
      })),
      partialize: (state) => ({ sources: state.sources }),
      merge: (persisted, current) => {
        const saved = persisted as { sources?: unknown } | undefined;
        const sources: Record<string, AuthorizedCanvasSource> = {};
        if (saved?.sources && typeof saved.sources === 'object') {
          for (const [key, entry] of Object.entries(saved.sources as Record<string, unknown>)) {
            const normalized = normalizeCanvasSource(entry);
            if (normalized && normalized.key === key) sources[key] = normalized;
          }
        }
        return { ...current, sources };
      },
    }
  )
);

export function getAuthorizedCanvasSource(
  track: Pick<CanonicalTrack, 'id' | 'title'>,
  now = Date.now()
): AuthorizedCanvasSource | null {
  const key = canvasStorageKey(track);
  const source = useCanvasSources.getState().sources[key] ?? null;
  if (!source) return null;
  if (source.trackId !== track.id || source.fingerprint !== canvasTrackFingerprint(track))
    return null;
  return canvasSourceIsValid(source, now) ? source : null;
}

interface CanvasLookupResponse {
  trackId?: unknown;
  canvasUrl?: unknown;
  provider?: unknown;
  authorization?: unknown;
  streamAllowed?: unknown;
  offlineAllowed?: unknown;
  expiresAt?: unknown;
}

/**
 * Optional first-party lookup. Disabled unless `config.canvasLookupUrl` is set;
 * the response is accepted only when it names the exact track id and carries an
 * explicit authorization. Never a title search, never a redirect to another
 * recording.
 */
export async function lookupOnlineCanvas(
  track: CanonicalTrack,
  timeoutMs = 3500
): Promise<AuthorizedCanvasSource | null> {
  const base = config.canvasLookupUrl.trim();
  if (!base) return null;
  const url = `${base}${base.includes('?') ? '&' : '?'}trackId=${encodeURIComponent(track.id)}`;
  const json = await providerFetchJson<CanvasLookupResponse>(url, undefined, timeoutMs);
  if (json.trackId !== track.id) return null;
  const source = normalizeCanvasSource({
    key: canvasStorageKey(track),
    trackId: track.id,
    fingerprint: canvasTrackFingerprint(track),
    url: json.canvasUrl,
    provider: json.provider,
    authorization: json.authorization,
    streamAllowed: json.streamAllowed === true,
    offlineAllowed: json.offlineAllowed === true,
    registeredAt: Date.now(),
    expiresAt: typeof json.expiresAt === 'number' ? json.expiresAt : undefined,
  });
  // Remember a verified online answer so the next screen open resolves from
  // the cached authorized source instead of the network.
  if (source) useCanvasSources.getState().register(source);
  return source;
}
