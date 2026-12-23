/**
 * Direct, keyless (or config-keyed) download sources: Internet Archive, and
 * optional Jamendo/FMA when API keys are configured. yt-dlp (SoundCloud /
 * YouTube) is handled separately through the native yt module. Mirrors the
 * server's `download-source.ts` chain order: SoundCloud -> YouTube ->
 * Jamendo -> Archive -> FMA.
 */
import type { CanonicalTrack } from '@sinc/shared';
import { providerFetchJson } from './http';
import { audius } from './audius';
import {
  hasVariantLabel,
  matchVariantIdentity,
  parseVariantIdentity,
  type VariantKind,
} from '../library/trackVariant';
import {
  evaluateDownloadCandidate,
  rankDownloadCandidates,
  type DownloadCandidateIdentity,
} from '../library/downloadCandidate';
import {
  DownloadPermissionError,
  permissionAllowsDownload,
  permissionFromLicenseUrl,
  permissionFromTrackMetadata,
  strongestPermission,
  type DownloadPermission,
} from '../library/downloadPermission';

/** Identity ranking is separate from rights: rank as if permitted, attach the real state. */
const PERMITTED_FOR_IDENTITY_RANKING: DownloadPermission = { state: 'verified_permitted' };

export interface LocalDownloadSource {
  url: string;
  provider: 'archive' | 'jamendo' | 'fma' | 'audius';
  mimeType: string;
  /** Expected duration in ms when known (minimum-acceptance guard). */
  expectedDurationMs?: number;
  /** Explicit rights state for this recording; never optimistically granted. */
  permission: DownloadPermission;
}

const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'm4a',
  'm4b',
  'mp4',
  'ogg',
  'oga',
  'opus',
  'flac',
  'wav',
  'webm',
  'aac',
]);

/**
 * The extension the direct download should be saved under. Prefer the URL's
 * own audio extension; fall back to the provider MIME. Native re-sniffs the
 * bytes after transfer and corrects this if the server lied, but getting it
 * right up front keeps partial/resume names stable.
 */
export function extensionForDownloadSource(
  source: Pick<LocalDownloadSource, 'url' | 'mimeType'>
): string {
  const path = source.url.split('?')[0].toLowerCase();
  const match = /\.([a-z0-9]{2,5})$/.exec(path);
  if (match && AUDIO_EXTENSIONS.has(match[1])) {
    return match[1] === 'mp4' ? 'm4a' : match[1];
  }
  const mime = source.mimeType.toLowerCase().split(';')[0].trim();
  switch (mime) {
    case 'audio/mp4':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/opus':
      return 'opus';
    case 'audio/flac':
    case 'audio/x-flac':
      return 'flac';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/webm':
      return 'webm';
    case 'audio/aac':
      return 'aac';
    default:
      return 'mp3';
  }
}

export function searchQuery(track: CanonicalTrack): string {
  return `${track.artists[0]?.name ?? 'Unknown'} - ${searchTitle(track.title)}`;
}

/** Keeps requested variant groups like "(Live)"/"[Slowed + Reverb]", drops alt titles. */
export function searchTitle(title: string): string {
  return title
    .trim()
    .replace(/\s*(\([^)]*\)|\[[^\]]*\])/g, (group) => {
      const inner = group.replace(/^\s*[([]|[)\]]\s*$/g, '');
      return hasVariantLabel(inner) ? group : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// --- shared request-vs-candidate validation ----------------------------------
// The direct tier (Archive/Jamendo/FMA) returns search results whose FIRST
// entry used to be taken blindly — that is how a different song got saved.
// Every candidate now must pass the same resemblance gates the yt-dlp path
// enforces (title gate + artist signal + tight duration).

function normalizeForMatch(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/gu, ' ');
}

function compactForMatch(input: string): string {
  return normalizeForMatch(input).replace(/ /gu, '');
}

function tokenSimilarityForMatch(a: string, b: string): number {
  const ta = a.split(' ').filter(Boolean);
  const tb = b.split(' ').filter(Boolean);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  const intersection = ta.filter((t) => setB.has(t)).length;
  const union = ta.length + tb.length - intersection;
  return union === 0 ? 0 : intersection / union;
}

