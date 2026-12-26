package com.sinc.app.modules

import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import java.util.concurrent.ConcurrentHashMap

/** Finds the black bars that are part of a video's own picture. */
object SincCanvasBars {
  private const val DARK = 18
  private const val MAX_BAR = 0.2f
  private const val COLUMNS = 32
  private const val ROWS = 72
  private val known = ConcurrentHashMap<String, Float>()

  fun knownFor(uri: String): Float? = known[uri]

  /** Takes a moment: never call it on the main thread. */
  fun measure(uri: String): Float {
    known[uri]?.let { return it }
    val path = Uri.parse(uri).path ?: return 0f
    val retriever = MediaMetadataRetriever()
    val share = try {
      retriever.setDataSource(path)
      val durationUs = 1000 * (retriever
        .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L)
      common(listOf(1, 3, 5).mapNotNull { part -> frameAt(retriever, durationUs * part / 6)?.let(::rowsOf) })
    } catch (_: Exception) {
      0f
    } finally {
      try {
        retriever.release()
      } catch (_: Exception) {
        // Nothing left to free.
      }
    }
    known[uri] = share
    return share
  }

  private fun frameAt(retriever: MediaMetadataRetriever, timeUs: Long): Bitmap? {
    val option = MediaMetadataRetriever.OPTION_CLOSEST_SYNC
    val frame = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      retriever.getScaledFrameAtTime(timeUs, option, COLUMNS * 4, ROWS)
    } else {
      retriever.getFrameAtTime(timeUs, option)
    } ?: return null
    return Bitmap.createScaledBitmap(frame, COLUMNS, minOf(ROWS, frame.height), true)
  }

  private fun rowsOf(frame: Bitmap): List<Int> = (0 until frame.height).map { y ->
    (0 until frame.width).sumOf { x ->
      val pixel = frame.getPixel(x, y)
      (Color.red(pixel) + Color.green(pixel) + Color.blue(pixel)) / 3
    } / frame.width
  }

  /** The bar all pictures share; `frames` hold the brightness of each row. */
  fun common(frames: List<List<Int>>): Float {
    val bars = frames.mapNotNull { rows ->
      val top = rows.indexOfFirst { it > DARK }
      // A dark scene says nothing.
      if (top < 0) null
      else minOf(top, rows.size - 1 - rows.indexOfLast { it > DARK }).toFloat() / rows.size
    }
    return (bars.minOrNull() ?: 0f).takeIf { it <= MAX_BAR } ?: 0f
  }
}
