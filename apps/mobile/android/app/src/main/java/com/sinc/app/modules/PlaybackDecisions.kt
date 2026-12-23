package com.sinc.app.modules

import androidx.media3.common.Player

/**
 * Pure decisions behind native playback. Kept separate from [SincPlaybackEngine]
 * and [PlaybackService] so every branch that used to be untestable
 * (auto-advance, manual skip, stale prepared item, expired URL, stream kind)
 * is covered by plain JVM unit tests.
 */
internal object PlaybackDecisions {

  enum class LoadAction {
    /** The player already owns this track; keep the buffered source. */
    REUSE_CURRENT,

    /** The track is the prepared next item; promote it instead of rebuilding. */
    PROMOTE_NEXT,

    /** No usable source for this track; build a fresh one. */
    REBUILD,
  }

  enum class NextAction {
    /** No current item, or the requested track is already playing. */
    IGNORE,

    /** The requested track is already prepared with the same URI. */
    KEEP,

    /** A different item occupies the next slot and must be dropped first. */
    REPLACE,

    /** The next slot is empty; append. */
    APPEND,
  }

  enum class StreamKind { HLS, PROGRESSIVE }

  fun planLoad(
    currentId: String?,
    nextId: String?,
    trackId: String,
    currentHasError: Boolean,
  ): LoadAction {
    if (!currentHasError && currentId == trackId) return LoadAction.REUSE_CURRENT
    if (nextId == trackId) return LoadAction.PROMOTE_NEXT
    return LoadAction.REBUILD
  }

  fun planNext(
    currentId: String?,
    nextId: String?,
    nextUri: String?,
    trackId: String,
    uri: String,
  ): NextAction {
    if (currentId == null || currentId == trackId) return NextAction.IGNORE
    if (nextId == trackId && nextUri == uri) return NextAction.KEEP
    return if (nextId == null) NextAction.APPEND else NextAction.REPLACE
  }

  /**
   * Only a genuine automatic advance reports a finished track. A manual
   * seek/next transition must not, and neither must a transition between two
   * playlist entries carrying the same id (which would double-report).
   */
  fun shouldReportCompletion(reason: Int, oldId: String?, newId: String?): Boolean =
    reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && oldId != null && oldId != newId

  fun streamKind(uri: String, mimeType: String?): StreamKind =
    if (
      uri.contains(".m3u8") ||
      mimeType?.contains("mpegurl") == true ||
      mimeType?.contains("m3u8") == true
    ) {
      StreamKind.HLS
    } else {
      StreamKind.PROGRESSIVE
    }
}
