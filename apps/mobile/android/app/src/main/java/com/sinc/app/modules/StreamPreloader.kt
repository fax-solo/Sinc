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
 * lower priority than playback: the executor never competes with the audio
 * renderer, and a preload that is no longer useful is simply cancelled.
 */
@OptIn(UnstableApi::class)
object StreamPreloader {
  private const val LOG_TAG = "SincPreload"
  private const val TEMP_BUFFER_BYTES = 64 * 1024

  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "sinc-stream-preload").apply { isDaemon = true }
  }

  private val active = ConcurrentHashMap<String, CacheWriter>()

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
    if (active.containsKey(uri)) return false

    val appContext = context.applicationContext
    executor.execute {
      // Cache access (index lookup, span locking) stays off the main thread.
      val cache = StreamCache.get(appContext)
      if (cache.isCached(uri, 0, maxBytes)) return@execute
      val dataSource =
        StreamCache.preloadDataSourceFactory(appContext).createDataSource()
      val writer = CacheWriter(
        dataSource,
        DataSpec.Builder().setUri(uri).setLength(maxBytes).build(),
        ByteArray(TEMP_BUFFER_BYTES),
        null,
      )
      if (active.putIfAbsent(uri, writer) != null) {
        dataSource.close()
        return@execute
      }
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
        active.remove(uri, writer)
        dataSource.close()
      }
    }
    return true
  }

  fun cancelAll() {
    for (writer in active.values) writer.cancel()
    active.clear()
  }

  internal fun isHls(uri: String, mimeType: String?): Boolean =
    uri.contains(".m3u8") ||
      mimeType?.contains("mpegurl") == true ||
      mimeType?.contains("m3u8") == true
}