// --- variant gates (mirror of SincTrackMatch) ---------------------------------
// The yt-dlp tier refuses altered uploads ("sped up", karaoke, covers, live
// recordings...) unless the query asked for them. The direct tier (Archive /
// Jamendo / FMA) runs the identical rule so a direct download can never save
// an alteration the engine tier would have refused. The actual rules live in
// trackVariant.ts so title punctuation, compounds and word order are handled
// in one place instead of by substring matching.

/** Variants playback may avoid but downloads must refuse outright. */
const PLAYBACK_FORBIDDEN_KINDS: ReadonlySet<VariantKind> = new Set([
  'slowed',
  'reverb',
  'sped_up',
  'nightcore',
  'daycore',
  'live',
  'instrumental',
  'other',
]);

/** True when the result is a labeled variant the query did not ask for. */
export function hasForbiddenVariant(query: string, resultTitle: string): boolean {
  const requested = parseVariantIdentity(query);
  const candidate = parseVariantIdentity(resultTitle);
  return [...candidate.kinds].some(
    (kind) => PLAYBACK_FORBIDDEN_KINDS.has(kind) && !requested.kinds.has(kind)
  );
}

// --- artist credits ------------------------------------------------------------
// "A, B" / "A & B" / "A feat. B" requests express several artists; evidence
// from ANY credit counts (traction for collabs on Archive uploads where only
// the main artist appears in the item's creator field).
const CREDIT_SEPARATORS = /\s*(?:,|&|\+|\b(?:feat(?:\.|uring)?|ft|duet|versus|vs|x|with)\b)\s*/i;

function artistCredits(artist: string): string[] {
  return artist
    .split(CREDIT_SEPARATORS)
    .map((c) => c.trim())
    .filter((c) => normalizeForMatch(c).length > 0);
}

function matchesArtist(requestedArtist: string, candidateArtist: string): boolean {
  const c = compactForMatch(requestedArtist);
  if (!c) return false;
  const u = compactForMatch(candidateArtist);
  if (!u) return false;
  if (u.includes(c) || c.includes(u)) return true;
  if (
    tokenSimilarityForMatch(
      normalizeForMatch(requestedArtist),
      normalizeForMatch(candidateArtist)
    ) >= 0.5
  ) {
    return true;
  }
  return artistCredits(requestedArtist).some((credit) => {
    const cc = compactForMatch(credit);
    if (!cc) return false;
    if (u.includes(cc) || cc.includes(u)) return true;
    return (
      tokenSimilarityForMatch(normalizeForMatch(credit), normalizeForMatch(candidateArtist)) >= 0.5
    );
  });
}

/**
 * Title/artist/duration similarity of a direct-tier result versus the
 * request. Requires a title resemblance (containment or >= 0.34 token
 * overlap) AND an artist signal when the caller knows the artist — the same
 * policy as SincTrackMatch on the native side. Unknown durations neither pass
 * nor fail the check.
 *
 * Variant guard (mirror of the yt-dlp tier): a labeled alteration the query
 * did not ask for ("(Live)", "(Sped Up)", karaoke) is refused so the direct
 * downloads can never save a copy the engine tier would have rejected.
 */
export function validateSearchHit(
  title: string,
  artist: string,
  resultTitle: string,
  resultArtist: string | undefined,
  durationMs: number,
  expectedMs: number | null
): boolean {
  const q = normalizeForMatch(title);
  const r = normalizeForMatch(resultTitle);
  if (!q || !r) return false;
  const queryText = `${artist} ${title}`;
  if (hasForbiddenVariant(queryText, resultTitle)) return false;
  const containment = r.includes(q) || q.includes(r);
  const titleOk = containment || tokenSimilarityForMatch(q, r) >= 0.34;
  if (!titleOk) return false;
  if (compactForMatch(artist) && !matchesArtist(artist, resultArtist ?? '')) return false;
  if (
    expectedMs != null &&
    expectedMs > 0 &&
    durationMs > 0 &&
    (durationMs < expectedMs * 0.8 || durationMs > expectedMs * 1.25)
  ) {
    return false;
  }
  return true;
}

