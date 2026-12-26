package com.sinc.app.modules

import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream

/**
 * Keeps one copy of each finished song: the public one.
 *
 * A download is prepared in app storage and then copied to Music/Sinc. The app
 * copy is only deleted after both were read completely and found identical, and
 * after JS saved that the song now plays from the public copy.
 */
internal object SincStoredCopies {
  const val IDENTICAL = "identical"
  const val DIFFERENT = "different"
  const val MISSING = "missing"
  const val UNAVAILABLE = "unavailable"
  const val REMOVED = "removed"

  private val PRIVATE_DIRS = listOf("sinc_downloads", "sinc_yt")
  private const val BUFFER_BYTES = 64 * 1024

  /** The app-storage file behind [uri], or null when it is anything else. */
  fun privateFile(filesDir: File, uri: String): File? {
    if (!uri.startsWith("file://")) return null
    val file = try {
      File(uri.removePrefix("file://")).canonicalFile
    } catch (_: Exception) {
      return null
    }
    val owned = PRIVATE_DIRS.any { File(filesDir, it).canonicalFile == file.parentFile }
    return file.takeIf { owned }
  }

  /** True only when both streams hold exactly the same bytes. */
  fun sameContent(first: InputStream, second: InputStream): Boolean {
    val a = ByteArray(BUFFER_BYTES)
    val b = ByteArray(BUFFER_BYTES)
    while (true) {
      val readA = readFully(first, a)
      val readB = readFully(second, b)
      if (readA != readB) return false
      if (readA == 0) return true
      for (i in 0 until readA) if (a[i] != b[i]) return false
    }
  }

  private fun readFully(input: InputStream, buffer: ByteArray): Int {
    var total = 0
    while (total < buffer.size) {
      val read = input.read(buffer, total, buffer.size - total)
      if (read < 0) break
      total += read
    }
    return total
  }

  /** Compares the app copy with the public one. Changes nothing. */
  fun compare(context: Context, privateUri: String, publicUri: Uri): String {
    val file = privateFile(context.filesDir, privateUri) ?: return UNAVAILABLE
    if (!file.isFile || file.length() == 0L) return UNAVAILABLE
    return try {
      val input = context.contentResolver.openInputStream(publicUri) ?: return UNAVAILABLE
      val same = input.use { public -> file.inputStream().use { sameContent(it, public) } }
      if (same) IDENTICAL else DIFFERENT
    } catch (_: FileNotFoundException) {
      MISSING
    } catch (_: Exception) {
      UNAVAILABLE
    }
  }

  /** Deletes the app copy, but only while the public one is still identical. */
  fun release(context: Context, privateUri: String, publicUri: Uri): String {
    val file = privateFile(context.filesDir, privateUri) ?: return UNAVAILABLE
    if (!file.exists()) return REMOVED
    // Never compare a file with itself and then delete it.
    if (privateFile(context.filesDir, publicUri.toString()) != null) return UNAVAILABLE
    val state = compare(context, privateUri, publicUri)
    if (state != IDENTICAL) return state
    return if (file.delete()) REMOVED else UNAVAILABLE
  }

  /** False only when the public file is certainly gone; null when unknown. */
  fun publicExists(context: Context, publicUri: Uri): Boolean? {
    if (publicUri.scheme != "content" || publicUri.authority != MediaStore.AUTHORITY) return null
    return try {
      val descriptor = context.contentResolver.openFileDescriptor(publicUri, "r") ?: return null
      descriptor.close()
      true
    } catch (_: FileNotFoundException) {
      val mounted = Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED
      if (mounted) false else null
    } catch (_: Exception) {
      null
    }
  }
}
