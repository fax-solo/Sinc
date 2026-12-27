package com.sinc.app.modules

/**
 * Pure rules shared by the two download paths (OkHttp direct sources and the
 * yt-dlp engine).
 *
 * The old engine guard accepted anything from 0.5x to 2x the catalog
 * duration, so a wrong upload that happened to be roughly song-length was
 * saved and tagged as the requested track. A download must now be within a
 * few seconds of the chosen track; the direct path already matches candidates
 * on title/artist before transfer, and the engine matches them from its
 * search result metadata.
 *
 * [resolveCacheKey] is the other half of the wrong-song fix: playback and
 * prefetch resolve leniently (covers are allowed when nothing better exists),
 * while downloads resolve strictly. Sharing one cache entry let a lenient
 * prefetch satisfy a strict download. The strictness + duration are part of
 * the key so the two modes can never cross-contaminate.
 */
import org.json.JSONObject

object SincDownloadRules {
  const val MIN_FULL_LENGTH_MS = 45_000L
  const val MAX_UNKNOWN_LENGTH_MS = 20 * 60 * 1000L
  const val MIN_TOLERANCE_MS = 5_000L
  const val MAX_TOLERANCE_MS = 7_000L
  const val TOLERANCE_RATIO = 0.03
  const val TRUNCATED_RATIO = 0.50

  data class ValidationDiagnostic(
    val status: String,
    val reason: String?,
    val sourceDuration: Double?,
    val downloadedDuration: Double?,
    val difference: Double?,
    val differencePercentage: Double?,
    val validationPolicy: String,
    val fileReadable: Boolean,
    val hasAudioStream: Boolean = true,
    /** False when the probe could not read duration metadata from valid audio. */
    val metadataAvailable: Boolean = true,
    val message: String? = null,
  ) {
    val isValid: Boolean get() = status == "validation_passed"

    /** The file itself is bad (unreadable, no stream, wrong/truncated audio). */
    val isFailed: Boolean get() = status == "validation_failed"

    /**
     * True when the file may be published. `validation_unverified` means the
     * bytes are readable audio and only a metadata signal was missing; it is
     * published with an honest "unverified" status, never deleted.
     */
    val isUsable: Boolean get() = !isFailed

    fun toJsonObject(): JSONObject = JSONObject().apply {
      put("status", status)
      reason?.let { put("reason", it) }
      sourceDuration?.let { put("sourceDuration", it) }
      downloadedDuration?.let { put("downloadedDuration", it) }
      difference?.let { put("difference", it) }
      differencePercentage?.let { put("differencePercentage", it) }
      put("validationPolicy", validationPolicy)
      put("fileReadable", fileReadable)
      put("hasAudioStream", hasAudioStream)
      put("metadataAvailable", metadataAvailable)
      message?.let { put("message", it) }
    }

    fun toJson(): String = toJsonObject().toString()
  }

  fun durationToleranceMs(expectedMs: Long): Long {
    val calculated = (expectedMs * TOLERANCE_RATIO).toLong()
    return calculated.coerceIn(MIN_TOLERANCE_MS, MAX_TOLERANCE_MS)
  }