// --- strict download validation -----------------------------------------------
// Direct-tier candidates are saved to the user's library, so they get a
// tighter gate than playback: the title must actually resemble the requested
// song (containment or a strong token overlap), the artist must be evidenced,
// and a known duration must be within a few seconds of the catalog length.
// Archive items routinely contain a full album or an unrelated broadcast; a
// loose "first audio file" pick is exactly how a different song got saved with
// the requested track's metadata.
const DOWNLOAD_MIN_TITLE_SIMILARITY = 0.6;
const DOWNLOAD_MIN_DURATION_TOLERANCE_MS = 5_000;
const DOWNLOAD_DURATION_TOLERANCE_RATIO = 0.03;

function durationMatchesDownload(
  durationMs: number,
  expectedMs: number | null | undefined
): boolean {
  if (!expectedMs || expectedMs <= 0 || durationMs <= 0) return true;
  const tolerance = Math.max(
    DOWNLOAD_MIN_DURATION_TOLERANCE_MS,
    expectedMs * DOWNLOAD_DURATION_TOLERANCE_RATIO
  );
  return Math.abs(durationMs - expectedMs) <= tolerance;
}

function titleMatchesDownload(title: string, resultTitle: string): boolean {
  const q = normalizeForMatch(title);
  const r = normalizeForMatch(resultTitle);
  if (!q || !r) return false;
  if (r === q || r.includes(q) || q.includes(r)) return true;
  return tokenSimilarityForMatch(q, r) >= DOWNLOAD_MIN_TITLE_SIMILARITY;
}

/**
 * Save-only acceptance gate. Unlike playback, a download must never fall back
 * to a different arrangement: the structured variant identity must match
 * exactly (a requested "Slowed + Reverb" is not satisfied by "Slowed").
 */
export function validateDownloadHit(
  title: string,
  artist: string,
  resultTitle: string,
  resultArtist: string | undefined,
  durationMs: number,
  expectedMs: number | null | undefined,
  itemTitles: readonly string[] = []
): boolean {
  if (matchVariantIdentity(title, resultTitle).status !== 'match') return false;
  for (const itemTitle of itemTitles) {
    if (!itemTitle) continue;
    const itemMatch = matchVariantIdentity(title, itemTitle);
    if (
      itemMatch.status === 'mismatch' &&
      (itemMatch.reason === 'unrequested_variant' ||
        itemMatch.reason === 'missing_requested_variant' ||
        itemMatch.reason === 'different_other_variant')
    ) {
      return false;
    }
  }
  if (!titleMatchesDownload(title, resultTitle)) return false;
  if (compactForMatch(artist) && !matchesArtist(artist, resultArtist ?? '')) return false;
  return durationMatchesDownload(durationMs, expectedMs);
}

// --- Internet Archive (no key) -------------------------------------------------

interface ArchiveDoc {
  identifier: string;
  title?: string;
  creator?: string | string[];
}

interface ArchiveFile {
  name?: string;
  format?: string;
  title?: string;
  artist?: string;
  creator?: string | string[];
  album?: string;
  length?: string | number;
  track?: string | number;
}

interface ArchiveMetadata {
  metadata?: {
    title?: string;
    creator?: string | string[];
    artist?: string;
    licenseurl?: string;
  };
  files?: ArchiveFile[];
}

/** Audio containers we can play back from an Archive item. */
const ARCHIVE_AUDIO_EXT = /\.(mp3|ogg|oga|m4a|flac|opus|webm|wav)$/i;
/**
 * Archive `format` values are like "VBR MP3" / "Ogg Vorbis" — they never
 * contain the word "audio", so matching on it (old code) rejected every real
 * file. Exclude known non-audio formats instead.
 */
const ARCHIVE_NON_AUDIO_FORMAT =
  /torrent|metadata|jpeg|jpg|png|gif|text|xml|json|video|mpeg4|mp4|pdf|epub|mobi|subtitle|srt|vtt|collection|logo|sqlite/i;

/** Prefers full-quality mp3s over previews, samples and derived junk. */
export function scoreArchiveFile(name: string): number {
  const lower = name.toLowerCase();
  let score = 0;
  if (lower.endsWith('.mp3')) score += 10;
  if (/_64kb|64kb|_samples|samples|preview/.test(lower)) score -= 20;
  if (/spectrogram|waveform|_meta|_files|_archive|cue|\.log|\.m3u|\.pls/.test(lower)) score -= 50;
  return score;
}

export type DownloadQualityPreference = 'standard' | 'high' | 'lossless';

/**
 * Container preference per quality tier. These are preferences, not promises:
 * a source is never rejected for its format, only ordered by it.
 */
