package com.sinc.app.modules

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy

/**
 * Retry policy tuned for flaky mobile links.
 *
 * Media3's default retries a handful of times with a linear 0-5 s backoff.
 * Mobile handovers (cell tower change, Wi-Fi -> LTE) often need longer than
 * that to recover, so this keeps retrying up to [DEFAULT_RETRY_COUNT] times
 * with exponential backoff capped at 8 s. Non-retryable errors (parser,
 * 404, position out of range, ...) are still classified by the superclass and
 * fail immediately.
 */
@OptIn(UnstableApi::class)
class AdaptiveLoadErrorHandlingPolicy(
  minRetryCount: Int = DEFAULT_RETRY_COUNT,
) : DefaultLoadErrorHandlingPolicy(minRetryCount) {

  override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
    val base = super.getRetryDelayMsFor(loadErrorInfo)
    if (base == C.TIME_UNSET) return C.TIME_UNSET
    return retryDelayMsFor(loadErrorInfo.errorCount)
  }

  companion object {
    const val DEFAULT_RETRY_COUNT = 6

    /** 1 s, 2 s, 4 s, then 8 s for every further attempt. */
    internal fun retryDelayMsFor(errorCount: Int): Long {
      val exponent = (errorCount.coerceAtLeast(1) - 1).coerceAtMost(3)
      return (1_000L shl exponent).coerceAtMost(8_000L)
    }
  }
}
