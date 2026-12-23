package com.sinc.app.modules

import android.os.SystemClock

/**
 * Adaptive playback buffering for unstable mobile networks.
 *
 * The player starts optimistic (a short buffer is enough to begin, which is
 * what makes a song start quickly). Every genuine rebuffer adds a penalty
 * level: the player then waits for more data before resuming and keeps a
 * deeper forward buffer so the next network dip is absorbed instead of
 * heard. Forty-five seconds of uninterrupted playback removes one level, so
 * a brief tunnel does not permanently make the player sluggish.
 *
 * All state is synchronized: the policy is read from the playback thread by
 * [AdaptiveLoadControl] and written from the main thread by the service.
 */
class AdaptiveBufferPolicy(
  private val lowRamDevice: Boolean,
  private val clockMs: () -> Long = { SystemClock.elapsedRealtime() },
) {

  data class Profile(
    val minBufferMs: Long,
    val maxBufferMs: Long,
    val bufferForPlaybackMs: Long,
    val bufferForPlaybackAfterRebufferMs: Long,
    val targetBufferBytes: Int,
  )

  private var metered = false
  private var penaltyLevel = 0
  private var lastRebufferAtMs = Long.MIN_VALUE

  @Synchronized
  fun setMetered(meteredNetwork: Boolean) {
    metered = meteredNetwork
  }

  /** A real playback stall (audio had started and then ran dry). */
  @Synchronized
  fun onRebuffer() {
    penaltyLevel = (penaltyLevel + 1).coerceAtMost(MAX_PENALTY)
    lastRebufferAtMs = clockMs()
  }

  @Synchronized
  fun profile(): Profile {
    decayIfHealthy()
    val minBufferMs =
      (baseMinBufferMs() + penaltyLevel * MIN_BUFFER_STEP_MS).coerceAtMost(MAX_MIN_BUFFER_MS)
    val maxBufferMs =
      (baseMaxBufferMs() + penaltyLevel * MAX_BUFFER_STEP_MS).coerceIn(
        minBufferMs,
        if (lowRamDevice) LOW_RAM_MAX_BUFFER_MS else MAX_BUFFER_MS,
      )
    val bufferForPlaybackMs =
      (baseBufferForPlaybackMs() + penaltyLevel * PLAYBACK_STEP_MS).coerceAtMost(MAX_PLAYBACK_MS)
    val bufferForPlaybackAfterRebufferMs =
      (baseBufferForPlaybackAfterRebufferMs() + penaltyLevel * REBUFFER_STEP_MS)
        .coerceAtMost(MAX_REBUFFER_MS)
    return Profile(
      minBufferMs = minBufferMs,
      maxBufferMs = maxBufferMs,
      bufferForPlaybackMs = bufferForPlaybackMs,
      bufferForPlaybackAfterRebufferMs = bufferForPlaybackAfterRebufferMs,
      // Hard cap for the sample allocator: two audio periods (current +
      // preloaded next) stay far below this, while a pathological stream
      // cannot balloon the heap on a low-end phone.
      targetBufferBytes = if (lowRamDevice) LOW_RAM_TARGET_BYTES else TARGET_BYTES,
    )
  }

  @Synchronized
  fun currentPenaltyLevel(): Int {
    decayIfHealthy()
    return penaltyLevel
  }

  private fun decayIfHealthy() {
    if (penaltyLevel == 0 || lastRebufferAtMs == Long.MIN_VALUE) return
    val steps = ((clockMs() - lastRebufferAtMs) / DECAY_INTERVAL_MS).toInt()
    if (steps <= 0) return
    penaltyLevel = (penaltyLevel - steps).coerceAtLeast(0)
    lastRebufferAtMs += steps * DECAY_INTERVAL_MS
  }

  private fun baseMinBufferMs(): Long = if (metered) METERED_MIN_BUFFER_MS else WIFI_MIN_BUFFER_MS

  private fun baseMaxBufferMs(): Long = if (metered) METERED_MAX_BUFFER_MS else WIFI_MAX_BUFFER_MS

  private fun baseBufferForPlaybackMs(): Long =
    if (metered) METERED_PLAYBACK_MS else WIFI_PLAYBACK_MS

  private fun baseBufferForPlaybackAfterRebufferMs(): Long =
    if (metered) METERED_REBUFFER_MS else WIFI_REBUFFER_MS

  companion object {
    internal const val MAX_PENALTY = 4
    internal const val DECAY_INTERVAL_MS = 45_000L

    private const val WIFI_MIN_BUFFER_MS = 15_000L
    private const val METERED_MIN_BUFFER_MS = 20_000L
    private const val WIFI_MAX_BUFFER_MS = 50_000L
    private const val METERED_MAX_BUFFER_MS = 60_000L
    private const val WIFI_PLAYBACK_MS = 500L
    private const val METERED_PLAYBACK_MS = 750L
    private const val WIFI_REBUFFER_MS = 1_500L
    private const val METERED_REBUFFER_MS = 2_500L

    private const val MIN_BUFFER_STEP_MS = 5_000L
    private const val MAX_BUFFER_STEP_MS = 10_000L
    private const val PLAYBACK_STEP_MS = 750L
    private const val REBUFFER_STEP_MS = 1_000L

    private const val MAX_MIN_BUFFER_MS = 30_000L
    private const val MAX_BUFFER_MS = 90_000L
    private const val LOW_RAM_MAX_BUFFER_MS = 45_000L
    private const val MAX_PLAYBACK_MS = 4_000L
    private const val MAX_REBUFFER_MS = 6_000L

    private const val LOW_RAM_TARGET_BYTES = 8 * 1024 * 1024
    private const val TARGET_BYTES = 16 * 1024 * 1024
  }
}
