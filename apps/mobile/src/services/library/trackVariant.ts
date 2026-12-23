/**
 * Structured track-variant identity.
 *
 * A title is not just a string: "(Slowed + Reverb)", "- Slowed and Reverb" and
 * "[Slowed & Reverb]" describe the same altered recording, while "Remaster"
 * and "Remix" describe completely different things. Substring matching cannot
 * tell those apart, so every download decision (search, candidate ranking,
 * strict native matching, cache keys) goes through this model.
 *
 * The Kotlin mirror is SincTrackVariant.kt. Both sides must agree; the fixture
 * tables in trackVariant.test.ts and SincTrackVariantTest.kt are kept in sync
 * deliberately.
 */

/** Every variant the identity model can distinguish. */
export type VariantKind =
  | 'remix'
  | 'slowed'
  | 'reverb'
  | 'sped_up'
  | 'nightcore'
  | 'daycore'
  | 'live'
  | 'acoustic'
  | 'instrumental'
  | 'extended'
  | 'radio_edit'
  | 'demo'
  | 'remaster'
  | 'other';

export interface VariantIdentity {
  /** Title with every recognized/noise annotation removed, normalized. */
  baseTitle: string;
  /** Variant kinds present. Empty means the plain/original recording. */
  kinds: ReadonlySet<VariantKind>;
  /** A remix explicitly credited as official/label-sanctioned. */
  officialRemix: boolean;
  /** Recognized labels in normalized form, e.g. ["slowed", "reverb"]. */
  labels: string[];
  /** Explicitly identified versions we could not map ("piano version"). */
  otherLabels: string[];
  /** Labels we could not classify at all ("special mystery treatment"). */
  unknownLabels: string[];
  /**
   * Version-like text we could not prove. Strict matching must treat this
   * candidate as uncertain, never as an exact match.
   */
  uncertain: boolean;
}

export type VariantMismatchReason =
  | 'missing_requested_variant'
  | 'unrequested_variant'
  | 'unrecognized_requested_variant'
  | 'unrecognized_candidate_variant'
  | 'official_remix_unproven'
  | 'different_other_variant';

export interface VariantMatchResult {
  status: 'match' | 'mismatch' | 'uncertain';
  requested: VariantIdentity;
  candidate: VariantIdentity;
  reason?: VariantMismatchReason;
  missing?: VariantKind[];
  extra?: VariantKind[];
}

