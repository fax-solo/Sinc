package com.sinc.app.modules

import androidx.media3.common.C
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy

/**
 * Retry policy tuned for flaky mobile links without turning a dead stream URL
 * into a long wait.
 *
 * Resolved audio URLs can expire server-side (403/410/416). Hammering the same
 * URL with exponential backoff cannot revive it; returning [C.TIME_UNSET] fails
 * immediately so the JS stale-URL path evicts it and resolves a fresh stream.
 * Genuine transient network errors still get two fast retries, enough for a
 * handover without making the listener wait half a minute.
 */
class AdaptiveLoadErrorHandlingPolicy(
  minRetryCount: Int = DEFAULT_RETRY_COUNT,
) : DefaultLoadErrorHandlingPolicy(minRetryCount) {

  override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
    val responseCode = responseCodeOf(loadErrorInfo.exception)
    if (responseCode != null && isTerminalResponse(responseCode)) return C.TIME_UNSET
    val base = super.getRetryDelayMsFor(loadErrorInfo)
    if (base == C.TIME_UNSET) return C.TIME_UNSET
    return retryDelayMsFor(loadErrorInfo.errorCount)
  }

  companion object {
    const val DEFAULT_RETRY_COUNT = 2

    private val NON_RETRYABLE_RESPONSES = setOf(403, 404, 410, 416)

    /** An expired/revoked stream URL will not come back by retrying it. */
    internal fun isTerminalResponse(responseCode: Int): Boolean =
      responseCode in NON_RETRYABLE_RESPONSES

    internal fun responseCodeOf(error: Exception): Int? =
      (error as? HttpDataSource.InvalidResponseCodeException)?.responseCode

    /** 500 ms, then 1 s for the second retry. */
    internal fun retryDelayMsFor(errorCount: Int): Long =
      if (errorCount <= 1) 500L else 1_000L
  }
}