const QUALITY_EXT_ORDER: Record<DownloadQualityPreference, readonly string[]> = {
  lossless: ['flac', 'wav', 'm4a', 'opus', 'ogg', 'mp3', 'webm', 'aac'],
  high: ['m4a', 'opus', 'ogg', 'mp3', 'flac', 'wav', 'webm', 'aac'],
  standard: ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'webm', 'flac', 'wav'],
};

/** Rank bonus for a file whose container matches the requested quality tier. */
export function qualityFileBonus(name: string, quality?: DownloadQualityPreference): number {
  if (!quality) return 0;
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1]?.toLowerCase();
  if (!ext) return 0;
  const order = QUALITY_EXT_ORDER[quality];
  const index = order.indexOf(ext);
  return index < 0 ? 0 : (order.length - index) * 4;
}

function isArchiveAudioFile(file: ArchiveFile): boolean {
  return (
    typeof file.name === 'string' &&
    ARCHIVE_AUDIO_EXT.test(file.name) &&
    !ARCHIVE_NON_AUDIO_FORMAT.test(file.format ?? '')
  );
}

export function pickArchiveFile(
  files: ArchiveFile[],
  quality?: DownloadQualityPreference
): { name: string } | null {
  const candidates = (files ?? []).filter(isArchiveAudioFile);
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      scoreArchiveFile(b.name!) +
      qualityFileBonus(b.name!, quality) -
      (scoreArchiveFile(a.name!) + qualityFileBonus(a.name!, quality))
  );
  return { name: candidates[0].name! };
}

/** Archive length fields are either seconds ("176.17") or clock ("3:18"). */
export function parseArchiveLength(value: string | number | undefined): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : 0;
  }
  const text = (value ?? '').trim();
  if (!text) return 0;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const parts = text.split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  return 0;
}

function archiveText(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join(', ') : (value ?? '').trim();
}