/** Lowercase, fold diacritics/Arabic visual twins, punctuation to spaces. */
export function normalizeVariantText(input: string): string {
  return String(input ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[\u0629\u06C0\u06C2]/g, '\u0647')
    .replace(/[\u0649\u06CC\u06C1\u06D2]/g, '\u064A')
    .replace(/\u0640/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function words(input: string): string[] {
  return normalizeVariantText(input).split(' ').filter(Boolean);
}

/** Words that only join a compound label; they are not variants themselves. */
const CONNECTORS = new Set(['and', 'with', 'plus', 'version', 'the', 'a', 'of']);

/** Annotation groups that are metadata noise, never a different recording. */
const NOISE_PATTERNS = [
  /\bofficial\s+(audio|video|music\s+video|visualizer)\b/,
  /\b(lyrics?|lyric\s+video)\b/,
  /\bmusic\s+video\b/,
  /\bvisuali[sz]er\b/,
  /\b(audio|video|mv)\b/,
  /\b(feat|ft|featuring|prod)\b/,
  /\bhd|4k|uhd\b/,
  /\bexplicit\b/,
  /\bclean\s+version\b/,
  /\btopic\b/,
];

/** One bracketed/hyphenated label after classification. */
interface LabelClassification {
  kinds: Set<VariantKind>;
  officialRemix: boolean;
  other?: string;
  /** Unrecognized label text, preserved instead of being discarded. */
  unknown?: string;
  recognized: boolean;
  /** Version-ish text that could not be mapped: strict matching is uncertain. */
  uncertain: boolean;
  /** Metadata noise that should be dropped from the base title. */
  noise: boolean;
}

/**
 * Bracketed text that describes a release, not a recording ("Deluxe
 * Edition", "From the Movie"). It may be dropped without changing identity.
 */
const RELEASE_ANNOTATION =
  /\b(deluxe|edition|bonus|expanded|anniversary|special|limited|collector|soundtrack|ost|from|motion picture|series|single|ep|lp|disc|volume|vol|track)\b/;

function classifyLabel(raw: string): LabelClassification {
  const text = normalizeVariantText(raw);
  const tokens = text.split(' ').filter(Boolean);
  const kinds = new Set<VariantKind>();
  let officialRemix = false;
  let other: string | undefined;
  let unknown: string | undefined;
  let recognized = false;
  let uncertain = false;
  let noise = false;
  if (!text) return { kinds, officialRemix, other, recognized, uncertain, noise: true };

  const has = (...phrases: string[]): boolean =>
    phrases.some((phrase) => ` ${text} `.includes(` ${phrase} `));
  const tokenSet = new Set(tokens);
  const hasToken = (token: string): boolean =>
    tokens.some(
      (t) =>
        t === token ||
        (t.length > token.length &&
          t.startsWith(token) &&
          ['s', 'es', 'ed', 'ing'].includes(t.slice(token.length)))
    );

  // Speed/pitch family. Order matters: "slowed + reverb" is both, while
  // nightcore/daycore are distinct recordings (not plain sped/slowed).
  // "Slow" alone is a real title word ("Slow Dancing"); only the explicit
  // slowed forms count, or "slow" when a reverb/version qualifier proves it.
  if (hasToken('slowed') || has('slowed down', 'slow reverb', 'slow version')) {
    kinds.add('slowed');
  }
  if (hasToken('reverb') || has('with reverb')) kinds.add('reverb');
  if (has('sped up', 'speed up', 'spedup', 'speedup', 'sped-up') || hasToken('sped')) {
    kinds.add('sped_up');
  }
  if (hasToken('nightcore')) {
    kinds.delete('sped_up');
    kinds.delete('slowed');
    kinds.delete('reverb');
    kinds.add('nightcore');
  }
  if (hasToken('daycore')) {
    kinds.delete('slowed');
    kinds.delete('reverb');
    kinds.add('daycore');
  }
  if (has('live at', 'live from', 'live in', 'in concert') || hasToken('live')) {
    kinds.add('live');
  }
  if (hasToken('acoustic') || hasToken('unplugged') || hasToken('stripped')) {
    kinds.add('acoustic');
  }
  if (hasToken('instrumental') || hasToken('instrumentals') || hasToken('inst')) {
    kinds.add('instrumental');
  }
  if (hasToken('extended') || has('long version')) kinds.add('extended');
  if (has('radio edit', 'radio version', 'radio mix', 'single edit', 'short edit')) {
    kinds.add('radio_edit');
  }
  if (hasToken('demo')) kinds.add('demo');
  if (hasToken('remaster') || hasToken('remastered') || has('digital remaster')) {
    kinds.add('remaster');
  }
  if (hasToken('remix') || hasToken('rmx') || hasToken('remixes')) {
    kinds.add('remix');
    if (hasToken('official') || has('label remix')) officialRemix = true;
  }

  // Neutral qualifiers: they describe the same recording/master, not an edit.
  const neutral =
    has(
      'album version',
      'album mix',
      'original mix',
      'original version',
      'studio version',
      'main version',
      'standard version'
    ) ||
    (tokenSet.has('original') && !kinds.has('remix'));

  if (kinds.size > 0) {
    recognized = true;
    if (kinds.has('remix') && tokens.includes('official')) officialRemix = true;
  } else if (neutral) {
    // Explicitly the plain recording: recognized, but adds no variant kind.
    recognized = true;
  } else {
    // Explicitly named version we do not model (piano/orchestral/dub/VIP/8D/
    // karaoke/bootleg...). It is a real alternate recording, never the plain
    // song, so it becomes an `other` variant whose label must match exactly.
    const versionish = tokens.some((t) =>
      [
        'version',
        'mix',
        'edit',
        'remix',
        'live',
        'demo',
        'acoustic',
        'instrumental',
        'extended',
        'radio',
        'slowed',
        'reverb',
        'sped',
        'nightcore',
        'daycore',
        'remaster',
        'orchestral',
        'piano',
        'dub',
        'club',
        'vip',
        'bootleg',
        'mashup',
        'cover',
        'karaoke',
        '8d',
        'loop',
        'rework',
        'flip',
        'session',
        'take',
        'tribute',
        'parody',
        'lullaby',
        'choir',
        'acapella',
        'a cappella',
      ].some(
        (word) =>
          t === word ||
          (t.length > word.length &&
            t.startsWith(word) &&
            ['s', 'es', 'ed', 'ing'].includes(t.slice(word.length)))
      )
    );
    if (versionish) {
      other = text;
      kinds.add('other');
      recognized = true;
    }
  }

  // A label that is only connectors ("+", "and") carries no information.
  if (!recognized) {
    if (tokens.every((t) => CONNECTORS.has(t))) {
      noise = true;
    } else if (NOISE_PATTERNS.some((pattern) => pattern.test(text))) {
      // "Official Audio", "Music Video", "feat. X": metadata, not a recording.
      noise = true;
    } else if (RELEASE_ANNOTATION.test(text)) {
      // Release metadata ("Deluxe Edition", "From the Movie"): dropping it
      // cannot change which recording this is.
      noise = true;
    } else {
      // We cannot prove this label does not change the recording. Preserve it
      // and mark the identity uncertain instead of silently discarding it.
      unknown = text;
      uncertain = true;
    }
  }
  return { kinds, officialRemix, other, unknown, recognized, uncertain, noise };
}

/** True when a label names a real variant (used to keep it in search queries). */
export function hasVariantLabel(raw: string): boolean {
  const classification = classifyLabel(raw);
  return classification.recognized && classification.kinds.size > 0;
}

const GROUP_RE = /(\([^)]*\)|\[[^\]]*\])/g;
const DASH_SPLIT = /\s+[-\u2013\u2014]\s+/;

