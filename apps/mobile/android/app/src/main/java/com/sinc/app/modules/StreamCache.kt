package com.sinc.app.modules

import android.content.Context
import android.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.ExoDatabaseProvider
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import java.io.File

/**
 * Single shared on-disk cache for streamed audio (100 MB LRU in app cache
 * storage) plus the data-source factories that read/write it.
 *
 * One cache instance is shared by everything that touches stream bytes:
 * playback, Media3's next-track preload and the background byte warmer. That
 * is what makes a preloaded track actually ready when it becomes current
 * instead of being fetched twice. Replays read from disk instead of the
 * network, expired stream URLs still play when fully cached, and nothing is
 * charged to a metered connection twice. Local files never go through it.
 *
 * The cache lives on disk, not in RAM; the factories are stateless after
 * construction and create one DataSource per use.
 */
@OptIn(UnstableApi::class)
object StreamCache {
  private const val LOG_TAG = "SincStreamCache"
  private const val MAX_BYTES = 100L * 1024 * 1024
  private const val DIR_NAME = "sinc_stream_cache"

  private val lock = Any()

  @Volatile private var cache: SimpleCache? = null
  @Volatile private var localFactory: DefaultDataSource.Factory? = null
  @Volatile private var playbackFactory: CacheDataSource.Factory? = null
  @Volatile private var preloadFactory: CacheDataSource.Factory? = null

  fun get(context: Context): SimpleCache {
    cache?.let { return it }
    synchronized(lock) {
      cache?.let { return it }
      val appContext = context.applicationContext
      val dir = File(appContext.cacheDir, DIR_NAME).apply { mkdirs() }
      return SimpleCache(
        dir,
        LeastRecentlyUsedCacheEvictor(MAX_BYTES),
        ExoDatabaseProvider(appContext),
      ).also {
        cache = it
        Log.i(LOG_TAG, "cache ready at ${dir.absolutePath}")
      }
    }
  }

  fun size(context: Context): Long = get(context).cacheSpace

  /** Returns the freed bytes. A song that is playing goes on from the network. */
  fun clear(context: Context): Long {
    val stored = get(context)
    val before = stored.cacheSpace
    for (key in stored.keys.toList()) stored.removeResource(key)
    return (before - stored.cacheSpace).coerceAtLeast(0L)
  }

  /** Plain upstream (network + local file/content sources), no caching. */
  fun localDataSourceFactory(context: Context): DefaultDataSource.Factory =
    localFactory ?: synchronized(lock) {
      localFactory ?: DefaultDataSource.Factory(context).also { localFactory = it }
    }

  /** Factory used by the player (and its native next-track preload). */
  fun playbackDataSourceFactory(context: Context): CacheDataSource.Factory =
    playbackFactory ?: synchronized(lock) {
      playbackFactory ?: newCacheFactory(context).also { playbackFactory = it }
    }

  /** Factory used by background byte warming for tracks not in the player. */
  fun preloadDataSourceFactory(context: Context): CacheDataSource.Factory =
    preloadFactory ?: synchronized(lock) {
      preloadFactory ?: newCacheFactory(context).also { preloadFactory = it }
    }

  fun isRemote(uri: String): Boolean =
    uri.startsWith("http://") || uri.startsWith("https://")

  private fun newCacheFactory(context: Context): CacheDataSource.Factory =
    CacheDataSource.Factory()
      .setCache(get(context))
      .setUpstreamDataSourceFactory(localDataSourceFactory(context))
      .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
}
