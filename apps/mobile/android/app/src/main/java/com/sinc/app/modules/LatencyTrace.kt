package com.sinc.app.modules

/**
 * Time-to-first-audible-audio trace for one load, in monotonic milliseconds.
 *
 * "Audible" is deliberately a separate mark from "playing": ExoPlayer flips
 * `isPlaying` when the renderer starts consuming, while the audio position only
 * advances once samples actually reach the output device. Reporting both keeps
 * the number honest instead of claiming instant playback from a state flag.
 *
 * Pure Kotlin (no Android imports) so the arithmetic is unit-testable; the
 * process-wide holder is [PlaybackMetrics].
 */
class LatencyTrace {

  data class Snapshot(
    val trackId: String,
    val preloaded: Boolean,
    val prepareMs: Long?,
    val playMs: Long?,
    val audibleMs: Long?,
    val preloadLeadMs: Long?,
    val rebufferCount: Int,
    val rebufferMs: Long,
  )

  private var trackId: String? = null
  private var startedAtMs = 0L
  private var preparedAtMs = -1L
  private var firstPlayAtMs = -1L
  private var firstAudibleAtMs = -1L
  private var preloaded = false
  private var preloadStartedAtMs = -1L
  private var rebufferStartedAtMs = -1L
  private var rebufferCount = 0
  private var rebufferAccumMs = 0L

  @Synchronized
  fun begin(trackId: String, nowMs: Long, preloaded: Boolean, preloadStartedAtMs: Long) {
    this.trackId = trackId
    startedAtMs = nowMs
    preparedAtMs = -1
    firstPlayAtMs = -1
    firstAudibleAtMs = -1
    this.preloaded = preloaded
    this.preloadStartedAtMs = preloadStartedAtMs
    rebufferStartedAtMs = -1
    rebufferCount = 0
    rebufferAccumMs = 0
  }

  @Synchronized
  fun currentTrackId(): String? = trackId

  /** @return true when this call recorded the (first) prepared mark. */
  @Synchronized
  fun markPrepared(nowMs: Long): Boolean {
    if (trackId == null || preparedAtMs >= 0) return false
    preparedAtMs = nowMs
    return true
  }

  /** @return true when this call recorded the (first) play mark. */
  @Synchronized
  fun markFirstPlay(nowMs: Long): Boolean {
    if (trackId == null || firstPlayAtMs >= 0) return false
    firstPlayAtMs = nowMs
    return true
  }

  /**
   * @return true when this call recorded the (first) audible mark. Only audio
   *   output advancing calls this; `isPlaying` never does.
   */
  @Synchronized
  fun markFirstAudible(nowMs: Long): Boolean {
    if (trackId == null || firstAudibleAtMs >= 0) return false
    firstAudibleAtMs = nowMs
    return true
  }

  /** Returns true when this buffering event is a real rebuffer (audio was audible). */
  @Synchronized
  fun markBuffering(nowMs: Long): Boolean {
    if (trackId == null || firstAudibleAtMs < 0 || rebufferStartedAtMs >= 0) return false
    rebufferStartedAtMs = nowMs
    rebufferCount += 1
    return true
  }

  /** @return true when an open rebuffer was closed (its final duration is now in the snapshot). */
  @Synchronized
  fun markBufferingEnd(nowMs: Long): Boolean {
    val startedAt = rebufferStartedAtMs
    if (startedAt < 0) return false
    rebufferAccumMs += (nowMs - startedAt).coerceAtLeast(0)
    rebufferStartedAtMs = -1
    return true
  }

  @Synchronized
  fun snapshot(nowMs: Long): Snapshot? {
    val id = trackId ?: return null
    val openRebufferMs =
      if (rebufferStartedAtMs >= 0) (nowMs - rebufferStartedAtMs).coerceAtLeast(0) else 0L
    return Snapshot(
      trackId = id,
      preloaded = preloaded,
      prepareMs = delta(preparedAtMs),
      playMs = delta(firstPlayAtMs),
      audibleMs = delta(firstAudibleAtMs),
      preloadLeadMs =
        if (preloaded && preloadStartedAtMs >= 0 && preloadStartedAtMs <= startedAtMs) {
          startedAtMs - preloadStartedAtMs
        } else {
          null
        },
      rebufferCount = rebufferCount,
      rebufferMs = rebufferAccumMs + openRebufferMs,
    )
  }

  private fun delta(markMs: Long): Long? =
    if (markMs >= startedAtMs) markMs - startedAtMs else null
}
