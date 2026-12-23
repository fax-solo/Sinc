package com.sinc.app.modules

import android.content.Context
import android.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.cache.CacheWriter
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * Warms the first bytes of upcoming remote tracks into [StreamCache] while the
 * current one plays.
 *
 * This is byte preloading, not URL resolution: after it runs, ExoPlayer opens
 * the track from the disk cache and only fetches the tail from the network.
 * It is intentionally small (a couple of MB at most), single-threaded and
 * cancellable per URI via [PreloadClaims]:
 *
 * - a queued task that was cancelled never opens a connection;
 * - a running task notices cancellation between cache blocks and stops;
 * - cancelling and re-requesting the same URI is safe: the old task loses its
 *   claim and the new one resumes from whatever is already cached.
 *
 * Warm bytes remain in the shared cache after cancellation, so a later
 * request is cheaper, never duplicated.
 */
@OptIn(UnstableApi::class)
object StreamPreloader {
  private const val LOG_TAG = "SincPreload"
  private const val TEMP_BUFFER_BYTES = 64 * 1024

  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "sinc-stream-preload").apply { isDaemon = true }
  }

  private val claims = PreloadClaims()
  private val writers = ConcurrentHashMap<String, CacheWriter>()

  /**
   * @return true when a warm was accepted (fresh, useful and not already
   *   running). False means it was skipped: HLS playlist, local URI, already
   *   cached, no bytes requested or a duplicate.
   */
  fun preload(context: Context, uri: String, mimeType: String?, maxBytes: Long): Boolean {
    if (!StreamCache.isRemote(uri) || maxBytes <= 0) return false
    // An HLS playlist is not the audio itself: segments live at other URLs,
    // so caching the manifest would warm nothing.
    if (isHls(uri, mimeType)) return false
    val token = claims.claim(uri) ?: return false

    val appContext = context.applicationContext
    executor.execute {
      try {
        // A request may have been cancelled (or superseded) while queued:
        // never start a network transfer for it.
        if (!claims.isCurrent(uri, token)) return@execute
        // Cache access (index lookup, span locking) stays off the main thread.
        val cache = StreamCache.get(appContext)
        if (!claims.isCurrent(uri, token)) return@execute
        if (cache.isCached(uri, 0, maxBytes)) return@execute

        val dataSource =
          StreamCache.preloadDataSourceFactory(appContext).createDataSource()
        // Checked between blocks: a cancel mid-transfer stops promptly
        // instead of competing with playback for the rest of the file.
        val writer = CacheWriter(
          dataSource,
          DataSpec.Builder().setUri(uri).setLength(maxBytes).build(),
          ByteArray(TEMP_BUFFER_BYTES),
        ) { _, _, _ ->
          if (!claims.isCurrent(uri, token)) writers[uri]?.cancel()
        }
        writers[uri] = writer
        if (!claims.isCurrent(uri, token)) writer.cancel()

        val startedAt = System.currentTimeMillis()
        try {
          writer.cache()
          Log.i(
            LOG_TAG,
            "warmed ${cache.getCachedBytes(uri, 0, maxBytes)} bytes in " +
              "${System.currentTimeMillis() - startedAt}ms for ${uri.take(80)}",
          )
        } catch (e: InterruptedIOException) {
          // Cancelled because playback stopped or the queue moved on.
          Log.d(LOG_TAG, "warm cancelled: ${e.message}")
        } catch (e: IOException) {
          Log.w(LOG_TAG, "warm failed for ${uri.take(80)}: ${e.message}")
        } finally {
          writers.remove(uri, writer)
          dataSource.close()
        }
      } finally {
        claims.release(uri, token)
      }
    }
    return true
  }

  /** Cancels the warm for [uri], whether queued or running. */
  fun cancel(uri: String) {
    claims.cancel(uri)
    writers[uri]?.cancel()
  }

  /** Cancels every warm (queue replaced, playback stopped, player released). */
  fun cancelAll() {
    claims.cancelAll()
    val running = writers.values.toList()
    writers.clear()
    for (writer in running) writer.cancel()
  }

  internal fun isWarming(uri: String): Boolean = writers.containsKey(uri)

  internal fun pendingCount(): Int = claims.pendingCount()

  internal fun isHls(uri: String, mimeType: String?): Boolean =
    PlaybackDecisions.streamKind(uri, mimeType) == PlaybackDecisions.StreamKind.HLS
}
