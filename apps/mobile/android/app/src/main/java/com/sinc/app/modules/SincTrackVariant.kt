package com.sinc.app.modules

import java.text.Normalizer
import java.util.Locale

/**
 * Structured track-variant identity for the strict download path.
 *
 * Mirrors apps/mobile/src/services/library/trackVariant.ts. A title is parsed
 * into a base title plus a set of [VariantKind]s so that "(Slowed + Reverb)",
 * "- Slowed and Reverb" and "[Slowed & Reverb]" are the same recording, while
 * a remaster is never confused with a remix. The fixture tables in
 * SincTrackVariantTest.kt and trackVariant.test.ts must stay in sync.
 */
object SincTrackVariant {

  enum class Kind {
    REMIX,
    SLOWED,
    REVERB,
    SPED_UP,
    NIGHTCORE,
    DAYCORE,
    LIVE,
    ACOUSTIC,
    INSTRUMENTAL,
    EXTENDED,
    RADIO_EDIT,
    DEMO,
    REMASTER,
    OTHER,
  }

  enum class MatchStatus { MATCH, MISMATCH, UNCERTAIN }

  enum class MismatchReason {
    MISSING_REQUESTED_VARIANT,
    UNREQUESTED_VARIANT,
    UNRECOGNIZED_REQUESTED_VARIANT,
    UNRECOGNIZED_CANDIDATE_VARIANT,
    OFFICIAL_REMIX_UNPROVEN,
    DIFFERENT_OTHER_VARIANT,
  }

  data class Identity(
    val baseTitle: String,
    val kinds: Set<Kind>,
    val officialRemix: Boolean,
    val labels: List<String>,
    val otherLabels: List<String>,
    val unknownLabels: List<String> = emptyList(),
    val uncertain: Boolean,
  )

  data class MatchResult(
    val status: MatchStatus,
    val requested: Identity,
    val candidate: Identity,
    val reason: MismatchReason? = null,
    val missing: List<Kind> = emptyList(),
    val extra: List<Kind> = emptyList(),
  )

  /** Lowercase, fold diacritics and Arabic visual twins, punctuation to spaces. */
  fun normalizeText(input: String): String {
    val folded = Normalizer.normalize(input, Normalizer.Form.NFKD)
      .replace(Regex("\\p{M}+"), "")
      .replace(Regex("[\u0629\u06C0\u06C2]"), "\u0647")
      .replace(Regex("[\u0649\u06CC\u06C1\u06D2]"), "\u064A")
      .replace("\u0640", "")
      .lowercase(Locale.ROOT)
    return folded
      .replace(Regex("[^\\p{L}\\p{N}]+"), " ")
      .trim()
      .replace(Regex("\\s+"), " ")
  }

  private fun words(input: String): List<String> =
    normalizeText(input).split(' ').filter { it.isNotEmpty() }

  private val connectors = setOf("and", "with", "plus", "version", "the", "a", "of")

  private val noisePatterns = listOf(
    Regex("\\bofficial\\s+(audio|video|music\\s+video|visualizer)\\b"),
    Regex("\\b(lyrics?|lyric\\s+video)\\b"),
    Regex("\\bmusic\\s+video\\b"),
    Regex("\\bvisuali[sz]er\\b"),
    Regex("\\b(audio|video|mv)\\b"),
    Regex("\\b(feat|ft|featuring|prod)\\b"),
    Regex("\\bhd|4k|uhd\\b"),
    Regex("\\bexplicit\\b"),
    Regex("\\bclean\\s+version\\b"),
    Regex("\\btopic\\b"),
  )

  private data class Classification(
    val kinds: Set<Kind>,
    val officialRemix: Boolean,
    val other: String?,
    val unknown: String? = null,
    val recognized: Boolean,
    val uncertain: Boolean,
    val noise: Boolean,
  )

  /**
   * Bracketed text that describes a release, not a recording ("Deluxe
   * Edition", "From the Movie"). It may be dropped without changing identity.
   */
  private val releaseAnnotation = Regex(
    "\\b(deluxe|edition|bonus|expanded|anniversary|special|limited|collector|soundtrack|ost|from|motion picture|series|single|ep|lp|disc|volume|vol|track)\\b"
  )

  private val tokenSuffixes = setOf("s", "es", "ed", "ing")

