package com.sinc.app.modules

import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import java.io.File

/**
 * Public download folders the app may publish into.
 *
 * Only standard media collections are allowed: MediaStore cannot expose
 * arbitrary paths, and a whitelist keeps a malformed JS value from escaping
 * shared storage. Backups intentionally stay in Music/Sinc.
 */
object SincStorageFolders {
  const val DEFAULT = "Music/Sinc"
  private const val DOWNLOADS = "Downloads/Sinc"
  private const val DOCUMENTS = "Documents/Sinc"
  val ALLOWED: List<String> = listOf(DEFAULT, DOWNLOADS, DOCUMENTS)

  /** Whitelisted folder, defaulting to Music/Sinc for empty/unknown input. */
  fun relativeDir(requested: String?): String {
    val normalized = requested?.trim()?.trim('/') ?: return DEFAULT
    return if (ALLOWED.contains(normalized)) normalized else DEFAULT
  }

  /** The folder's real name: what phones show as "Downloads" is "Download". */
  fun path(requested: String?): String {
    val folder = relativeDir(requested)
    return if (folder == DOWNLOADS) "Download/Sinc" else folder
  }

  /** How MediaStore writes the folder of a stored file, with a slash at the end. */
  fun storedPath(requested: String?): String = "${path(requested)}/"

  /** The music collection takes files in Music only; the others have their own. */
  @RequiresApi(Build.VERSION_CODES.Q)
  fun collection(requested: String?): Uri = when (relativeDir(requested)) {
    DOWNLOADS -> MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    DOCUMENTS -> MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    else -> MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
  }

  /** Direct file location used for legacy (pre-Q) writes and scanning. */
  fun publicDir(requested: String?): File =
    File(Environment.getExternalStorageDirectory(), path(requested))
}
