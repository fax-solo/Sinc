package com.sinc.app.modules

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import com.facebook.react.bridge.ReadableMap
import java.io.File

/**
 * Single place that decides how a track becomes a Media3 source.
 *
 * The native playlist holds at most two items: the current track and the next
 * one. Media3's playlist preloading ([ExoPlayer.setPreloadConfiguration])
 * prepares/buffers the next period with the same player, allocator and
 * [StreamCache] data source, so a manual skip or a natural transition reuses
 * an already-prepared MediaPeriod instead of tearing the stream down. The
 * playlist is pruned back to two items on every preparation to keep memory
 * flat and survive long queues.
 *
 * All entry points must be called on the main thread.
 */
@OptIn(UnstableApi::class)
object SincPlaybackEngine {
  private const val TAG = "SincPlayer"

  /** Below this forward buffer a background warm would compete with playback. */
  private const val MIN_BUFFER_AHEAD_FOR_WARM_MS = 8_000L

  private val errorPolicy: LoadErrorHandlingPolicy = AdaptiveLoadErrorHandlingPolicy()

  data class LoadOutcome(val reused: Boolean, val preloaded: Boolean)

  fun load(
    context: Context,
    trackId: String,
    uri: String,
    mimeType: String?,
    metadata: ReadableMap?,
  ): LoadOutcome {
    val exo = PlaybackService.getPlayer(context)
    val item = buildItem(trackId, uri, metadata)
    val now = SystemClock.elapsedRealtime()
    val currentIndex = exo.currentMediaItemIndex
    val currentId = exo.currentMediaItem?.mediaId
    val nextIndex = currentIndex + 1
    val nextId =
      if (currentIndex >= 0 && nextIndex < exo.mediaItemCount) {
        exo.getMediaItemAt(nextIndex).mediaId
      } else {
        null
      }

    when (PlaybackDecisions.planLoad(currentId, nextId, trackId, exo.playerError != null)) {
      // The player already owns this track: auto-advanced, resumed after a JS
      // reload, or replayed at the end of the queue. Keep the buffered source.
      PlaybackDecisions.LoadAction.REUSE_CURRENT -> {
        if (exo.playbackState == Player.STATE_ENDED) {
          // A real replay: start a fresh trace and rewind the finished item.
          PlaybackMetrics.beginLoad(trackId, preloaded = false, nowMs = now)
          exo.seekTo(0)
        } else {
          // Auto-advanced: the trace began at the transition, do not reset it.
          PlaybackMetrics.beginLoadIfChanged(trackId, preloaded = true, nowMs = now)
          if (exo.playbackState == Player.STATE_READY) PlaybackMetrics.onPrepared()
        }
        exo.playWhenReady = true
        Log.i(TAG, "load reused current track=$trackId")
        return LoadOutcome(reused = true, preloaded = false)
      }

      // The next track was already prepared by Media3: promote it instead of
      // rebuilding the source. replaceMediaItem keeps the prepared period when
      // the URI is unchanged and refreshes metadata/URL otherwise.
      PlaybackDecisions.LoadAction.PROMOTE_NEXT -> {
        SincCrossfade.cancel()
        PlaybackMetrics.beginLoad(trackId, preloaded = true, nowMs = now)
        exo.replaceMediaItem(nextIndex, item)
        exo.seekToNextMediaItem()
        // A failed item leaves the player idle, and seeking alone never leaves
        // that state: without this the next track would stay silent.
        if (exo.playbackState == Player.STATE_IDLE) exo.prepare()
        exo.playWhenReady = true
        Log.i(TAG, "load reused preloaded next track=$trackId")
        return LoadOutcome(reused = true, preloaded = true)
      }

      PlaybackDecisions.LoadAction.REBUILD -> {
        SincCrossfade.cancel()
        PlaybackMetrics.beginLoad(trackId, preloaded = false, nowMs = now)
        exo.setMediaSource(buildSource(context, item, mimeType))
        exo.prepare()
        exo.playWhenReady = true
        Log.i(TAG, "load prepared fresh track=$trackId hls=${isHls(uri, mimeType)}")
        return LoadOutcome(reused = false, preloaded = false)
      }
    }
  }

