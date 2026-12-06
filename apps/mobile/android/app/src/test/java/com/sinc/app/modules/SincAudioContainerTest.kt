package com.sinc.app.modules

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SincAudioContainerTest {

  /** Mimics Android's MimeTypeMap: no audio/webm, .webm is video/webm. */
  private val androidLike = object : MimeLookup {
    private val mimeToExt =
      mapOf(
        "audio/mpeg" to "mp3",
        "audio/mp4" to "m4a",
        "audio/ogg" to "ogg",
        "audio/aac" to "aac",
        "audio/flac" to "flac",
        "audio/wav" to "wav",
        "video/webm" to "webm",
      )
    private val extToMime = mimeToExt.entries.associate { (mime, ext) -> ext to mime }

    override fun extensionForMime(mime: String): String? = mimeToExt[mime]

    override fun mimeForExtension(extension: String): String? = extToMime[extension.lowercase()]
  }

  @Test
  fun `detects common audio containers from magic bytes`() {
    assertEquals(AudioContainer.MP3, SincAudioContainer.detectFormat(byteArrayOf(0x49, 0x44, 0x33, 0x04)).container)
    assertEquals(
      AudioContainer.OGG,
      SincAudioContainer.detectFormat("OggS".toByteArray() + ByteArray(4)).container,
    )
    assertEquals(
      AudioContainer.FLAC,
      SincAudioContainer.detectFormat("fLaC".toByteArray() + ByteArray(4)).container,
    )
    assertEquals(
      AudioContainer.WAV,
      SincAudioContainer.detectFormat(
        "RIFF".toByteArray() + ByteArray(4) + "WAVE".toByteArray(),
      ).container,
    )
    assertEquals(
      AudioContainer.WEBM,
      SincAudioContainer.detectFormat(byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte())).container,
    )
    val ftyp = ByteArray(12)
    "ftyp".toByteArray().copyInto(ftyp, 4)
    assertEquals(AudioContainer.M4A, SincAudioContainer.detectFormat(ftyp).container)
  }

  @Test
  fun `detects ADTS AAC before MPEG audio`() {
    assertEquals(
      AudioContainer.AAC,
      SincAudioContainer.detectFormat(
        byteArrayOf(0xFF.toByte(), 0xF1.toByte(), 0x50.toByte(), 0x80.toByte()),
      ).container,
    )
  }

  @Test
  fun `unknown files stay unknown and never become mp3`() {
    val unknown = SincAudioContainer.detectFormat(ByteArray(16))
    assertEquals(AudioContainer.UNKNOWN, unknown.container)
    assertNull(unknown.extension)
    assertNull(unknown.mimeType)
    assertFalse(unknown.known)
    assertFalse(unknown.playableBySinc)

    val tmp = File.createTempFile("sinc-container", ".bin")
    try {
      assertNull(SincAudioContainer.detectExtension(tmp))
    } finally {
      tmp.delete()
    }
  }

  @Test
  fun `rejects a RIFF container that is not WAVE`() {
    // RIFF....AVI must not be treated as audio.
    val avi = "RIFF".toByteArray() + ByteArray(4) + "AVI ".toByteArray()
    assertEquals(AudioContainer.UNKNOWN, SincAudioContainer.detectFormat(avi).container)
  }

  @Test
  fun `platform compatibility mirrors MediaStore instead of a whitelist`() {
    assertTrue(
      SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.MP3), androidLike),
    )
    assertTrue(
      SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.OGG), androidLike),
    )
    assertTrue(
      SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.M4A), androidLike),
    )
    // audio/webm is unknown to MimeTypeMap.
    assertFalse(
      SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.WEBM), androidLike),
    )
    assertFalse(
      SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.UNKNOWN), androidLike),
    )

    // A device that does not know audio/ogg falls back instead of assuming.
    val noOgg = object : MimeLookup {
      override fun extensionForMime(mime: String): String? =
        if (mime == "audio/ogg") null else androidLike.extensionForMime(mime)

      override fun mimeForExtension(extension: String): String? =
        androidLike.mimeForExtension(extension)
    }
    assertFalse(SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.OGG), noOgg))

    // A device where .ogg resolves to a video MIME is not publishable either.
    val wrongFamily = object : MimeLookup {
      override fun extensionForMime(mime: String): String? =
        androidLike.extensionForMime(mime)

      override fun mimeForExtension(extension: String): String? =
        if (extension == "ogg") "video/ogg" else androidLike.mimeForExtension(extension)
    }
    assertFalse(
      SincAudioContainer.isPlatformPublishable(AudioFormat(AudioContainer.OGG), wrongFamily),
    )
  }

  @Test
  fun `renames a mislabeled file to the detected container without clobbering`() {
    val tmp = File.createTempFile("sinc-container", ".mp3")
    try {
      tmp.writeBytes("OggS".toByteArray() + ByteArray(8))
      val renamed = SincAudioContainer.retarget(tmp, "ogg")
      assertEquals("ogg", renamed.extension)
      assertEquals(false, tmp.exists())
      assertEquals(true, renamed.exists())

      // A second file with the same stem must not overwrite the first.
      val other = File(renamed.parentFile, "${renamed.nameWithoutExtension}.mp3")
      other.writeBytes(byteArrayOf(0x49, 0x44, 0x33, 0x04))
      val renamedAgain = SincAudioContainer.retarget(other, "ogg")
      assertEquals("ogg", renamedAgain.extension)
      assertTrue(renamed.exists())
      assertTrue(renamedAgain.exists())
      assertEquals(false, renamed.canonicalPath == renamedAgain.canonicalPath)
      renamed.delete()
      renamedAgain.delete()
      other.delete()
    } finally {
      tmp.delete()
    }
  }
}
