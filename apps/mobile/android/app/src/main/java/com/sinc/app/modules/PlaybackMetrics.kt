package com.sinc.app.modules

import android.os.SystemClock
import java.util.concurrent.ConcurrentHashMap

/**
 * Process-wide latency instrumentation. Every mark is turned into a
 * `SincPlayerMetrics` event for JS (and an adb-readable log line), so a slow
 * start can be attributed to resolve / prepare / render / output instead of
 * guessed at.
 */
object PlaybackMetrics {

  private val trace = LatencyTrace()
  private val preloadStartedAt = ConcurrentHashMap<String, Long>()

  /** Last snapshot sent to JS; survives a JS reload until the next event. */
  @Volatile private var latest: Map<String, Any>? = null

  fun notePreloadStarted(trackId: String, nowMs: Long = SystemClock.elapsedRealtime()) {
    if (preloadStartedAt.size >= 16) preloadStartedAt.clear()
    preloadStartedAt[trackId] = nowMs
  }

  fun beginLoad(trackId: String, preloaded: Boolean, nowMs: Long = SystemClock.elapsedRealtime()) {
    trace.begin(trackId, nowMs, preloaded, preloadStartedAt[trackId] ?: -1L)
    emit()
  }

  /**
   * Starts a trace unless the same track is already being traced (for example
   * when a preloaded item auto-advanced before JS issued its load command).
   * Resetting there would throw away the audible mark that already happened.
   */
  fun beginLoadIfChanged(
    trackId: String,
    preloaded: Boolean,
    nowMs: Long = SystemClock.elapsedRealtime(),
  ) {
    if (trace.currentTrackId() == trackId) return
    beginLoad(trackId, preloaded, nowMs)
  }

  fun onPrepared() {
    if (trace.markPrepared(nowMs())) emit()
  }

  fun onFirstPlay() {
    if (trace.markFirstPlay(nowMs())) emit()
  }

  /**
   * @param playoutStartSystemTimeMs wall-clock time reported by Media3 when
   *   audio playout actually started; used to remove callback latency.
   */
  fun onFirstAudible(playoutStartSystemTimeMs: Long = 0L) {
    val now = nowMs()
    val callbackDelayMs =
      if (playoutStartSystemTimeMs > 0) {
        (System.currentTimeMillis() - playoutStartSystemTimeMs).coerceAtLeast(0)
      } else {
        0
      }
    if (trace.markFirstAudible(now - callbackDelayMs)) emit()
  }

  /** Returns true when the event was a real rebuffer rather than initial buffering. */
  fun onBufferingStart(): Boolean {
    val rebuffer = trace.markBuffering(nowMs())
    if (rebuffer) emit()
    return rebuffer
  }

  /** Emits the final rebuffer duration when a stall closes. */
  fun onBufferingEnd() {
    if (trace.markBufferingEnd(nowMs())) emit()
  }

  /** Final snapshot for the current item (playlist end, stop, error). */
  fun onEnded() {
    emit()
  }

  fun latestMetrics(): Map<String, Any>? = latest

  fun snapshotMap(): Map<String, Any>? {
    val snapshot = trace.snapshot(nowMs()) ?: return null
    val map = LinkedHashMap<String, Any>()
    map["trackId"] = snapshot.trackId
    map["preloaded"] = snapshot.preloaded
    snapshot.prepareMs?.let { map["prepareMs"] = it }
    snapshot.playMs?.let { map["playMs"] = it }
    snapshot.audibleMs?.let { map["audibleMs"] = it }
    snapshot.preloadLeadMs?.let { map["preloadLeadMs"] = it }
    map["rebufferCount"] = snapshot.rebufferCount
    map["rebufferMs"] = snapshot.rebufferMs
    return map
  }

  private fun emit() {
    val metrics = snapshotMap() ?: return
    latest = metrics
    val summary = metrics.entries.joinToString(" ") { "${it.key}=${it.value}" }
    android.util.Log.i("SincPlayer", "metrics $summary")
    PlaybackService.activeModule?.emitMetrics(metrics)
  }

  private fun nowMs(): Long = SystemClock.elapsedRealtime()
}