  /**
   * Appends [trackId] after the current item so Media3 can prepare and
   * pre-buffer it. Idempotent for the same id+URI; replaces a stale next item
   * (queue edit, reorder or an expired URL) instead of stacking duplicates.
   */
  fun prepareNext(
    context: Context,
    trackId: String,
    uri: String,
    mimeType: String?,
    metadata: ReadableMap?,
  ): Boolean {
    val exo = PlaybackService.playerOrNull() ?: return false
    val currentIndex = exo.currentMediaItemIndex
    val currentId = exo.currentMediaItem?.mediaId
    if (currentIndex < 0 || currentId == null) return false
    // A deleted file would fail while the current song is still playing.
    val next = Uri.parse(uri)
    if (next.scheme == "file" && next.path?.let { File(it).exists() } != true) return false

    val item = buildItem(trackId, uri, metadata)
    val nextIndex = currentIndex + 1
    val existing = if (nextIndex < exo.mediaItemCount) exo.getMediaItemAt(nextIndex) else null
    val action =
      PlaybackDecisions.planNext(
        currentId = currentId,
        nextId = existing?.mediaId,
        nextUri = existing?.localConfiguration?.uri?.toString(),
        trackId = trackId,
        uri = uri,
      )

    if (action != PlaybackDecisions.NextAction.IGNORE) {
      SincCrossfade.setNext(
        context,
        SincCrossfade.Next(
          item = item,
          mimeType = mimeType,
          durationMs = item.mediaMetadata.durationMs ?: 0,
          continuesAlbum =
            metadata?.hasKey("continuesAlbum") == true && metadata.getBoolean("continuesAlbum"),
        ),
      )
    }

    return when (action) {
      PlaybackDecisions.NextAction.IGNORE -> false
      PlaybackDecisions.NextAction.KEEP -> true
      PlaybackDecisions.NextAction.REPLACE,
      PlaybackDecisions.NextAction.APPEND -> {
        // Keep exactly [current, next]: drop the stale next item and any
        // history so the playlist (and its preload pool) cannot grow.
        while (exo.mediaItemCount > nextIndex) exo.removeMediaItem(exo.mediaItemCount - 1)
        while (exo.currentMediaItemIndex > 0) exo.removeMediaItem(0)

        PlaybackMetrics.notePreloadStarted(trackId)
        exo.addMediaSource(buildSource(context, item, mimeType))
        Log.i(TAG, "prepareNext ${if (action == PlaybackDecisions.NextAction.REPLACE) "replaced" else "queued"} track=$trackId")
        true
      }
    }
  }

  fun clearNext() {
    SincCrossfade.clearNext()
    val exo = PlaybackService.playerOrNull() ?: return
    val currentIndex = exo.currentMediaItemIndex
    if (currentIndex < 0) return
    while (exo.mediaItemCount > currentIndex + 1) {
      exo.removeMediaItem(exo.mediaItemCount - 1)
    }
  }

  /**
   * Warms audio bytes for a resolved URL unless the current playback buffer is
   * thin (then the network belongs to the current track) or the player is
   * already stalled.
   */
  fun preload(context: Context, uri: String, mimeType: String?, maxBytes: Long): Boolean {
    val exo = PlaybackService.playerOrNull()
    // A paused, idle or finished player needs no network, and a song that is
    // already loaded to its end needs no more.
    val streaming = exo != null && exo.playWhenReady &&
      (exo.playbackState == Player.STATE_BUFFERING || exo.playbackState == Player.STATE_READY)
    if (exo != null && streaming) {
      if (exo.playbackState == Player.STATE_BUFFERING) return false
      val fullyLoaded = exo.duration > 0 && exo.bufferedPosition >= exo.duration
      val bufferAheadMs = exo.bufferedPosition - exo.currentPosition
      if (!fullyLoaded && bufferAheadMs < MIN_BUFFER_AHEAD_FOR_WARM_MS) return false
    }
    return StreamPreloader.preload(context, uri, mimeType, maxBytes)
  }

  fun buildItem(trackId: String, uri: String, metadata: ReadableMap?): MediaItem {
    val mediaMetadata =
      MediaMetadata.Builder()
        .apply {
          metadata?.getString("title")?.let { setTitle(it) }
          metadata?.getString("artist")?.let { setArtist(it) }
          metadata?.getString("artworkUrl")?.let { setArtworkUri(Uri.parse(it)) }
          metadata?.getString("albumTitle")?.let { setAlbumTitle(it) }
          if (metadata?.hasKey("durationMs") == true) {
            setDurationMs(metadata.getDouble("durationMs").toLong())
          }
        }
        .build()
    return MediaItem.Builder()
      .setMediaId(trackId)
      .setUri(uri)
      .setMediaMetadata(mediaMetadata)
      .build()
  }

  fun buildSource(context: Context, item: MediaItem, mimeType: String?): MediaSource {
    val uri = item.localConfiguration?.uri?.toString().orEmpty()
    val dataSourceFactory: DataSource.Factory =
      if (StreamCache.isRemote(uri)) {
        StreamCache.playbackDataSourceFactory(context)
      } else {
        StreamCache.localDataSourceFactory(context)
      }
    return if (isHls(uri, mimeType)) {
      HlsMediaSource.Factory(dataSourceFactory)
        .setLoadErrorHandlingPolicy(errorPolicy)
        .createMediaSource(item)
    } else {
      ProgressiveMediaSource.Factory(dataSourceFactory)
        .setLoadErrorHandlingPolicy(errorPolicy)
        .createMediaSource(item)
    }
  }

  fun isHls(uri: String, mimeType: String?): Boolean =
    uri.contains(".m3u8") ||
      mimeType?.contains("mpegurl") == true ||
      mimeType?.contains("m3u8") == true
}
