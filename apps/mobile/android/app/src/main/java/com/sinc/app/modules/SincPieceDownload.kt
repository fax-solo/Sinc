package com.sinc.app.modules

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Downloads a song from YouTube's audio server in small pieces.
 *
 * Asked for a whole file, that server sends it at about twice the speed of
 * listening. Pieces of a megabyte come at full speed, several at once. Finished
 * pieces are noted next to the file, so an interrupted download continues.
 */
object SincPieceDownload {
  const val PIECE_BYTES = 1024L * 1024
  private const val CONNECTIONS = 4
  /** For all songs together: more would only make each one slower. */
  private val connections = Semaphore(12, true)
  private const val TIMEOUT_MS = 15_000
  private val RETRY_AFTER_MS = longArrayOf(500, 1_500, 3_000)

  /** [key] names the exact bytes: addresses change, the file behind them does not. */
  data class Source(val url: String, val length: Long, val extension: String, val key: String)

  /** Null when the address is not one plain audio file of a known length. */
  fun sourceOf(url: String): Source? {
    val host = Regex("^https://([^/?#]+)/videoplayback\\?").find(url)?.groupValues?.get(1)
    if (host == null || !host.endsWith(".googlevideo.com")) return null
    val query = url.substringAfter('?').substringBefore('#').split('&').associate {
      it.substringBefore('=') to URLDecoder.decode(it.substringAfter('=', ""), "UTF-8")
    }
    val length = query["clen"]?.toLongOrNull()?.takeIf { it > 0 } ?: return null
    val extension = when (query["mime"]) {
      "audio/mp4" -> "m4a"
      "audio/webm" -> "webm"
      else -> return null
    }
    val key = listOf(query["itag"], length, query["lmt"], query["dur"]).joinToString("-")
    return Source(url, length, extension, key)
  }

  fun pieces(length: Long): List<LongRange> =
    (0 until length step PIECE_BYTES).map { it..minOf(length, it + PIECE_BYTES) - 1 }

  /** Which pieces an earlier run finished, when it was the same file. */
  fun finished(notes: String?, key: String, count: Int): Set<Int> {
    val lines = notes?.lines() ?: return emptySet()
    if (lines.firstOrNull() != key) return emptySet()
    return lines.drop(1).mapNotNull { it.toIntOrNull() }.filter { it in 0 until count }.toSet()
  }

  fun download(
    source: Source,
    template: File,
    stopped: () -> Boolean,
    onProgress: (Long) -> Unit,
  ): File {
    // Both end in ".part", which the rest of the downloader takes for unfinished.
    val part = File(template.parentFile, "${template.name}.pieces.part")
    val notes = File(template.parentFile, "${template.name}.notes.part")
    val pieces = pieces(source.length)
    val done = finished(
      notes.takeIf { it.isFile && part.length() == source.length }?.readText(),
      source.key,
      pieces.size,
    )
    if (done.isEmpty()) {
      part.delete()
      notes.writeText(source.key)
    }
    val waiting = ConcurrentLinkedQueue(pieces.indices.filterNot { it in done })
    val written = AtomicLong(done.sumOf { pieces[it].last - pieces[it].first + 1 })
    val failure = AtomicReference<Exception?>()
    val halted = { failure.get() != null || stopped() }
    val workers = Executors.newFixedThreadPool(CONNECTIONS)
    RandomAccessFile(part, "rw").use { file ->
      file.setLength(source.length)
      repeat(CONNECTIONS) {
        workers.execute {
          try {
            while (!halted()) {
              val index = waiting.poll() ?: break
              if (!withConnection(halted) { fetch(source.url, pieces[index], file, written, halted) }) break
              if (!halted()) synchronized(notes) { notes.appendText("\n$index") }
            }
          } catch (error: Exception) {
            failure.compareAndSet(null, error)
          }
        }
      }
      workers.shutdown()
      try {
        while (!workers.awaitTermination(300, TimeUnit.MILLISECONDS)) onProgress(written.get())
      } catch (interrupted: InterruptedException) {
        failure.compareAndSet(null, interrupted)
        workers.shutdownNow()
        workers.awaitTermination(TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
      }
    }
    failure.get()?.let { throw it }
    if (stopped()) throw IOException("Download stopped")
    val result = File(template.parentFile, "${template.name}.${source.extension}")
    result.delete()
    if (!part.renameTo(result)) throw IOException("Could not finish the download")
    notes.delete()
    return result
  }

  /** False when the download was stopped before a connection was free. */
  internal fun withConnection(halted: () -> Boolean, work: () -> Unit): Boolean {
    while (!connections.tryAcquire(300, TimeUnit.MILLISECONDS)) if (halted()) return false
    try {
      work()
    } finally {
      connections.release()
    }
    return true
  }

  private fun fetch(
    url: String,
    piece: LongRange,
    file: RandomAccessFile,
    written: AtomicLong,
    halted: () -> Boolean,
  ) {
    var attempt = 0
    while (true) {
      var received = 0L
      try {
        read(url, piece, halted) { buffer, count ->
          val chunk = ByteBuffer.wrap(buffer, 0, count)
          var position = piece.first + received
          while (chunk.hasRemaining()) position += file.channel.write(chunk, position)
          received += count
          written.addAndGet(count.toLong())
        }
        if (halted() || received == piece.last - piece.first + 1) return
        throw IOException("unexpected end of stream")
      } catch (error: IOException) {
        written.addAndGet(-received)
        // A refusal is repeated once: now and then it is a hiccup.
        val tries = if (error is Refused) 1 else RETRY_AFTER_MS.size
        if (attempt >= tries || halted()) throw error
        Thread.sleep(RETRY_AFTER_MS[attempt])
        attempt += 1
      }
    }
  }

  private class Refused(status: Int) : IOException("HTTP Error $status")

  private fun read(
    url: String,
    piece: LongRange,
    halted: () -> Boolean,
    onBytes: (ByteArray, Int) -> Unit,
  ) {
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = TIMEOUT_MS
      connection.setRequestProperty("Range", "bytes=${piece.first}-${piece.last}")
      connection.setRequestProperty("Accept-Encoding", "identity")
      val status = connection.responseCode
      if (status in 400..499) throw Refused(status)
      if (status != 206) throw IOException("HTTP Error $status")
      val buffer = ByteArray(64 * 1024)
      connection.inputStream.use { input ->
        var left = piece.last - piece.first + 1
        while (left > 0 && !halted()) {
          val count = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
          if (count < 0) return
          onBytes(buffer, count)
          left -= count
        }
      }
    } finally {
      connection.disconnect()
    }
  }
}
