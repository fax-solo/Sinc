package com.sinc.app.modules

import android.os.Environment

/**
 * Public download folders the app may publish into.
 *
 * Only standard media collections are allowed: MediaStore cannot expose
 * arbitrary paths, and a whitelist keeps a malformed JS value from escaping
 * shared storage. Backups intentionally stay in Music/Sinc.
 */
object SincStorageFolders {
  const val DEFAULT = "Music/Sinc"
  val ALLOWED: List<String> = listOf(DEFAULT, "Downloads/Sinc", "Documents/Sinc")

  /** Whitelisted folder, defaulting to Music/Sinc for empty/unknown input. */
  fun relativeDir(requested: String?): String {
    val normalized = requested?.trim()?.trim('/') ?: return DEFAULT
    return if (ALLOWED.contains(normalized)) normalized else DEFAULT
  }

  /** Top-level public directory name: "Music", "Downloads" or "Documents". */
  fun baseDir(requested: String?): String = relativeDir(requested).substringBefore('/')

  /** Subdirectory below the public root ("Sinc"). */
  fun subDir(requested: String?): String = relativeDir(requested).substringAfter('/', "Sinc")

  /** Direct file location used for legacy (pre-Q) writes and scanning. */
  fun publicDir(requested: String?): java.io.File {
    val top = when (baseDir(requested)) {
      Environment.DIRECTORY_DOWNLOADS -> Environment.DIRECTORY_DOWNLOADS
      Environment.DIRECTORY_DOCUMENTS -> Environment.DIRECTORY_DOCUMENTS
      else -> Environment.DIRECTORY_MUSIC
    }
    return java.io.File(Environment.getExternalStoragePublicDirectory(top), subDir(requested))
  }
}