  private fun classifyLabel(raw: String): Classification {
    val text = normalizeText(raw)
    val tokens = text.split(' ').filter { it.isNotEmpty() }
    val kinds = linkedSetOf<Kind>()
    var officialRemix = false
    var other: String? = null
    var unknown: String? = null
    var recognized = false
    var uncertain = false
    if (text.isEmpty()) {
      return Classification(emptySet(), false, null, null, false, false, true)
    }

    fun has(vararg phrases: String): Boolean =
      phrases.any { phrase -> " $text ".contains(" $phrase ") }

    fun hasToken(token: String): Boolean = tokens.any { t ->
      t == token ||
        (t.length > token.length && t.startsWith(token) && t.drop(token.length) in tokenSuffixes)
    }

    if (hasToken("slowed") || has("slowed down", "slow reverb", "slow version")) {
      kinds += Kind.SLOWED
    }
    if (hasToken("reverb") || has("with reverb")) kinds += Kind.REVERB
    if (has("sped up", "speed up", "spedup", "speedup", "sped-up") || hasToken("sped")) {
      kinds += Kind.SPED_UP
    }
    if (hasToken("nightcore")) {
      kinds -= Kind.SPED_UP
      kinds -= Kind.SLOWED
      kinds -= Kind.REVERB
      kinds += Kind.NIGHTCORE
    }
    if (hasToken("daycore")) {
      kinds -= Kind.SLOWED
      kinds -= Kind.REVERB
      kinds += Kind.DAYCORE
    }
    if (has("live at", "live from", "live in", "in concert") || hasToken("live")) {
      kinds += Kind.LIVE
    }
    if (hasToken("acoustic") || hasToken("unplugged") || hasToken("stripped")) {
      kinds += Kind.ACOUSTIC
    }
    if (hasToken("instrumental") || hasToken("instrumentals") || hasToken("inst")) {
      kinds += Kind.INSTRUMENTAL
    }
    if (hasToken("extended") || has("long version")) kinds += Kind.EXTENDED
    if (has("radio edit", "radio version", "radio mix", "single edit", "short edit")) {
      kinds += Kind.RADIO_EDIT
    }
    if (hasToken("demo")) kinds += Kind.DEMO
    if (hasToken("remaster") || hasToken("remastered") || has("digital remaster")) {
      kinds += Kind.REMASTER
    }
    if (hasToken("remix") || hasToken("rmx") || hasToken("remixes")) {
      kinds += Kind.REMIX
      if (hasToken("official") || has("label remix")) officialRemix = true
    }

    val tokenSet = tokens.toSet()
    val neutral =
      has("album version", "album mix", "original mix", "original version", "studio version", "main version", "standard version") ||
        (tokenSet.contains("original") && Kind.REMIX !in kinds)

    if (kinds.isNotEmpty()) {
      recognized = true
      if (Kind.REMIX in kinds && tokens.contains("official")) officialRemix = true
    } else if (neutral) {
      recognized = true
    } else {
      val versionish = tokens.any { token ->
        listOf(
          "version", "mix", "edit", "remix", "live", "demo", "acoustic", "instrumental",
          "extended", "radio", "slowed", "reverb", "sped", "nightcore", "daycore",
          "remaster", "orchestral", "piano", "dub", "club", "vip", "bootleg", "mashup",
          "cover", "karaoke", "8d", "loop", "rework", "flip", "session", "take",
          "tribute", "parody", "lullaby", "choir", "acapella", "a cappella",
        ).any { word ->
          token == word ||
            (token.length > word.length && token.startsWith(word) &&
              token.drop(word.length) in tokenSuffixes)
        }
      }
      if (versionish) {
        other = text
        kinds += Kind.OTHER
        recognized = true
      }
    }
    if (!recognized) {
      if (tokens.all { it in connectors }) {
        // Connector-only label: nothing to learn, nothing to fear.
      } else if (noisePatterns.any { it.containsMatchIn(text) }) {
        // "Official Audio", "Music Video", "feat. X": metadata, not a recording.
      } else if (releaseAnnotation.containsMatchIn(text)) {
        // Release metadata ("Deluxe Edition", "From the Movie"): dropping it
        // cannot change which recording this is.
      } else {
        // Cannot prove this does not change the recording: preserve it and
        // mark the identity uncertain instead of silently discarding it.
        unknown = text
        uncertain = true
      }
    }
    val noise = !recognized && unknown == null
    return Classification(kinds.toSet(), officialRemix, other, unknown, recognized, uncertain, noise)
  }

  private class MutableIdentity {
    val kinds = linkedSetOf<Kind>()
    var officialRemix = false
    val otherLabels = mutableListOf<String>()
    val unknownLabels = mutableListOf<String>()
    val labels = mutableListOf<String>()
    var uncertain = false
  }

  private fun merge(identity: MutableIdentity, classification: Classification) {
    identity.kinds += classification.kinds
    if (classification.officialRemix) identity.officialRemix = true
    classification.other?.let { identity.otherLabels += it }
    classification.unknown?.let { identity.unknownLabels += it }
    if (classification.uncertain) identity.uncertain = true
  }

  private val parenGroup = Regex("\\(([^)]*)\\)")
  private val bracketGroup = Regex("\\[([^\\]]*)\\]")
  private val dashSplit = Regex("\\s+[-\u2013\u2014]\\s+")

  private val trailingVariantWords = setOf(
    "remix", "rmx", "remixes", "slowed", "reverb", "sped", "up", "down", "speed",
    "nightcore", "daycore", "live", "acoustic", "instrumental", "extended",
    "radio", "edit", "demo", "remaster", "remastered", "version", "mix",
  )