  fun validateAudio(
    actualMs: Long,
    expectedMs: Long?,
    fileReadable: Boolean = true,
    hasAudioStream: Boolean = true,
  ): ValidationDiagnostic {
    val actualSec = actualMs / 1000.0
    val expectedSec = if (expectedMs != null && expectedMs > 0L) expectedMs / 1000.0 else null

    if (!fileReadable) {
      return ValidationDiagnostic(
        status = "validation_failed",
        reason = "invalid_audio",
        sourceDuration = expectedSec,
        downloadedDuration = if (actualMs > 0) actualSec else null,
        difference = null,
        differencePercentage = null,
        validationPolicy = "duration_tolerance_v2",
        fileReadable = false,
        hasAudioStream = false,
        message = "File is not readable audio",
      )
    }

    if (!hasAudioStream) {
      return ValidationDiagnostic(
        status = "validation_failed",
        reason = "invalid_audio",
        sourceDuration = expectedSec,
        downloadedDuration = actualSec,
        difference = null,
        differencePercentage = null,
        validationPolicy = "duration_tolerance_v2",
        fileReadable = true,
        hasAudioStream = false,
        message = "File contains no valid audio stream",
      )
    }

    if (actualMs <= 0L) {
      // Readable audio with a real stream, but the duration probe returned
      // nothing. That is a metadata failure, not a bad file: callers publish
      // it as unverified instead of deleting it and downloading it again.
      return ValidationDiagnostic(
        status = "validation_unverified",
        reason = "metadata_unavailable",
        sourceDuration = expectedSec,
        downloadedDuration = 0.0,
        difference = null,
        differencePercentage = null,
        validationPolicy = "duration_tolerance_v2",
        fileReadable = true,
        hasAudioStream = true,
        metadataAvailable = false,
        message = "Audio duration metadata is unavailable; the file is readable audio",
      )
    }

    // Evidence-based preview guard: a short file is only suspicious when we
    // have no reference or the requested track is itself full-length. A
    // legitimate 20/30/44-second track whose catalog duration agrees with the
    // file must not be rejected. With no expected duration there is no
    // evidence that a short file is complete, so keep the conservative floor.
    if (actualMs < MIN_FULL_LENGTH_MS && (expectedMs == null || expectedMs >= MIN_FULL_LENGTH_MS)) {
      return ValidationDiagnostic(
        status = "validation_failed",
        reason = "truncated_file",
        sourceDuration = expectedSec,
        downloadedDuration = actualSec,
        difference = expectedSec?.let { (it - actualSec).coerceAtLeast(0.0) },
        differencePercentage =
          expectedSec?.let { (((it - actualSec) / it) * 100.0).coerceAtLeast(0.0) },
        validationPolicy = "duration_tolerance_v2",
        fileReadable = true,
        hasAudioStream = true,
        message = "Downloaded audio is shorter than minimum track length (${actualSec}s < 45s)",
      )
    }

    if (expectedMs == null || expectedMs <= 0L) {
      if (actualMs > MAX_UNKNOWN_LENGTH_MS) {
        return ValidationDiagnostic(
          status = "validation_failed",
          reason = "duration_mismatch",
          sourceDuration = null,
          downloadedDuration = actualSec,
          difference = null,
          differencePercentage = null,
          validationPolicy = "duration_tolerance_v2",
          fileReadable = true,
          hasAudioStream = true,
          message = "Audio exceeds maximum duration for unknown length (${actualSec}s > 1200s)",
        )
      }
      return ValidationDiagnostic(
        status = "validation_passed",
        reason = null,
        sourceDuration = null,
        downloadedDuration = actualSec,
        difference = null,
        differencePercentage = null,
        validationPolicy = "duration_tolerance_v2",
        fileReadable = true,
        hasAudioStream = true,
      )
    }

    val validExpectedSec = expectedMs / 1000.0

    // Check truncated relative to expected (< 50%)
    if (actualMs < (expectedMs * TRUNCATED_RATIO).toLong()) {
      val diff = Math.abs(actualSec - validExpectedSec)
      val pct = (diff / validExpectedSec) * 100.0
      return ValidationDiagnostic(
        status = "validation_failed",
        reason = "truncated_file",
        sourceDuration = validExpectedSec,
        downloadedDuration = actualSec,
        difference = Math.round(diff * 100.0) / 100.0,
        differencePercentage = Math.round(pct * 100.0) / 100.0,
        validationPolicy = "duration_tolerance_v2",
        fileReadable = true,
        hasAudioStream = true,
        message = "Downloaded audio is severely truncated (< 50% of expected duration)",
      )
    }

    val diffMs = Math.abs(actualMs - expectedMs)
    val diffSec = diffMs / 1000.0
    val diffPct = (diffSec / validExpectedSec) * 100.0
    val toleranceMs = durationToleranceMs(expectedMs)

    if (diffMs > toleranceMs) {
      val reason = if (diffPct > 20.0 || diffSec > 30.0) "incorrect_version" else "duration_mismatch"
      return ValidationDiagnostic(
        status = "validation_failed",
        reason = reason,
        sourceDuration = validExpectedSec,
        downloadedDuration = actualSec,
        difference = Math.round(diffSec * 100.0) / 100.0,
        differencePercentage = Math.round(diffPct * 100.0) / 100.0,
        validationPolicy = "duration_tolerance_v2",
        fileReadable = true,
        hasAudioStream = true,
        message =
          "Downloaded duration (${actualSec}s) differs from expected (${validExpectedSec}s) by ${Math.round(diffSec * 10.0) / 10.0}s (${Math.round(diffPct * 10.0) / 10.0}%), tolerance is ${toleranceMs / 1000.0}s",
      )
    }

    return ValidationDiagnostic(
      status = "validation_passed",
      reason = null,
      sourceDuration = validExpectedSec,
      downloadedDuration = actualSec,
      difference = Math.round(diffSec * 100.0) / 100.0,
      differencePercentage = Math.round(diffPct * 100.0) / 100.0,
      validationPolicy = "duration_tolerance_v2",
      fileReadable = true,
      hasAudioStream = true,
    )
  }