function mergeLabel(identity: MutableIdentity, classification: LabelClassification): void {
  for (const kind of classification.kinds) identity.kinds.add(kind);
  if (classification.officialRemix) identity.officialRemix = true;
  if (classification.other) identity.otherLabels.push(classification.other);
  if (classification.unknown) identity.unknownLabels.push(classification.unknown);
  if (classification.uncertain) identity.uncertain = true;
}

interface MutableIdentity {
  kinds: Set<VariantKind>;
  officialRemix: boolean;
  otherLabels: string[];
  unknownLabels: string[];
  labels: string[];
  uncertain: boolean;
}

/** Strong variant words used by the unbracketed trailing-label scan. */
const TRAILING_VARIANT_WORDS = new Set([
  'remix',
  'rmx',
  'remixes',
  'slowed',
  'reverb',
  'sped',
  'up',
  'down',
  'speed',
  'nightcore',
  'daycore',
  'live',
  'acoustic',
  'instrumental',
  'extended',
  'radio',
  'edit',
  'demo',
  'remaster',
  'remastered',
  'version',
  'mix',
]);

/**
 * Parses a title into its base identity and structured variant set.
 * Parentheses, square brackets, hyphenated suffixes and bare trailing labels
 * are all understood, including compound labels in any order.
 */
