package com.sinc.app.modules

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request

/** One published version of Sinc. The checksum names its exact bytes. */
internal data class SincRelease(val url: String, val sha256: String, val version: String)

/**
 * Downloads one update file so that no received byte is lost.
 *
 * Everything goes straight into an unfinished file named after the checksum.
 * A lost connection, a closed app or a restarted phone leaves that file where
 * it is, and the next run asks the server only for the rest. The whole file is
 * checked before it gets its final name.
 */
internal class SincUpdateDownload(
  private val client: OkHttpClient,
  private val release: SincRelease,
  private val dir: File,
  private val retryAfterMs: LongArray = RETRY_AFTER_MS,
  private val onProgress: (phase: String, bytes: Long, total: Long) -> Unit,
) {
  class Cancelled : IOException("The update download was stopped.")
  class WrongChecksum : IOException("The update failed SHA-256 verification and was not installed.")
  private class Refused(status: Int) : IOException("Update server returned HTTP $status")

  private val part = partFile(dir, release)
  @Volatile private var stopped = false
  @Volatile private var call: Call? = null

  fun stop() {
    stopped = true
    call?.cancel()
  }

  fun run(): File {
    val target = apkFile(dir, release)
    if (target.isFile) return target
    dir.mkdirs()
    var failures = 0
    while (true) {
      val before = part.length()
      try {
        val total = receive()
        onProgress("verifying", part.length(), total)
        if (sha256Of(part) != release.sha256) {
          part.delete()
          // A continued file may have been damaged earlier: one clean attempt.
          if (before == 0L) throw WrongChecksum()
          continue
        }
        if (stopped) throw Cancelled()
        if (!part.renameTo(target)) throw IOException("Could not save the update.")
        return target
      } catch (error: IOException) {
        if (stopped) throw Cancelled()
        if (error is WrongChecksum || error is Refused) throw error
        if (part.length() > before) failures = 0
        if (failures >= retryAfterMs.size) throw error
        onProgress("waiting", part.length(), -1)
        pause(retryAfterMs[failures])
        failures += 1
      }
    }
  }

  /** Adds what is missing to the unfinished file and returns the full size. */
  private fun receive(): Long {
    if (stopped) throw Cancelled()
    val have = part.length()
    val request = Request.Builder()
      .url(release.url)
      .header("User-Agent", "Sinc-Android-Updater")
      .header("Accept", "application/octet-stream")
      .header("Accept-Encoding", "identity")
      .apply { if (have > 0) header("Range", "bytes=$have-") }
      .build()
    val current = client.newCall(request)
    call = current
    if (stopped) throw Cancelled()
    current.execute().use { response ->
      val range = response.header("Content-Range")
      if (response.code == 416 && have > 0) {
        // Nothing after our last byte: either complete or not this file.
        if (range?.substringAfter('/')?.toLongOrNull() == have) return have
        part.delete()
        throw IOException("The saved part did not fit the update.")
      }
      if (response.code in 400..499 && response.code != 408 && response.code != 429) {
        throw Refused(response.code)
      }
      if (!response.isSuccessful) throw IOException("Update server returned HTTP ${response.code}")
      val continued = response.code == 206
      if (continued && range?.startsWith("bytes $have-") != true) {
        part.delete()
        throw IOException("The update server sent the wrong part.")
      }
      val body = response.body ?: throw IOException("Update server returned an empty response")
      var bytes = if (continued) have else 0L
      val total = if (body.contentLength() >= 0) bytes + body.contentLength() else -1L
      onProgress("downloading", bytes, total)
      body.byteStream().use { input ->
        FileOutputStream(part, continued).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val read = input.read(buffer)
            if (read == -1) break
            output.write(buffer, 0, read)
            bytes += read
            onProgress("downloading", bytes, total)
          }
        }
      }
      if (bytes == 0L || (total >= 0 && bytes != total)) {
        throw IOException("The update download ended too early.")
      }
      return bytes
    }
  }

  private fun pause(ms: Long) {
    val until = System.nanoTime() + ms * 1_000_000
    while (System.nanoTime() < until) {
      if (stopped) throw Cancelled()
      Thread.sleep(minOf(ms, 200))
    }
  }

  companion object {
    /** About five minutes without a single new byte before giving up. */
    private val RETRY_AFTER_MS =
      longArrayOf(1_000, 3_000, 5_000, 10_000, 20_000, 30_000, 30_000, 60_000, 60_000, 60_000)
    private val FILE_NAME = Regex("^sinc-(\\d+(?:\\.\\d+)*)-[0-9a-f]{16}\\.apk(\\.part)?$")

    fun apkFile(dir: File, release: SincRelease): File {
      val version = release.version.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "update" }
      return File(dir, "sinc-$version-${release.sha256.take(16)}.apk")
    }

    fun partFile(dir: File, release: SincRelease): File =
      File(dir, "${apkFile(dir, release).name}.part")

    /** Files of versions the phone already has, and leftovers nobody can continue. */
    fun outdated(files: List<File>, installedVersion: String): List<File> = files.filter { file ->
      val version = FILE_NAME.find(file.name)?.groupValues?.get(1)
      version == null || !isNewer(version, installedVersion)
    }

    internal fun isNewer(version: String, than: String): Boolean {
      val a = version.split('.').map { it.toIntOrNull() ?: 0 }
      val b = than.split('.').map { it.toIntOrNull() ?: 0 }
      for (i in 0 until maxOf(a.size, b.size)) {
        val difference = (a.getOrNull(i) ?: 0) - (b.getOrNull(i) ?: 0)
        if (difference != 0) return difference > 0
      }
      return false
    }

    private fun sha256Of(file: File): String {
      val digest = MessageDigest.getInstance("SHA-256")
      file.inputStream().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val read = input.read(buffer)
          if (read == -1) break
          digest.update(buffer, 0, read)
        }
      }
      return digest.digest().joinToString("") { "%02x".format(it) }
    }
  }
}
