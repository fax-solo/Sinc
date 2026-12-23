package com.sinc.app.modules

import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Authorized Canvas storage (`NativeModules.SincCanvas`).
 *
 * JS decides whether a Canvas is authorized; this module only accepts https
 * sources and validates that the bytes are a decodable video before keeping
 * them. Files are keyed by the exact-recording key and live in the app's
 * private storage, so they are available offline and removed with the app.
 */
class SincCanvasModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincCanvas"

  private val executor = Executors.newSingleThreadExecutor()
  private val metadataCache = mutableMapOf<String, VideoInfo>()

  private val directory: File
    get() = File(reactContext.filesDir, "canvas").apply { mkdirs() }

  private fun validKey(key: String): Boolean = KEY_PATTERN.matches(key)

  private fun filesForKey(key: String): List<File> =
    directory.listFiles()?.filter { it.isFile && it.name.startsWith("$key.") } ?: emptyList()

  private data class VideoInfo(val width: Int, val height: Int, val durationMs: Long)

  private fun probeVideo(file: File, requireVideoTrack: Boolean): VideoInfo {
    if (!file.isFile || file.length() <= 0L) {
      throw IllegalArgumentException("Canvas file is empty")
    }
    if (requireVideoTrack) {
      val extractor = MediaExtractor()
      var videoFormat: MediaFormat? = null
      try {
        extractor.setDataSource(file.absolutePath)
        for (index in 0 until extractor.trackCount) {
          val format = extractor.getTrackFormat(index)
          val mime = format.getString(MediaFormat.KEY_MIME)
          if (mime?.startsWith("video/") == true) {
            videoFormat = format
            break
          }
        }
      } finally {
        extractor.release()
      }
      val format = videoFormat ?: throw IllegalArgumentException("Canvas file has no video track")
      // The device must actually have a decoder for this codec, not just a
      // readable container; otherwise the player would fail after download.
      val codecs = MediaCodecList(MediaCodecList.REGULAR_CODECS)
      if (codecs.findDecoderForFormat(format) == null) {
        throw IllegalArgumentException("This device has no decoder for the Canvas video codec")
      }
    }
    val retriever = MediaMetadataRetriever()
    try {
      retriever.setDataSource(file.absolutePath)
      val duration = retriever
        .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
        ?.toLongOrNull() ?: 0L
      val width = retriever
        .extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        ?.toIntOrNull() ?: 0
      val height = retriever
        .extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        ?.toIntOrNull() ?: 0
      if (duration <= 0L) throw IllegalArgumentException("Canvas video has no readable duration")
      if (duration > MAX_DURATION_MS) {
        throw IllegalArgumentException("Canvas video is longer than the allowed loop length")
      }
      if (width <= 0 || height <= 0) {
        throw IllegalArgumentException("Canvas video has no readable video stream")
      }
      return VideoInfo(width, height, duration)
    } finally {
      retriever.release()
    }
  }

  private fun infoFor(file: File): VideoInfo {
    val cacheKey = "${file.absolutePath}:${file.length()}:${file.lastModified()}"
    metadataCache[cacheKey]?.let { return it }
    val info = probeVideo(file, requireVideoTrack = false)
    metadataCache[cacheKey] = info
    return info
  }

  private fun assetFor(file: File): WritableMap {
    val info = infoFor(file)
    return Arguments.createMap().apply {
      putString("key", file.name.substringBeforeLast('.'))
      putString("localUri", Uri.fromFile(file).toString())
      putDouble("sizeBytes", file.length().toDouble())
      putInt("width", info.width)
      putInt("height", info.height)
      putDouble("durationMs", info.durationMs.toDouble())
      putString("mimeType", mimeForExtension(file.extension))
    }
  }

  private fun mimeForExtension(extension: String): String = when (extension.lowercase()) {
    "webm" -> "video/webm"
    "mkv" -> "video/x-matroska"
    "3gp" -> "video/3gpp"
    else -> "video/mp4"
  }

  private fun extensionFor(contentType: String?): String {
    val type = contentType?.lowercase().orEmpty()
    return when {
      type.contains("webm") -> "webm"
      type.contains("matroska") -> "mkv"
      type.contains("3gpp") -> "3gp"
      else -> "mp4"
    }
  }

  @ReactMethod
  fun cache(url: String, key: String, promise: Promise) {
    if (!validKey(key)) {
      promise.reject("CANVAS_INVALID_KEY", "Invalid Canvas storage key")
      return
    }
    executor.execute {
      var partial: File? = null
      try {
        val existing = filesForKey(key).firstOrNull()
        if (existing != null) {
          try {
            promise.resolve(assetFor(existing))
            return@execute
          } catch (_: Exception) {
            // Corrupt leftover: drop it and fetch a fresh copy below.
            existing.delete()
          }
        }
        val parsed = URL(url)
        if (!parsed.protocol.equals("https", ignoreCase = true)) {
          throw IllegalArgumentException("Canvas media must be an https URL")
        }
        val connection = (parsed.openConnection() as HttpURLConnection).apply {
          requestMethod = "GET"
          connectTimeout = 10_000
          readTimeout = 20_000
          instanceFollowRedirects = true
          setRequestProperty("User-Agent", "Sinc/1.0 (Canvas)")
          setRequestProperty("Accept", "video/*")
        }
        try {
          val status = connection.responseCode
          if (status !in 200..299) {
            throw IllegalArgumentException("Canvas request failed with HTTP $status")
          }
          val declared = connection.contentLengthLong
          if (declared > MAX_BYTES) {
            throw IllegalArgumentException("Canvas video is larger than the allowed size")
          }
          val extension = extensionFor(connection.contentType)
          val target = File(directory, ".part-$key-${System.currentTimeMillis()}")
          partial = target
          var total = 0L
          connection.inputStream.use { input ->
            target.outputStream().use { output ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                total += read
                if (total > MAX_BYTES) {
                  throw IllegalArgumentException("Canvas video is larger than the allowed size")
                }
                output.write(buffer, 0, read)
              }
            }
          }
          if (total <= 0L) throw IllegalArgumentException("Canvas download was empty")
          probeVideo(target, requireVideoTrack = true)
          for (old in filesForKey(key)) old.delete()
          val finalFile = File(directory, "$key.$extension")
          if (!target.renameTo(finalFile)) {
            target.copyTo(finalFile, overwrite = true)
            target.delete()
          }
          partial = null
          promise.resolve(assetFor(finalFile))
        } finally {
          connection.disconnect()
        }
      } catch (error: Exception) {
        partial?.delete()
        promise.reject("CANVAS_DOWNLOAD_FAILED", error.message ?: "Canvas download failed", error)
      }
    }
  }

  @ReactMethod
  fun remove(key: String, promise: Promise) {
    if (!validKey(key)) {
      promise.reject("CANVAS_INVALID_KEY", "Invalid Canvas storage key")
      return
    }
    executor.execute {
      try {
        for (file in filesForKey(key)) file.delete()
        promise.resolve(null)
      } catch (error: Exception) {
        promise.reject("CANVAS_REMOVE_FAILED", error.message, error)
      }
    }
  }

  @ReactMethod
  fun local(key: String, promise: Promise) {
    if (!validKey(key)) {
      promise.reject("CANVAS_INVALID_KEY", "Invalid Canvas storage key")
      return
    }
    executor.execute {
      try {
        val file = filesForKey(key).firstOrNull()
        promise.resolve(if (file != null) assetFor(file) else null)
      } catch (error: Exception) {
        promise.resolve(null)
      }
    }
  }

  @ReactMethod
  fun list(promise: Promise) {
    executor.execute {
      val assets: WritableArray = Arguments.createArray()
      for (file in directory.listFiles()?.sortedBy { it.name } ?: emptyList<File>()) {
        if (!file.isFile || file.name.startsWith(".part-")) continue
        try {
          assets.pushMap(assetFor(file))
        } catch (_: Exception) {
          // A corrupt leftover is visible in stats and can be removed; never
          // crash the storage screen over it.
        }
      }
      promise.resolve(assets)
    }
  }

  @ReactMethod
  fun stats(promise: Promise) {
    executor.execute {
      var bytes = 0L
      var count = 0
      val staleBefore = System.currentTimeMillis() - 24L * 60 * 60 * 1000
      for (file in directory.listFiles() ?: emptyArray<File>()) {
        if (!file.isFile) continue
        if (file.name.startsWith(".part-")) {
          // A crash mid-transfer leaves a partial nobody can resume.
          if (file.lastModified() < staleBefore) file.delete()
          continue
        }
        bytes += file.length()
        count += 1
      }
      promise.resolve(
        Arguments.createMap().apply {
          putDouble("canvasBytes", bytes.toDouble())
          putInt("count", count)
        },
      )
    }
  }

  override fun invalidate() {
    executor.shutdownNow()
    super.invalidate()
  }

  companion object {
    private val KEY_PATTERN = Regex("^[A-Za-z0-9._-]{1,128}$")
    /** A Canvas is a short loop; anything larger is not kept in memory/disk. */
    private const val MAX_BYTES = 60L * 1024 * 1024
    private const val MAX_DURATION_MS = 3L * 60 * 1000
  }
}
