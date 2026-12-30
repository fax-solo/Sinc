package com.sinc.app.modules

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * The arithmetic of a crossfade, kept free of players so it can be tested.
 * `src/services/player/crossfade.ts` holds the same curves for the web preview.
 */
internal object CrossfadeRules {

  enum class Style {
    /** Both songs stay equally loud together, so the volume never dips. */
    SMOOTH,

    /** The old song is nearly gone before the new one is really there. */
    SOFT,

    /** The new song starts at almost full volume over the end of the old one. */
    MIX;

    companion object {
      fun of(name: String?): Style =
        entries.firstOrNull { it.name.equals(name, ignoreCase = true) } ?: SMOOTH
    }
  }

  data class Gains(val outgoing: Float, val incoming: Float)

  /** Anything shorter sounds like a mistake rather than a transition. */
  const val SHORTEST_MS = 1_000L

  /** How early the next song is loaded into its own player. */
  const val PREPARE_AHEAD_MS = 10_000L

  /**
   * How long this pair of songs overlaps, 0 for not at all. Short songs and
   * previews never spend more than a third of themselves on a transition.
   */
  fun lengthMs(wantedMs: Long, currentMs: Long, nextMs: Long): Long {
    if (currentMs <= 0) return 0
    var length = min(wantedMs, currentMs / 3)
    if (nextMs > 0) length = min(length, nextMs / 3)
    return if (length < SHORTEST_MS) 0 else length
  }

  /** Volume of both songs at [progress] (0..1) of the transition. */
  fun gains(style: Style, progress: Float): Gains {
    val p = progress.coerceIn(0f, 1f)
    return when (style) {
      Style.SMOOTH -> Gains(fall(p), rise(p))
      Style.SOFT -> Gains(fall(p / 0.65f), rise((p - 0.35f) / 0.65f))
      Style.MIX -> Gains(fall(p), rise(p * 4f))
    }
  }

  private fun rise(p: Float): Float = sin(p.coerceIn(0f, 1f) * PI / 2).toFloat()

  private fun fall(p: Float): Float = cos(p.coerceIn(0f, 1f) * PI / 2).toFloat().coerceAtLeast(0f)
}
