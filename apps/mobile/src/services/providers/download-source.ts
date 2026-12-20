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

export interface LocalDownloadSource {
  url: string;
  provider: 'archive' | 'jamendo' | 'fma' | 'audius';
  mimeType: string;
  /** Expected duration in ms when known (minimum-acceptance guard). */
  expectedDurationMs?: number;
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

/** Keeps requested variant groups like "(Live)"/"[Radio Edit]" but drops alt titles. */
const SEARCH_VARIANT_WORD =
  /\b(?:remix|edit|mix|version|rework|instrumental|acoustic|demo|live|radio|extended)(?:s|es|ed|ing)?\b/i;

export function searchTitle(title: string): string {
  return title
    .trim()
    .replace(/\s*(\([^)]*\)|\[[^\]]*\])/g, (group) =>
      SEARCH_VARIANT_WORD.test(group) ? group : ''
    )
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
// an alteration the engine tier would have refused. Boundary-safe matching:
// words that merely CONTAIN a tag ("Stayin' Alive" ⊃ "live") are not variants;
// plurals/derivatives ("remastered", "remixes", "edits") still are.
const TOKEN_SUFFIXES = new Set(['s', 'es', 'ed', 'ing']);

function hasTag(normalizedText: string, rawTag: string): boolean {
  const tag = normalizeForMatch(rawTag);
  if (!tag) return false;
  if (tag.includes(' ')) return ` ${normalizedText} `.includes(` ${tag} `);
  return normalizedText
    .split(' ')
    .some(
      (token) =>
        token === tag ||
        (token.length > tag.length &&
          token.startsWith(tag) &&
          TOKEN_SUFFIXES.has(token.slice(tag.length)))
    );
}

const FORBIDDEN_VARIANT_TAGS = [
  'sped up',
  'spedup',
  'sped-up',
  'slowed',
  'slow + reverb',
  'slowed + reverb',
  'reverb',
  'nightcore',
  'daycore',
  '8d audio',
  '8d',
  'loop',
  '1 hour',
  '10 hour',
  'hour loop',
  'hour version',
  'karaoke',
  'instrumental',
  'cover',
  'tribute',
  'in the style of',
  'made famous by',
  'mashup',
  'bootleg',
  'tiktok version',
  'tiktok remix',
  // Live recordings (crowd noise, different timing) break lyrics sync and
  // are never what "the song" means unless explicitly requested.
  'live',
  'unplugged',
  'in concert',
] as const;