  fun parseIdentity(title: String): Identity {
    var remaining = title
    val identity = MutableIdentity()

    fun absorbGroups(input: String, regex: Regex): String =
      regex.replace(input) { match ->
        merge(identity, classifyLabel(match.groupValues[1]))
        " "
      }

    remaining = absorbGroups(remaining, parenGroup)
    remaining = absorbGroups(remaining, bracketGroup)

    val segments = remaining.split(dashSplit)
    if (segments.size > 1) {
      val kept = mutableListOf<String>()
      for (segment in segments) {
        val classification = classifyLabel(segment)
        if (classification.kinds.isNotEmpty()) {
          merge(identity, classification)
          classification.other?.let { identity.labels += it }
        } else if (!classification.recognized) {
          kept += segment
        }
      }
      remaining = kept.joinToString(" - ")
    }

    val tokens = words(remaining)
    var suffixStart = tokens.size
    while (suffixStart > 0) {
      val token = tokens[suffixStart - 1]
      if (token in trailingVariantWords || token in connectors) suffixStart -= 1 else break
    }
    if (suffixStart < tokens.size && suffixStart > 0) {
      val suffix = tokens.subList(suffixStart, tokens.size)
      if (suffix.any { it in trailingVariantWords }) {
        val classification = classifyLabel(suffix.joinToString(" "))
        if (classification.kinds.isNotEmpty()) {
          merge(identity, classification)
          remaining = tokens.subList(0, suffixStart).joinToString(" ")
        }
      }
    }

    return Identity(
      baseTitle = normalizeText(remaining),
      kinds = identity.kinds.toSet(),
      officialRemix = identity.officialRemix,
      labels = identity.labels.toList(),
      otherLabels = identity.otherLabels.toList(),
      unknownLabels = identity.unknownLabels.toList(),
      uncertain = identity.uncertain,
    )
  }

  fun isNeutral(kind: Kind): Boolean = kind == Kind.REMASTER

  /** True when a label names a real variant (used to keep it in search queries). */
  fun hasVariantLabel(raw: String): Boolean {
    val classification = classifyLabel(raw)
    return classification.recognized && classification.kinds.isNotEmpty()
  }

  fun kindsOf(identity: Identity): List<Kind> = identity.kinds.sortedBy { it.name }

  fun identityKey(title: String): String {
    val identity = parseIdentity(title)
    val kinds = kindsOf(identity).joinToString("+") { it.name.lowercase(Locale.ROOT) }
      .ifEmpty { "original" }
    val other = identity.otherLabels.sorted().joinToString("|")
    val unknown = identity.unknownLabels.sorted().joinToString("|")
    return buildString {
      append(identity.baseTitle)
      append("::")
      append(kinds)
      if (identity.officialRemix) append("::official")
      if (other.isNotEmpty()) {
        append("::")
        append(other)
      }
      if (unknown.isNotEmpty()) {
        append("::?")
        append(unknown)
      }
    }
  }

  /**
   * Compares a requested title with a candidate title. Strict callers may only
   * accept [MatchStatus.MATCH]; [MatchStatus.UNCERTAIN] means the provider did
   * not expose enough variant metadata to prove identity.
   */
  fun match(requestedTitle: String, candidateTitle: String): MatchResult {
    val requested = parseIdentity(requestedTitle)
    val candidate = parseIdentity(candidateTitle)

    if (requested.uncertain) {
      return MatchResult(
        MatchStatus.UNCERTAIN, requested, candidate,
        reason = MismatchReason.UNRECOGNIZED_REQUESTED_VARIANT,
      )
    }

    val missing = requested.kinds.filter { kind ->
      if (kind == Kind.OTHER) {
        candidate.otherLabels.none { it in requested.otherLabels }
      } else {
        kind !in candidate.kinds
      }
    }
    if (missing.isNotEmpty()) {
      return MatchResult(
        MatchStatus.MISMATCH, requested, candidate,
        reason = if (Kind.OTHER in missing) {
          MismatchReason.DIFFERENT_OTHER_VARIANT
        } else {
          MismatchReason.MISSING_REQUESTED_VARIANT
        },
        missing = missing,
      )
    }

    val extra = candidate.kinds.filter { it !in requested.kinds && !isNeutral(it) }
    if (extra.isNotEmpty()) {
      return MatchResult(
        MatchStatus.MISMATCH, requested, candidate,
        reason = MismatchReason.UNREQUESTED_VARIANT,
        extra = extra,
      )
    }

    if (requested.officialRemix && !candidate.officialRemix) {
      return MatchResult(
        MatchStatus.UNCERTAIN, requested, candidate,
        reason = MismatchReason.OFFICIAL_REMIX_UNPROVEN,
      )
    }
    if (candidate.uncertain) {
      return MatchResult(
        MatchStatus.UNCERTAIN, requested, candidate,
        reason = MismatchReason.UNRECOGNIZED_CANDIDATE_VARIANT,
      )
    }
    return MatchResult(MatchStatus.MATCH, requested, candidate)
  }

  /** True only for a proven variant-identity match (strict download gate). */
  fun strictlyMatches(requestedTitle: String, candidateTitle: String): Boolean =
    match(requestedTitle, candidateTitle).status == MatchStatus.MATCH
}
