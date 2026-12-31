package com.sinc.app.modules

import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.util.Log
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
import java.nio.ByteBuffer
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.FutureTask
import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write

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
  /** Cutting a clip takes seconds; the songs after it must not wait for that. */
  private val clipExecutor = Executors.newFixedThreadPool(CLIPS_AT_ONCE)
  /** Fetches the parts of clips that are needed next. */
  private val fetchExecutor = Executors.newFixedThreadPool(CLIPS_AT_ONCE * RangeSource.AHEAD)
  /** Clearing waits for the clips that are being cut, and they for the clearing. */
  private val recentLock = ReentrantReadWriteLock()
  private val metadataCache = java.util.concurrent.ConcurrentHashMap<String, VideoInfo>()

  private val directory: File
    get() = File(reactContext.filesDir, "canvas").apply { mkdirs() }

  /** Clips of recently played songs. Android may clear these when space is low. */
  private val recentDirectory: File
    get() = File(reactContext.cacheDir, "canvas-recent").apply { mkdirs() }

  private fun validKey(key: String): Boolean = KEY_PATTERN.matches(key)

  private fun filesForKey(key: String, from: File = directory): List<File> =
    from.listFiles()?.filter { it.isFile && it.name.startsWith("$key.") } ?: emptyList()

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
      putBoolean("kept", file.parentFile == directory)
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
  fun clip(
    url: String,
    userAgent: String,
    key: String,
    startMs: Double,
    durationMs: Double,
    promise: Promise,
  ) {
    if (!validKey(key)) {
      promise.reject("CANVAS_INVALID_KEY", "Invalid Canvas storage key")
      return
    }
    clipExecutor.execute {
      val part = File(recentDirectory, ".part-$key-${System.nanoTime()}")
      try {
        if (!URL(url).protocol.equals("https", ignoreCase = true)) {
          throw IllegalArgumentException("Canvas media must be an https URL")
        }
        val started = System.currentTimeMillis()
        val asset = recentLock.read {
          RangeSource(url, userAgent, fetchExecutor).use { source ->
            cutClip(source, part, startMs.toLong() * 1000, durationMs.toLong() * 1000)
          }
          probeVideo(part, requireVideoTrack = true)
          val target = File(recentDirectory, "$key.mp4")
          target.delete()
          if (!part.renameTo(target)) throw IllegalStateException("The clip could not be stored")
          trimRecent()
          assetFor(target)
        }
        Log.i(TAG, "clip cut in ${System.currentTimeMillis() - started}ms")
        promise.resolve(asset)
      } catch (error: Exception) {
        part.delete()
        promise.reject("CANVAS_CLIP_FAILED", error.message ?: "The clip failed", error)
      }
    }
  }

  @ReactMethod
  fun keep(key: String, promise: Promise) {
    if (!validKey(key)) {
      promise.reject("CANVAS_INVALID_KEY", "Invalid Canvas storage key")
      return
    }
    executor.execute {
      try {
        val saved = filesForKey(key).firstOrNull()
        val recent = filesForKey(key, recentDirectory).firstOrNull()
        if (saved != null || recent == null) {
          promise.resolve(saved?.let { assetFor(it) })
          return@execute
        }
        // A copy, not a move: this clip may be on screen right now.
        val target = File(directory, recent.name)
        val part = File(directory, ".part-$key-${System.currentTimeMillis()}")
        recent.copyTo(part, overwrite = true)
        if (!part.renameTo(target)) {
          part.delete()
          throw IllegalStateException("The clip could not be stored")
        }
        promise.resolve(assetFor(target))
      } catch (error: Exception) {
        promise.reject("CANVAS_KEEP_FAILED", error.message ?: "The clip was not saved", error)
      }
    }
  }

  /** After another quality was chosen. Waits for a clip that is being cut. */
  @ReactMethod
  fun clearRecent(promise: Promise) {
    clipExecutor.execute {
      recentLock.write { recentDirectory.listFiles()?.forEach { it.delete() } }
      promise.resolve(null)
    }
  }

  private fun trimRecent() {
    val (parts, clips) =
      (recentDirectory.listFiles() ?: return).filter { it.isFile }.partition { it.name.startsWith(".part-") }
    // Left behind when the app was closed while cutting.
    parts.filter { System.currentTimeMillis() - it.lastModified() > STALE_PART_MS }.forEach { it.delete() }
    SincTemporaryFiles.beyond(clips, MAX_RECENT_CLIPS, MAX_RECENT_BYTES).forEach { it.delete() }
  }

  /** Copies the pictures of one part into a file of their own, without re-encoding. */
  private fun cutClip(source: RangeSource, target: File, startUs: Long, lengthUs: Long) {
    val extractor = MediaExtractor()
    var muxer: MediaMuxer? = null
    try {
      extractor.setDataSource(source)
      val track = (0 until extractor.trackCount).firstOrNull { index ->
        extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
      } ?: throw IllegalArgumentException("The video has no picture")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      if (format.containsKey(MediaFormat.KEY_DURATION)) {
        source.expect(startUs, lengthUs, format.getLong(MediaFormat.KEY_DURATION))
      }
      extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      val firstUs = extractor.sampleTime
      if (firstUs < 0) throw IllegalArgumentException("The video ends before the clip")
      val output = MediaMuxer(target.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      muxer = output
      val outputTrack = output.addTrack(format)
      output.start()
      val buffer = ByteBuffer.allocate(MAX_SAMPLE_BYTES)
      val info = MediaCodec.BufferInfo()
      while (true) {
        val timeUs = extractor.sampleTime - firstUs
        if (extractor.sampleTime < 0 || timeUs > lengthUs) break
        val size = extractor.readSampleData(buffer, 0)
        if (size < 0) break
        // Pictures that belong before the first one cannot be shown.
        if (timeUs >= 0) {
          val key = extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0
          info.set(0, size, timeUs, if (key) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
          output.writeSampleData(outputTrack, buffer, info)
        }
        if (!extractor.advance()) break
      }
      output.stop()
    } finally {
      try {
        muxer?.release()
      } catch (_: Exception) {
        // Nothing was written; the first error says why.
      }
      extractor.release()
    }
  }

  /**
   * An online file read in blocks, so that a clip costs only its own part. The
   * blocks that come next are fetched together: one after another, most of the
   * time would go into waiting for answers.
   */
  private class RangeSource(
    private val url: String,
    private val userAgent: String,
    private val executor: ExecutorService,
  ) : MediaDataSource() {
    @Volatile private var size = -1L
    /** No block after this one is fetched before it is asked for. */
    private var lastExpected = -1L
    private val blocks = object : LinkedHashMap<Long, Future<ByteArray>>(16, 0.75f, true) {
      override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, Future<ByteArray>>?) =
        this.size > MAX_BLOCKS
    }

    /** Pictures take about the same room all along the video. */
    fun expect(startUs: Long, lengthUs: Long, totalUs: Long) {
      if (totalUs <= 0) return
      val share = ((startUs + lengthUs).toDouble() / totalUs).coerceIn(0.0, 1.0)
      lastExpected = (share * getSize()).toLong() / BLOCK_BYTES
    }

    @Synchronized
    override fun getSize(): Long {
      if (size < 0) block(0)
      return size
    }

    @Synchronized
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, length: Int): Int {
      if (length == 0) return 0
      if (position >= getSize()) return -1
      val index = position / BLOCK_BYTES
      // The index in front is one block; only the pictures come in a row.
      if (index > 0) for (next in index + 1..minOf(index + AHEAD - 1, lastExpected)) request(next)
      val data = block(index)
      val from = (position % BLOCK_BYTES).toInt()
      val count = minOf(length, data.size - from)
      if (count <= 0) return -1
      System.arraycopy(data, from, buffer, offset, count)
      return count
    }

    private fun request(index: Long): Future<ByteArray> =
      blocks.getOrPut(index) { executor.submit<ByteArray> { fetch(index) } }

    private fun block(index: Long): ByteArray =
      try {
        request(index).get()
      } catch (error: ExecutionException) {
        blocks.remove(index)
        // The video server refuses a request now and then and takes the next one.
        Thread.sleep(RETRY_MS)
        fetch(index).also { data -> blocks[index] = FutureTask { data }.apply { run() } }
      }

    private fun fetch(index: Long): ByteArray {
      val from = index * BLOCK_BYTES
      val connection = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 10_000
        readTimeout = 20_000
        setRequestProperty("User-Agent", userAgent)
        setRequestProperty("Accept-Encoding", "identity")
        setRequestProperty("Range", "bytes=$from-${from + BLOCK_BYTES - 1}")
      }
      try {
        if (connection.responseCode != HttpURLConnection.HTTP_PARTIAL) {
          throw java.io.IOException("Video request failed with HTTP ${connection.responseCode}")
        }
        size = connection.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
          ?: throw java.io.IOException("The video server did not state a size")
        // Read to the end, the connection serves the next block as well.
        return connection.inputStream.use { it.readBytes() }
      } catch (error: Exception) {
        connection.disconnect()
        throw error
      }
    }

    @Synchronized
    override fun close() {
      blocks.values.forEach { it.cancel(true) }
      blocks.clear()
    }

    companion object {
      /** Blocks on their way at the same time. */
      const val AHEAD = 4
      private const val BLOCK_BYTES = 512L * 1024
      private const val MAX_BLOCKS = 8
      private const val RETRY_MS = 300L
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
        for (file in filesForKey(key) + filesForKey(key, recentDirectory)) file.delete()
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
        val saved = filesForKey(key).firstOrNull()
        val recent = if (saved == null) filesForKey(key, recentDirectory).firstOrNull() else null
        // Playing it again makes it the last one to be cleared.
        recent?.setLastModified(System.currentTimeMillis())
        promise.resolve((saved ?: recent)?.let { assetFor(it) })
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
    clipExecutor.shutdownNow()
    fetchExecutor.shutdownNow()
    super.invalidate()
  }

  companion object {
    private const val TAG = "SincCanvas"
    private const val CLIPS_AT_ONCE = 2
    private const val STALE_PART_MS = 10 * 60 * 1000L
    private val KEY_PATTERN = Regex("^[A-Za-z0-9._-]{1,128}$")
    /** A Canvas is a short loop; anything larger is not kept in memory/disk. */
    private const val MAX_BYTES = 60L * 1024 * 1024
    private const val MAX_RECENT_CLIPS = 30
    private const val MAX_RECENT_BYTES = 200L * 1024 * 1024
    private const val MAX_SAMPLE_BYTES = 2 * 1024 * 1024
    private const val MAX_DURATION_MS = 3L * 60 * 1000
  }
}