/** True when the result is a labeled variant the query did not ask for. */
export function hasForbiddenVariant(query: string, resultTitle: string): boolean {
  const q = normalizeForMatch(query);
  const r = normalizeForMatch(resultTitle);
  return FORBIDDEN_VARIANT_TAGS.some((tag) => hasTag(r, tag) && !hasTag(q, tag));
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
 * Save-only variant tags. Unlike playback, a download must not fall back to a
 * different arrangement; a remix/acoustic/demo is accepted only when the
 * selected title explicitly names that arrangement. (The shared
 * [hasForbiddenVariant] covers the heavier alterations used by both paths.)
 */
const DOWNLOAD_ONLY_VARIANT_TAGS = ['remix', 'acoustic', 'demo', 'rework'] as const;

function hasForbiddenDownloadVariant(query: string, resultTitle: string): boolean {
  if (hasForbiddenVariant(query, resultTitle)) return true;
  const q = normalizeForMatch(query);
  const r = normalizeForMatch(resultTitle);
  return DOWNLOAD_ONLY_VARIANT_TAGS.some((tag) => hasTag(r, tag) && !hasTag(q, tag));
}

/** The selected title asked for a version, but the file is a different one. */
function missingRequestedDownloadVariant(title: string, resultTitle: string): boolean {
  const q = normalizeForMatch(title);
  const r = normalizeForMatch(resultTitle);
  return DOWNLOAD_ONLY_VARIANT_TAGS.some((tag) => hasTag(q, tag) && !hasTag(r, tag));
}

/**
 * Acceptance gate for a file we are about to save. Stricter than
 * [validateSearchHit]: variant labels on either the candidate title or the
 * containing item are refused, and the duration must be close (not merely
 * within 0.8-1.25x).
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
  const queryText = `${artist} ${title}`;
  if (hasForbiddenDownloadVariant(queryText, resultTitle)) return false;
  for (const itemTitle of itemTitles) {
    if (itemTitle && hasForbiddenDownloadVariant(queryText, itemTitle)) return false;
  }
  if (!titleMatchesDownload(title, resultTitle)) return false;
  if (missingRequestedDownloadVariant(title, resultTitle)) return false;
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
  quality?: DownloadQualityPreference
): ArchiveFilePick | null {
  const title = searchTitle(track.title);
  if (!title) return null;
  const artist = track.artists[0]?.name ?? '';
  const expectedMs = track.durationMs > 0 ? track.durationMs : null;
  const qTitle = normalizeForMatch(title);

  const candidates = (files ?? [])
    .filter(isArchiveAudioFile)
    .map((file) => {
      const resultTitle = archiveCandidateTitle(file);
      const resultArtist = archiveCandidateArtist(file, itemArtist);
      const durationMs = parseArchiveLength(file.length);
      return { file, resultTitle, resultArtist, durationMs };
    })
    .filter((candidate) =>
      validateDownloadHit(
        title,
        artist,
        candidate.resultTitle,
        candidate.resultArtist,
        candidate.durationMs,
        expectedMs,
        itemTitles
      )
    );

  if (candidates.length === 0) return null;

  const scored = candidates.map((candidate) => {
    const rTitle = normalizeForMatch(candidate.resultTitle);
    const titleScore =
      qTitle && rTitle
        ? rTitle === qTitle
          ? 100
          : rTitle.includes(qTitle) || qTitle.includes(rTitle)
            ? 82
            : Math.round(tokenSimilarityForMatch(rTitle, qTitle) * 75)
        : 0;
    const artistScore = matchesArtist(artist, candidate.resultArtist) ? 25 : 0;
    const durationScore =
      expectedMs && candidate.durationMs > 0
        ? Math.max(
            0,
            25 - Math.round((Math.abs(candidate.durationMs - expectedMs) / expectedMs) * 100)
          )
        : 0;
    return {
      pick: { file: candidate.file, durationMs: candidate.durationMs },
      score:
        titleScore +
        artistScore +
        durationScore +
        scoreArchiveFile(candidate.file.name ?? '') +
        qualityFileBonus(candidate.file.name ?? '', quality),
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].pick;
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
  const safeTitle = title.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const safeArtist = artist.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!safeTitle) return [];
  // Both queries are collected: an artist-scoped search that returns an item
  // with no matching file must not hide a better title-only hit.
  const queries = safeArtist
    ? [`title:"${safeTitle}" AND creator:"${safeArtist}"`, `title:"${safeTitle}"`]
    : [`title:"${safeTitle}"`];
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
  quality?: DownloadQualityPreference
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
      const picked = pickArchiveTrack(meta.files, track, itemTitles, itemArtist, quality);
      if (!picked?.file.name) continue;
      return {
        url: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(picked.file.name)}`,
        provider: 'archive',
        mimeType: archiveMimeType(picked.file.name),
        // Full expected duration: the downloader probes the finished file
        // and rejects lengths that do not match this track.
        expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
      };
    } catch {
      // A malformed item is a definitive miss for that item, not an outage.
      continue;
    }
  }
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
}

interface JamendoResponse {
  results?: JamendoTrack[];
}

export async function findJamendoSource(
  track: CanonicalTrack,
  clientId: string
): Promise<LocalDownloadSource | null> {
  if (!clientId) return null;
  const title = searchTitle(track.title);
  if (!title) return null;
  const json = await providerFetchJson<JamendoResponse>(
    `https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(clientId)}&format=json&limit=5&namesearch=${encodeURIComponent(searchQuery(track))}&audioformat=mp32`
  );
  // Validate before trusting any result — the old code took results[0]
  // blindly. name/artist_name/duration come standard on the tracks endpoint.
  const expectedMs = track.durationMs > 0 ? track.durationMs : null;
  let best: { score: number; url: string } | null = null;
  for (const hit of json.results ?? []) {
    if (!hit.audio || !hit.name) continue;
    const hitMs = (hit.duration ?? 0) > 0 ? Math.round(hit.duration! * 1000) : 0;
    if (
      !validateDownloadHit(
        title,
        track.artists[0]?.name ?? '',
        hit.name,
        hit.artist_name,
        hitMs,
        expectedMs
      )
    ) {
      continue;
    }
    const score = hitMs > 0 && expectedMs ? -Math.abs(hitMs - expectedMs) : 0;
    if (!best || score > best.score) best = { score, url: hit.audio };
  }
  if (!best) return null;
  return {
    url: best.url,
    provider: 'jamendo',
    mimeType: 'audio/mpeg',
    expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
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
}

interface FmaResponse {
  dataset?: FmaTrack[];
}

export async function findFmaSource(
  track: CanonicalTrack,
  apiKey: string
): Promise<LocalDownloadSource | null> {
  if (!apiKey) return null;
  const title = searchTitle(track.title);
  if (!title) return null;
  const json = await providerFetchJson<FmaResponse>(
    `https://freemusicarchive.org/api/v1/tracks.json?api_key=${encodeURIComponent(apiKey)}&search=${encodeURIComponent(searchQuery(track))}&limit=5`
  );
  // Field names vary slightly across FMA API responses — read defensively.
  const expectedMs = track.durationMs > 0 ? track.durationMs : null;
  let best: { score: number; url: string } | null = null;
  for (const hit of json.dataset ?? []) {
    const url = hit.track_file ?? hit.track_url;
    const hitTitle = hit.title ?? hit.track_title;
    if (!url || !hitTitle) continue;
    const durationSec = hit.duration ?? 0;
    const hitMs = durationSec > 0 ? Math.round(durationSec * 1000) : 0;
    if (
      !validateDownloadHit(
        title,
        track.artists[0]?.name ?? '',
        hitTitle,
        hit.artist_name ?? hit.artist,
        hitMs,
        expectedMs
      )
    ) {
      continue;
    }
    const score = hitMs > 0 && expectedMs ? -Math.abs(hitMs - expectedMs) : 0;
    if (!best || score > best.score) best = { score, url };
  }
  if (!best) return null;
  return {
    url: best.url,
    provider: 'fma',
    mimeType: 'audio/mpeg',
    expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
  };
}

/**
 * Audius is a free, artist-uploaded catalog. The stream endpoint redirects
 * to the actual audio file, so the normal transfer/validation/publication
 * path applies unchanged. Last direct source: it only runs when the id is
 * known and the earlier licensed sources missed.
 */
export async function findAudiusSource(track: CanonicalTrack): Promise<LocalDownloadSource | null> {
  const id = track.providerIds.audiusPublicId;
  if (!id) return null;
  if (track.providerMetadata?.audiusStreamable === false) return null;
  return {
    url: audius.streamUrl(id),
    provider: 'audius',
    mimeType: 'audio/mpeg',
    expectedDurationMs: track.durationMs > 0 ? track.durationMs : undefined,
  };
}
