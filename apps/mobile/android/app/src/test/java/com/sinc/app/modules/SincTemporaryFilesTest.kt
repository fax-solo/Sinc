package com.sinc.app.modules

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

class SincTemporaryFilesTest {
  private lateinit var root: File
  private val now = System.currentTimeMillis()

  @Before
  fun setUp() {
    root = Files.createTempDirectory("sinc-temporary-test").toFile()
  }

  @After
  fun tearDown() {
    root.deleteRecursively()
  }

  private fun file(path: String, ageMinutes: Long, size: Int = 1): File = File(root, path).apply {
    parentFile?.mkdirs()
    writeBytes(ByteArray(size))
    setLastModified(now - ageMinutes * 60_000)
  }

  @Test
  fun songsAndRunningDownloadsStay() {
    file("files/sinc_yt/song.mp3", 60)
    file("files/sinc_yt/running.pieces.part", 1)
    file("files/sinc_yt/paused.pieces.part", 24 * 60)
    file("files/canvas/saved.mp4", 60)
    file("cache/sinc-yt-url-cache.json", 60)
    file("cache/updates/new.apk", 2)
    file("cache/updates/paused.apk.part", 24 * 60)
    val old = listOf(
      file("files/sinc_yt/old.pieces.part", 8 * 24 * 60),
      file("files/sinc_downloads/old.part", 8 * 24 * 60),
      file("cache/updates/old.apk", 60),
      file("cache/updates/forgotten.apk.part", 8 * 24 * 60),
      file("cache/canvas-recent/clip.mp4", 60),
    )
    val found = SincTemporaryFiles.list(File(root, "files"), File(root, "cache"), now)
    assertEquals(old.map { it.name }.sorted(), found.map { it.name }.sorted())
  }

  @Test
  fun theNewestFilesStayWithinTheLimits() {
    val files = (1L..5L).map { file("clip$it", it, size = 10) }
    assertEquals(files.drop(3), SincTemporaryFiles.beyond(files, 3, 1000))
    assertEquals(files.drop(2), SincTemporaryFiles.beyond(files, 5, 25))
    assertEquals(files.drop(1), SincTemporaryFiles.beyond(files, 5, 1))
  }
}
