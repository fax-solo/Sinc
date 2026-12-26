package com.sinc.app.modules

import java.io.File
import java.io.InputStream
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class SincStoredCopiesTest {
  private lateinit var filesDir: File

  @Before
  fun setUp() {
    filesDir = Files.createTempDirectory("sinc-copies-test").toFile()
  }

  @After
  fun tearDown() {
    filesDir.deleteRecursively()
  }

  /** Hands out a few bytes at a time, like a slow provider stream. */
  private class Trickle(private val source: InputStream) : InputStream() {
    override fun read(): Int = source.read()
    override fun read(b: ByteArray, off: Int, len: Int): Int = source.read(b, off, minOf(len, 777))
  }

  private fun bytes(size: Int) = ByteArray(size) { (it % 251).toByte() }

  @Test
  fun identicalContentMatchesWhateverTheReadSizes() {
    val data = bytes(200_000)
    assertTrue(SincStoredCopies.sameContent(data.inputStream(), Trickle(data.inputStream())))
  }

  @Test
  fun oneChangedOrMissingByteIsADifference() {
    val data = bytes(200_000)
    val changed = data.copyOf().also { it[199_999] = (it[199_999] + 1).toByte() }
    assertFalse(SincStoredCopies.sameContent(data.inputStream(), changed.inputStream()))
    assertFalse(
      SincStoredCopies.sameContent(data.inputStream(), data.copyOf(199_999).inputStream()),
    )
    assertFalse(SincStoredCopies.sameContent(data.inputStream(), ByteArray(0).inputStream()))
  }

  @Test
  fun onlyFilesDirectlyInTheDownloadFoldersMayBeReleased() {
    val song = File(filesDir, "sinc_yt/song.m4a")
    assertEquals(
      song.canonicalFile,
      SincStoredCopies.privateFile(filesDir, "file://${song.absolutePath}"),
    )
    for (path in listOf("other/song.m4a", "sinc_yt/../settings.json", "sinc_yt/a/song.m4a")) {
      assertNull(SincStoredCopies.privateFile(filesDir, "file://${File(filesDir, path).path}"))
    }
    assertNull(SincStoredCopies.privateFile(filesDir, "content://media/external/audio/media/1"))
  }
}