  fun isDurationAcceptable(actualMs: Long, expectedMs: Long?): Boolean =
    validateAudio(actualMs, expectedMs).isValid

  /**
   * The single native permission gate. Only an explicitly verified permission
   * may transfer; missing, unknown, restricted and denied all refuse. The
   * default is a refusal, never an optimistic grant.
   */
  fun permissionAllowsDownload(state: String?): Boolean =
    state?.trim()?.equals("verified_permitted", ignoreCase = true) == true

  /**
   * Explicit final verification state. `verified` needs BOTH independent
   * signals: a duration check against a trustworthy reference AND a content
   * fingerprint match. One signal alone is only partially verified; none is
   * unverified. A mismatch is rejected before this is called.
   */
  fun verificationOutcome(durationVerified: Boolean, contentVerified: Boolean): String =
    when {
      durationVerified && contentVerified -> "verified"
      durationVerified || contentVerified -> "partially_verified"
      else -> "unverified"
    }

  /**
   * Whether an Audius result may be used now. Audius mostly holds re-uploads,
   * and it always answers first. Downloads verify the finished audio, so there
   * the first valid result wins; playback has no such check and waits for the
   * search, unless that takes unreasonably long.
   */
  fun audiusMayWin(strict: Boolean, searchSettled: Boolean, elapsedMs: Long): Boolean =
    strict || searchSettled || elapsedMs >= AUDIUS_PATIENCE_MS

  private const val AUDIUS_PATIENCE_MS = 12_000L

  /**
   * Whether a search hit's length fits the requested song. Playback uses the
   * hit as it is, so a music video with an added intro must not pass.
   */
  fun isPlausibleLength(actualMs: Long, expectedMs: Long, strict: Boolean): Boolean {
    // A download of another length would only be refused once it is complete.
    if (strict) return Math.abs(actualMs - expectedMs) <= durationToleranceMs(expectedMs)
    return actualMs.toDouble() / expectedMs in 0.8..1.25
  }

  /**
   * Cache identity for a resolve. Strictness and duration were already part of
   * the key; the structured variant identity is too, so a variant-agnostic
   * playback/prefetch entry can never satisfy a variant-specific download
   * (and "Slowed + Reverb" never shares with "Slowed").
   */
  fun resolveCacheKey(
    normalizedQuery: String,
    durationMs: Long?,
    strict: Boolean,
    variantKey: String = "",
    format: String = DEFAULT_AUDIO_FORMAT,
  ): String {
    val variantPart = if (variantKey.isBlank()) "-" else variantKey
    // Playback always uses the default format, so its keys stay unchanged. A
    // download at another quality must not reuse a stream picked for this one.
    val formatPart = if (format == DEFAULT_AUDIO_FORMAT) "" else "|$format"
    return "$normalizedQuery|${durationMs ?: 0L}|${if (strict) "s" else "l"}|$variantPart$formatPart"
  }

  /** What playback asks for: AAC first, because it needs no conversion. */
  const val DEFAULT_AUDIO_FORMAT = "bestaudio[ext=m4a]/bestaudio/best"

  /**
   * yt-dlp format expression for the user's download quality. It has to be used
   * when the stream is RESOLVED: the resolved link already is one fixed stream,
   * so there is nothing left to choose when it is transferred.
   *
   * The numbers are caps, not promises. Low takes the best stream up to 128 kbps
   * (usually a small Opus one), the middle tiers prefer AAC, and Very High takes
   * the best stream whatever its container. Nothing is ever transcoded up.
   */
  fun audioFormatFor(quality: String?): String = when (quality?.trim()?.lowercase()) {
    "128" -> "bestaudio[abr<=128]/$DEFAULT_AUDIO_FORMAT"
    "192", "256" -> {
      val cap = quality.trim()
      "bestaudio[ext=m4a][abr<=$cap]/bestaudio[abr<=$cap]/$DEFAULT_AUDIO_FORMAT"
    }
    "320", "lossless" -> "bestaudio/best"
    else -> DEFAULT_AUDIO_FORMAT
  }

  private val youtubeId = Regex("(?:[?&]v=|youtu\\.be/|/shorts/|/embed/)([A-Za-z0-9_-]{11})")

  /**
   * Stable identity of an upload. Stream links change on every lookup, so a
   * rejected upload has to be remembered by its page or video id instead.
   */
  fun sourceKey(url: String): String {
    val trimmed = url.trim()
    youtubeId.find(trimmed)?.let { return "youtube:${it.groupValues[1]}" }
    return trimmed.substringBefore('?').substringBefore('#').trimEnd('/')
      .replace(Regex("^https?://(?:www\\.|m\\.)?", RegexOption.IGNORE_CASE), "")
      .lowercase()
  }
}