function archiveCandidateTitle(file: ArchiveFile): string {
  const explicit = file.title?.trim();
  if (explicit) return explicit;
  return (file.name ?? '')
    .replace(/\.[^.]+$/, '')
    .replace(/^\s*\d+\s*[-._]\s*/, '')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function archiveCandidateArtist(file: ArchiveFile, itemArtist: string): string {
  return archiveText(file.artist) || archiveText(file.creator) || itemArtist;
}

export interface ArchiveFilePick {
  file: ArchiveFile;
  durationMs: number;
}

export interface RankedArchivePick {
  pick: ArchiveFilePick;
  score: number;
}

/**
 * Ranks every usable file of an Archive item. All candidates are inspected;
 * only files that pass the hard identity/permission gates are scored.
 */
export function rankArchiveTracks(
  files: ArchiveFile[] | undefined,
  track: CanonicalTrack,
  itemTitles: readonly string[] = [],
  itemArtist = '',
  quality?: DownloadQualityPreference,
  permission?: DownloadPermission
): RankedArchivePick[] {
  const request = {
    title: track.title,
    artist: track.artists[0]?.name ?? '',
    durationMs: track.durationMs > 0 ? track.durationMs : null,
  };
  // A containing item that names an unrequested version ("Best Cover Ever",
  // "Live at Wembley") disqualifies all of its files.
  const itemRejected = itemTitles.some((itemTitle) => {
    if (!itemTitle) return false;
    const match = matchVariantIdentity(track.title, itemTitle);
    return (
      match.status === 'mismatch' &&
      (match.reason === 'unrequested_variant' ||
        match.reason === 'missing_requested_variant' ||
        match.reason === 'different_other_variant')
    );
  });
  if (itemRejected) return [];

  return (files ?? [])
    .filter(isArchiveAudioFile)
    .map((file) => {
      const durationMs = parseArchiveLength(file.length);
      const identity: DownloadCandidateIdentity = {
        title: archiveCandidateTitle(file),
        artist: archiveCandidateArtist(file, itemArtist),
        durationMs,
        provider: 'archive',
        mimeType: archiveMimeType(file.name ?? ''),
        itemTitles,
        qualityRank: Math.max(
          0,
          Math.round(
            (scoreArchiveFile(file.name ?? '') + qualityFileBonus(file.name ?? '', quality)) / 4
          )
        ),
        reliability: 0.7,
        permission,
        url: file.name,
      };
      return {
        evaluation: evaluateDownloadCandidate(request, identity),
        pick: { file, durationMs },
      };
    })
    .filter((entry) => entry.evaluation.accepted)
    .map((entry) => ({ pick: entry.pick, score: entry.evaluation.score }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Selects the file inside an Archive item that is actually the requested
 * track. Multi-track items are common (albums, compilations, radio shows), so
 * choosing the first playable file is not acceptable.
 */
export function pickArchiveTrack(
  files: ArchiveFile[] | undefined,
  track: CanonicalTrack,
  itemTitles: readonly string[] = [],
  itemArtist = '',
  quality?: DownloadQualityPreference,
  permission?: DownloadPermission
): ArchiveFilePick | null {
  return (
    rankArchiveTracks(files, track, itemTitles, itemArtist, quality, permission)[0]?.pick ?? null
  );
}

function archiveMimeType(name: string): string {
  if (/\.(ogg|oga|opus)$/i.test(name)) return 'audio/ogg';
  if (/\.(m4a|mp4)$/i.test(name)) return 'audio/mp4';
  if (/\.flac$/i.test(name)) return 'audio/flac';
  if (/\.wav$/i.test(name)) return 'audio/wav';
  if (/\.webm$/i.test(name)) return 'audio/webm';
  return 'audio/mpeg';
}

async function archiveSearchDocs(title: string, artist: string): Promise<ArchiveDoc[]> {
  // Fielded queries only. The old bare `"${title}"` text fallback matched
  // descriptions and reviews too — that is how news broadcasts and unrelated
  // compilations got saved as songs. `title:` (item title) is still fielded,
  // so a title-only attempt cannot drift into description matches.
  //
  // Quotes/backslashes would break out of the fielded query and can turn a
  // title into an arbitrary Lucene expression. They carry no useful signal for
  // a song search, so strip them before interpolating.
  const clean = (value: string) => value.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const safeArtist = clean(artist);
  // Variant-preserving query first, then the base title for recall. The file
  // matcher still enforces the requested variant, so a broader search can
  // never save the wrong version.
  const primaryTitle = clean(searchTitle(title));
  const baseTitle = clean(parseVariantIdentity(title).baseTitle);
  const safeTitles =
    baseTitle && baseTitle.toLowerCase() !== primaryTitle.toLowerCase()
      ? [primaryTitle, baseTitle].filter(Boolean)
      : [primaryTitle].filter(Boolean);
  if (safeTitles.length === 0) return [];
  // Both queries are collected: an artist-scoped search that returns an item
  // with no matching file must not hide a better title-only hit.
  const queries: string[] = [];
  for (const safeTitle of safeTitles) {
    if (safeArtist) queries.push(`title:"${safeTitle}" AND creator:"${safeArtist}"`);
    queries.push(`title:"${safeTitle}"`);
  }
  const docs: ArchiveDoc[] = [];
  const seen = new Set<string>();
  let lastError: unknown = null;
  for (const q of queries) {
    try {
      const search = await providerFetchJson<{ response?: { docs?: ArchiveDoc[] } }>(
        `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`${q} AND mediatype:audio`)}&fl[]=identifier&fl[]=title&fl[]=creator&rows=5&output=json`
      );
      for (const doc of search.response?.docs ?? []) {
        if (!doc.identifier || seen.has(doc.identifier)) continue;
        seen.add(doc.identifier);
        docs.push(doc);
        // The cap leaves room for the title-only query even when the
        // artist-scoped one is full of albums/covers.
        if (docs.length >= 10) return docs;
      }
    } catch (err) {
      lastError = err;
    }
  }
  // A failed query cannot be interpreted as "no such recording". Propagate
  // the outage so callers retry instead of caching a 20-minute false miss and
  // telling a bulk import there is no licensed source.
  if (lastError && docs.length === 0) throw lastError;
  return docs;
}

export async function findArchiveSource(
  track: CanonicalTrack,
  quality?: DownloadQualityPreference,
  excludeUrls: ReadonlySet<string> = new Set()
): Promise<LocalDownloadSource | null> {
  const title = searchTitle(track.title);
  if (!title) return null;
  const artist = track.artists[0]?.name ?? '';
  const docs = await archiveSearchDocs(title, artist);
  if (docs.length === 0) return null;
  // Fetch item metadata concurrently: a miss must not spend 10 sequential
  // timeouts before the engine tier gets a turn. Results are evaluated in
  // search relevance order, so the first usable doc still wins.
  const settled = await Promise.allSettled(
    docs.map((doc) =>
      providerFetchJson<ArchiveMetadata>(
        `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`
      )
    )
  );
  let best: {
    url: string;
    mimeType: string;
    score: number;
    permission: DownloadPermission;
  } | null = null;
  let deniedPermission: DownloadPermission | null = null;
  let firstMetadataError: unknown = null;
  for (let i = 0; i < docs.length; i += 1) {
    const result = settled[i];
    if (result.status !== 'fulfilled') {
      firstMetadataError ??= result.reason;
      continue;
    }
    const doc = docs[i];
    const meta = result.value;
    try {
      const itemTitles = [meta.metadata?.title, doc.title].filter(
        (itemTitle): itemTitle is string => Boolean(itemTitle)
      );
      const itemArtist =
        archiveText(meta.metadata?.artist) ||
        archiveText(meta.metadata?.creator) ||
        archiveText(doc.creator);
      // Missing license metadata stays unknown: it is never treated as
      // permission. A restrictive declared license is reported as such.
      const permission = permissionFromLicenseUrl(meta.metadata?.licenseurl, {
        provider: 'Internet Archive',
      });
      // Every usable file of every item is inspected; the best-scoring one
      // wins instead of the first item that happens to contain a match.
      const ranked = rankArchiveTracks(
        meta.files,
        track,
        itemTitles,
        itemArtist,
        quality,
        permission
      );
      // Did a recording match on identity alone? Rights are then the only
      // reason it was refused, which is what the user must be told.
      if (ranked.length === 0 && !permissionAllowsDownload(permission)) {
        const identityOnly = rankArchiveTracks(meta.files, track, itemTitles, itemArtist, quality, {
          state: 'verified_permitted',
        });
        if (identityOnly.length > 0) {
          deniedPermission = deniedPermission
            ? strongestPermission([deniedPermission, permission])
            : permission;
        }
        continue;
      }
      const top = ranked.find((entry) => {
        const name = entry.pick.file.name;
        if (!name) return false;
        return !excludeUrls.has(
          `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(name)}`
        );
      });
      if (!top?.pick.file.name) continue;
      if (best && top.score <= best.score) continue;
      best = {
        url: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(top.pick.file.name)}`,
        mimeType: archiveMimeType(top.pick.file.name),
        score: top.score,
        permission,
      };
    } catch {
      // A malformed item is a definitive miss for that item, not an outage.
      continue;
    }
  }
  if (best) {
    return {
      url: best.url,
      provider: 'archive',
      mimeType: best.mimeType,
      // Full expected duration: the downloader probes the finished file
      // and rejects lengths that do not match this track.
      expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
      permission: best.permission,
    };
  }
  // A recording existed but its rights are not established: that is a
  // permanent, explainable outcome, not a transient provider outage.
  if (deniedPermission) throw new DownloadPermissionError(deniedPermission);
  // Some item could not be inspected, so a null result is not a proven miss.
  // Surface the outage rather than caching it as "no licensed source".
  if (firstMetadataError) throw firstMetadataError;
  return null;
}

// --- Jamendo (needs client id) -------------------------------------------------

interface JamendoTrack {
  audio?: string;
  name?: string;
  artist_name?: string;
  duration?: number;
  license_ccurl?: string;
}

interface JamendoResponse {
  results?: JamendoTrack[];
}

export async function findJamendoSource(
  track: CanonicalTrack,
  clientId: string,
  excludeUrls: ReadonlySet<string> = new Set()
): Promise<LocalDownloadSource | null> {
  if (!clientId) return null;
  const title = searchTitle(track.title);
  if (!title) return null;
  const json = await providerFetchJson<JamendoResponse>(
    `https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(clientId)}&format=json&limit=5&namesearch=${encodeURIComponent(searchQuery(track))}&audioformat=mp32`
  );
  // Validate and rank every hit before trusting any of them.
  const byUrl = new Map<string, JamendoTrack>();
  const request = {
    title: track.title,
    artist: track.artists[0]?.name ?? '',
    durationMs: track.durationMs > 0 ? track.durationMs : null,
  };
  const ranked = rankDownloadCandidates(
    request,
    (json.results ?? []).flatMap((hit) => {
      if (!hit.audio || !hit.name) return [];
      byUrl.set(hit.audio, hit);
      return [
        {
          title: hit.name,
          artist: hit.artist_name,
          durationMs: (hit.duration ?? 0) > 0 ? Math.round(hit.duration! * 1000) : 0,
          provider: 'jamendo',
          mimeType: 'audio/mpeg',
          reliability: 0.8,
          qualityRank: 6,
          permission: PERMITTED_FOR_IDENTITY_RANKING,
          url: hit.audio,
        },
      ];
    })
  );
  const best = ranked.find((entry) => !excludeUrls.has(entry.candidate.url ?? ''))?.candidate.url;
  if (!best) return null;
  return {
    url: best,
    provider: 'jamendo',
    mimeType: 'audio/mpeg',
    expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
    permission: permissionFromLicenseUrl(byUrl.get(best)?.license_ccurl, {
      provider: 'Jamendo',
    }),
  };
}

// --- Free Music Archive (needs api key) ------------------------------------------

interface FmaTrack {
  track_url?: string;
  track_file?: string;
  title?: string;
  track_title?: string;
  artist_name?: string;
  artist?: string;
  duration?: number;
  license_url?: string;
}

interface FmaResponse {
  dataset?: FmaTrack[];
}

export async function findFmaSource(
  track: CanonicalTrack,
  apiKey: string,
  excludeUrls: ReadonlySet<string> = new Set()
): Promise<LocalDownloadSource | null> {
  if (!apiKey) return null;
  const title = searchTitle(track.title);
  if (!title) return null;
  const json = await providerFetchJson<FmaResponse>(
    `https://freemusicarchive.org/api/v1/tracks.json?api_key=${encodeURIComponent(apiKey)}&search=${encodeURIComponent(searchQuery(track))}&limit=5`
  );
  // Field names vary slightly across FMA API responses — read defensively.
  const request = {
    title: track.title,
    artist: track.artists[0]?.name ?? '',
    durationMs: track.durationMs > 0 ? track.durationMs : null,
  };
  const ranked = rankDownloadCandidates(
    request,
    (json.dataset ?? []).flatMap((hit) => {
      const url = hit.track_file ?? hit.track_url;
      const hitTitle = hit.title ?? hit.track_title;
      if (!url || !hitTitle) return [];
      return [
        {
          title: hitTitle,
          artist: hit.artist_name ?? hit.artist,
          durationMs: (hit.duration ?? 0) > 0 ? Math.round(hit.duration! * 1000) : 0,
          provider: 'fma',
          mimeType: 'audio/mpeg',
          reliability: 0.7,
          qualityRank: 5,
          permission: PERMITTED_FOR_IDENTITY_RANKING,
          url,
        },
      ];
    })
  );
  const best = ranked.find((entry) => !excludeUrls.has(entry.candidate.url ?? ''))?.candidate.url;
  if (!best) return null;
  return {
    url: best,
    provider: 'fma',
    mimeType: 'audio/mpeg',
    expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
    permission: permissionFromLicenseUrl(
      (json.dataset ?? []).find((hit) => (hit.track_file ?? hit.track_url) === best)?.license_url,
      { provider: 'Free Music Archive' }
    ),
  };
}

/**
 * Audius is a free, artist-uploaded catalog. The stream endpoint redirects
 * to the actual audio file, so the normal transfer/validation/publication
 * path applies unchanged. Last direct source: it only runs when the id is
 * known and the earlier licensed sources missed.
 */
export async function findAudiusSource(
  track: CanonicalTrack,
  excludeUrls: ReadonlySet<string> = new Set()
): Promise<LocalDownloadSource | null> {
  const id = track.providerIds.audiusPublicId;
  if (!id) return null;
  if (track.providerMetadata?.audiusStreamable === false) return null;
  const url = audius.streamUrl(id);
  if (excludeUrls.has(url)) return null;
  return {
    url,
    provider: 'audius',
    mimeType: 'audio/mpeg',
    expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
    // A stream URL is not download authorization: only the artist-enabled
    // download flag (or a declared permissive license) makes this permitted.
    permission: permissionFromTrackMetadata(track),
  };
}
