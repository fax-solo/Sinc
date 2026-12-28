package com.sinc.app.modules

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.SyncFailedException

/** Writes and finds the copies of the backup file. */
internal object SincBackupFiles {
  /** Reading a bigger file could end the app on a phone with little memory. */
  const val MAX_BYTES = 25 * 1024 * 1024
  private const val COPY_AGE_MS = 24 * 60 * 60 * 1000L

  /** The old file stays until the new one is completely written. */
  @Synchronized
  fun replace(target: File, bytes: ByteArray) {
    val fresh = File("${target.path}.tmp")
    try {
      FileOutputStream(fresh).use { out ->
        out.write(bytes)
        try {
          out.fd.sync()
        } catch (_: SyncFailedException) {
          // Not every storage can confirm it.
        }
      }
      if (fresh.length() != bytes.size.toLong()) throw IOException("The backup is incomplete")
      if (fresh.renameTo(target)) return
      // Some storage does not put one file in the place of another.
      val old = File("${target.path}.old")
      old.delete()
      if (target.exists() && !target.renameTo(old)) throw IOException("Could not replace the backup")
      if (!fresh.renameTo(target)) {
        old.renameTo(target)
        throw IOException("Could not replace the backup")
      }
      old.delete()
    } finally {
      fresh.delete()
    }
  }

  /**
   * Writes the first file, and the others when they are a day old. An older copy
   * can still help when the newest one turns out to be wrong.
   */
  fun save(copies: List<File>, bytes: ByteArray, everyCopy: Boolean) {
    replace(copies.first(), bytes)
    val now = System.currentTimeMillis()
    for (copy in copies.drop(1)) {
      val recent = copy.length() > 0 && now - copy.lastModified() in 0 until COPY_AGE_MS
      if (everyCopy || !recent) runCatching { replace(copy, bytes) }
    }
  }

  fun existing(copies: List<File>): List<File> = copies.filter { it.isFile && it.length() > 0 }
}