export function parseVariantIdentity(title: string): VariantIdentity {
  let remaining = String(title ?? '');
  const identity: MutableIdentity = {
    kinds: new Set(),
    officialRemix: false,
    otherLabels: [],
    unknownLabels: [],
    labels: [],
    uncertain: false,
  };

  // 1. Bracketed groups anywhere: "(Slowed + Reverb)", "[Official Remix]".
  //    Every group leaves the base title; unrecognized ones are preserved as
  //    identity uncertainty rather than silently dropped.
  remaining = remaining.replace(GROUP_RE, (whole) => {
    const inner = whole.slice(1, -1);
    mergeLabel(identity, classifyLabel(inner));
    return ' ';
  });

  // 2. Hyphenated labels: "Song - Slowed and Reverb - Radio Edit" and the
  //    reversed "A Tribute to X - Song". Every segment is classified; only
  //    variant segments are removed.
  const segments = remaining.split(DASH_SPLIT);
  if (segments.length > 1) {
    const kept: string[] = [];
    for (const segment of segments) {
      const classification = classifyLabel(segment);
      if (classification.kinds.size > 0) {
        mergeLabel(identity, classification);
        if (classification.other) identity.labels.push(classification.other);
      } else if (classification.recognized) {
        // Neutral qualifier ("Original Mix", "Album Version"): same recording.
      } else {
        kept.push(segment);
      }
    }
    remaining = kept.join(' - ');
  }

  // 3. Bare trailing label: "Song slowed + reverb". Only a suffix made
  //    entirely of known variant words is removed so real titles such as
  //    "Slow Dancing" or "Stayin' Alive" are untouched.
  const tokens = words(remaining);
  let suffixStart = tokens.length;
  while (suffixStart > 0) {
    const token = tokens[suffixStart - 1];
    if (TRAILING_VARIANT_WORDS.has(token) || CONNECTORS.has(token)) suffixStart -= 1;
    else break;
  }
  if (suffixStart < tokens.length && suffixStart > 0) {
    const suffix = tokens.slice(suffixStart);
    // "original" alone is a real title word; only strip a suffix with a
    // strong variant word in it.
    if (suffix.some((t) => TRAILING_VARIANT_WORDS.has(t))) {
      const classification = classifyLabel(suffix.join(' '));
      if (classification.kinds.size > 0) {
        mergeLabel(identity, classification);
        remaining = tokens.slice(0, suffixStart).join(' ');
      }
    }
  }

  return {
    baseTitle: normalizeVariantText(remaining),
    kinds: identity.kinds,
    officialRemix: identity.officialRemix,
    labels: identity.labels,
    otherLabels: identity.otherLabels,
    unknownLabels: identity.unknownLabels,
    uncertain: identity.uncertain,
  };
}

/** Remasters keep the same performance; they do not make a different recording. */
export function isVariantNeutral(kind: VariantKind): boolean {
  return kind === 'remaster';
}

export function variantKinds(identity: VariantIdentity): VariantKind[] {
  return [...identity.kinds].sort();
}

/**
 * Canonical cache key for a requested variant. A variant-agnostic entry can
 * never share this key with a variant-specific request.
 */
export function variantIdentityKey(title: string): string {
  const identity = parseVariantIdentity(title);
  const kinds = variantKinds(identity).join('+') || 'original';
  const other = [...identity.otherLabels].sort().join('|');
  const unknown = [...identity.unknownLabels].sort().join('|');
  return `${identity.baseTitle}::${kinds}${identity.officialRemix ? '::official' : ''}${
    other ? `::${other}` : ''
  }${unknown ? `::?${unknown}` : ''}`;
}

/**
 * Compares a requested title with a candidate title.
 *
 * Strict callers (downloads) may only accept `match`; `uncertain` means the
 * provider did not expose enough variant metadata to prove identity.
 */
export function matchVariantIdentity(
  requestedTitle: string,
  candidateTitle: string
): VariantMatchResult {
  const requested = parseVariantIdentity(requestedTitle);
  const candidate = parseVariantIdentity(candidateTitle);
  const result = (status: VariantMatchResult['status'], extra?: Partial<VariantMatchResult>) => ({
    status,
    requested,
    candidate,
    ...extra,
  });

  if (requested.uncertain) {
    return result('uncertain', { reason: 'unrecognized_requested_variant' });
  }

  const missing = [...requested.kinds].filter((kind) => {
    if (kind === 'other') {
      return !candidate.otherLabels.some((label) => requested.otherLabels.includes(label));
    }
    return !candidate.kinds.has(kind);
  });
  if (missing.length > 0) {
    if (missing.includes('other')) {
      return result('mismatch', { reason: 'different_other_variant', missing });
    }
    return result('mismatch', { reason: 'missing_requested_variant', missing });
  }

  const extra = [...candidate.kinds].filter(
    (kind) => !requested.kinds.has(kind) && !isVariantNeutral(kind)
  );
  if (extra.length > 0) {
    return result('mismatch', { reason: 'unrequested_variant', extra });
  }

  if (requested.officialRemix && !candidate.officialRemix) {
    return result('uncertain', { reason: 'official_remix_unproven' });
  }

  // Unrecognized version-like text on the candidate: never claim an exact
  // recording match from it.
  if (candidate.uncertain) {
    return result('uncertain', { reason: 'unrecognized_candidate_variant' });
  }

  return result('match');
}
