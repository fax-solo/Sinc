package com.sinc.app.modules

import java.io.File

/** Files Sinc can make again, for "Clear temporary files" in the storage settings. */
internal object SincTemporaryFiles {
  /** Anything written to more recently may be in use. */
  private const val IDLE_MS = 10 * 60 * 1000L
  /** A paused download goes on from its unfinished file. */
  private const val PAUSED_MS = 7 * 24 * 60 * 60 * 1000L
  private val UNFINISHED = listOf(".part", ".tmp", ".ytdl")

  fun list(filesDir: File, cacheDir: File, now: Long = System.currentTimeMillis()): List<File> {
    fun filesIn(dir: File) = dir.listFiles()?.filter { it.isFile } ?: emptyList()
    fun List<File>.idleFor(ms: Long) = filter { now - it.lastModified() > ms }
    val unfinished =
      listOf(
        File(filesDir, "sinc_downloads"),
        File(filesDir, "sinc_yt"),
        File(cacheDir, "updates"),
        cacheDir,
      )
        .flatMap(::filesIn)
        .filter { file -> UNFINISHED.any { file.name.endsWith(it) } }
    val made = listOf("updates", "canvas-recent").flatMap { filesIn(File(cacheDir, it)) } - unfinished
    return unfinished.idleFor(PAUSED_MS) + made.idleFor(IDLE_MS)
  }

  /** The newest files up to [maxCount] and [maxBytes]; the first one always stays. */
  fun beyond(files: List<File>, maxCount: Int, maxBytes: Long): List<File> {
    var bytes = 0L
    return files.sortedByDescending { it.lastModified() }.filterIndexed { index, file ->
      bytes += file.length()
      index > 0 && (index >= maxCount || bytes > maxBytes)
    }
  }
}
