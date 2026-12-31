package com.sinc.app.modules

import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.provider.MediaStore
import android.util.Log
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.UUID

/**
 * Adds the song information to files that were saved without it. The new file
 * is finished in app storage first; only then does it replace the bytes of the
 * saved one, which keeps its address. If the app is closed in the middle of
 * that, the next repair finishes the job.
 */
internal object SincTagRepair {
  private const val LOG_TAG = "SincTagRepair"
  private const val DIRECTORY = "sinc_tag_repair"
  private const val PLACES = ".places"

  class Result(val status: String, val sizeBytes: Long = 0)

  fun repair(
    context: Context,
    places: List<Uri>,
    title: String?,
    artist: String?,
    album: String?,
    artworkUrl: String?,
  ): Result {
    val directory = File(context.filesDir, DIRECTORY).apply { mkdirs() }
    finishInterrupted(context, directory)
    val from = places.firstOrNull() ?: return Result("missing")
    val name = UUID.randomUUID().toString()
    val old = File(directory, "$name.old")
    val new = File(directory, "$name.new")
    val list = File(directory, name + PLACES)
    try {
      val input = context.contentResolver.openInputStream(from) ?: return Result("missing")
      input.use { source -> old.outputStream().use { source.copyTo(it) } }
      val before = SincMediaTagger.taggedAs(old)
      if (before >= SincMediaTagger.fullyTagged(old, artworkUrl)) return Result("ok", old.length())
      old.copyTo(new)
      SincMediaTagger.tagInPlace(new, title, artist, album, artworkUrl)
      if (SincMediaTagger.taggedAs(new) <= before || !soundsLike(old, new)) return Result("failed")
      for (place in places) {
        // Refused before anything was changed when another install saved it.
        val writable = context.contentResolver.openFileDescriptor(place, "rw") ?: return Result("missing")
        writable.close()
      }
      list.writeText(places.joinToString("\n"))
      try {
        places.forEach { replace(context, new, it) }
      } catch (error: Exception) {
        places.forEach { replace(context, old, it) }
        throw error
      }
      list.delete()
      return Result("fixed", new.length())
    } catch (_: FileNotFoundException) {
      return Result("missing")
    } catch (_: SecurityException) {
      return Result("denied")
    } catch (error: Exception) {
      Log.w(LOG_TAG, "repair failed: ${error.message}")
      return Result("failed")
    } finally {
      // Still listed: the file is only half written, and this is its only good copy.
      if (!list.exists()) new.delete()
      old.delete()
    }
  }

  private fun finishInterrupted(context: Context, directory: File) {
    for (list in directory.listFiles { file -> file.name.endsWith(PLACES) }.orEmpty()) {
      val new = File(directory, list.name.removeSuffix(PLACES) + ".new")
      if (new.isFile) {
        for (place in list.readLines().filter { it.isNotBlank() }.map(Uri::parse)) {
          try {
            replace(context, new, place)
          } catch (error: Exception) {
            // The song was deleted meanwhile, or is no longer ours.
            Log.w(LOG_TAG, "could not finish a repair: ${error.message}")
          }
        }
      }
      list.delete()
    }
    directory.listFiles().orEmpty().forEach { it.delete() }
  }

  private fun soundsLike(old: File, new: File): Boolean {
    val before = SincAudioProbe.probeAudio(old)
    val after = SincAudioProbe.probeAudio(new)
    return after.hasAudioStream && Math.abs(after.durationMs - before.durationMs) <= 1_000
  }

  private fun replace(context: Context, source: File, place: Uri) {
    val resolver = context.contentResolver
    val output = resolver.openOutputStream(place, "rwt") ?: throw IOException("Cannot write the song")
    val written = output.use { target -> source.inputStream().use { it.copyTo(target) } }
    if (written != source.length()) throw IOException("Only a part was written")
    if (place.scheme != "content") return
    val path = resolver.query(place, arrayOf(MediaStore.MediaColumns.DATA), null, null, null)
      ?.use { if (it.moveToFirst()) it.getString(0) else null }
    // Other players read the names from Android's list, not from the file.
    if (!path.isNullOrBlank()) {
      MediaScannerConnection.scanFile(context, arrayOf(path), null, null)
    }
  }
}
