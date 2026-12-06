package com.sinc.app.modules

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * JVM coverage for the WebM publication strategy. FFmpeg and the audio probe
 * are injected fakes, so the container decisions and lifecycle rules run
 * without a device.
 */
class SincAudioPublicationTest {
  private lateinit var dir: File

  private val webmHeader = byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte())

  @Before
  fun setUp() {
    dir = Files.createTempDirectory("sinc-publication-test").toFile()
  }

  @After
  fun tearDown() {
    dir.deleteRecursively()
  }

  private fun webm(name: String = "song.webm"): File =
    File(dir, name).apply {
      writeBytes(webmHeader + ByteArray(64))
    }

  private fun validProbe(durationMs: Long = 180_000L): (File) -> SincAudioPublication.ProbeOutcome =
    { file ->
      if (file.isFile && file.length() > 0L) {
        SincAudioPublication.ProbeOutcome(true, true, durationMs)
      } else {
        SincAudioPublication.ProbeOutcome(false, false, 0L)
      }
    }

  /** Fake ffmpeg that writes a container-shaped output for the requested muxer. */
  private fun fakeFfmpeg(
    acceptCopy: Boolean = true,
    acceptAac: Boolean = true,
  ): Pair<(List<String>, Long) -> SincAudioPublication.FfmpegOutcome, MutableList<List<String>>> {
    val calls = mutableListOf<List<String>>()
    val runner: (List<String>, Long) -> SincAudioPublication.FfmpegOutcome = { args, _ ->
      calls += args
      val output = File(args.last())
      val copy = args.contains("copy")
      if (copy && !acceptCopy) {
        SincAudioPublication.FfmpegOutcome(1, "muxer does not support opus")
      } else if (!copy && !acceptAac) {
        SincAudioPublication.FfmpegOutcome(1, "encoder not found")
      } else {
        val magic =
          if (output.extension == "ogg") "OggS".toByteArray()
          else ByteArray(4) { 0 }.also { "ftyp".toByteArray().copyInto(it, 0) }
        output.writeBytes(magic + ByteArray(32))
        SincAudioPublication.FfmpegOutcome(0)
      }
    }
    return runner to calls
  }

  private fun processor(
    runFfmpeg: (List<String>, Long) -> SincAudioPublication.FfmpegOutcome,
    probe: (File) -> SincAudioPublication.ProbeOutcome = validProbe(),
  ) = SincAudioPublication.Processor(runFfmpeg, probe)

  @Test
  fun `detects webm from the actual EBML signature and keeps its truthful mime`() {
    val file = webm()
    assertEquals("webm", SincAudioContainer.detectExtension(file))
    assertEquals("audio/webm", SincAudioContainer.mimeForExtension("webm"))
    // Truthful MIME, but not something Android's audio stack can publish.
    assertTrue(SincAudioPublication.requiresConversion("webm"))
    assertFalse(SincAudioPublication.isAndroidAudioMime("audio/webm"))
  }

  @Test
  fun `non-webm containers pass through untouched`() {
    val file = File(dir, "song.mp3").apply { writeBytes(byteArrayOf(0x49, 0x44, 0x33, 0x04)) }
    val (runner, calls) = fakeFfmpeg()
    val outcome = processor(runner).prepare(file)
    assertFalse(outcome.converted)
    assertEquals(file, outcome.file)
    assertEquals("audio/mpeg", outcome.mimeType)
    assertTrue(calls.isEmpty())
    assertNull(outcome.error)
  }

  @Test
  fun `remuxes webm opus losslessly to ogg`() {
    val file = webm()
    val (runner, calls) = fakeFfmpeg()
    val outcome = processor(runner).prepare(file)

    assertTrue(outcome.converted)
    assertTrue(outcome.lossless)
    assertEquals("ogg", outcome.extension)
    assertEquals("audio/ogg", outcome.mimeType)
    assertTrue(SincAudioPublication.isAndroidAudioMime(outcome.mimeType))
    assertEquals("OggS", outcome.file.inputStream().use { String(it.readNBytes(4)) })
    // The audio stream is copied, never re-encoded.
    assertTrue(calls.first().contains("copy"))
    assertFalse(calls.first().contains("aac"))
    // The original is only dropped after the replacement was validated.
    assertFalse(file.exists())
  }

  @Test
  fun `remuxes webm vorbis losslessly to ogg`() {
    // Vorbis in WebM goes through the same `-c:a copy` path; the muxer decides
    // whether the codec is accepted. Here it is.
    val file = webm("vorbis.webm")
    val (runner, _) = fakeFfmpeg()
    val outcome = processor(runner).prepare(file)
    assertTrue(outcome.converted)
    assertTrue(outcome.lossless)
    assertEquals("audio/ogg", outcome.mimeType)
  }

  @Test
  fun `falls back to a real aac conversion when the lossless remux is unsupported`() {
    val file = webm()
    val (runner, calls) = fakeFfmpeg(acceptCopy = false, acceptAac = true)
    val outcome = processor(runner).prepare(file)

    assertTrue(outcome.converted)
    assertFalse(outcome.lossless)
    assertEquals("m4a", outcome.extension)
    assertEquals("audio/mp4", outcome.mimeType)
    assertTrue(SincAudioPublication.isAndroidAudioMime(outcome.mimeType))
    assertEquals(2, calls.size)
    assertTrue(calls[1].contains("aac"))
    assertFalse(file.exists())
  }

  @Test
  fun `conversion failure preserves the original webm`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg(acceptCopy = false, acceptAac = false)
    val outcome = processor(runner).prepare(file)

    assertFalse(outcome.converted)
    assertNotNull(outcome.error)
    assertEquals(file, outcome.file)
    assertTrue(file.isFile)
    assertEquals("webm", file.extension)
    // No half-written conversion artifacts are left behind.
    assertEquals(
      0,
      dir.listFiles()!!.count { it.name.contains(".partial.") }
    )
  }

  @Test
  fun `invalid converted output is rejected and the original is kept`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg()
    // The converted container is unreadable / has no usable duration.
    val probe: (File) -> SincAudioPublication.ProbeOutcome = { candidate ->
      if (candidate == file) SincAudioPublication.ProbeOutcome(true, true, 180_000L)
      else SincAudioPublication.ProbeOutcome(true, true, 0L)
    }
    val outcome = processor(runner, probe).prepare(file)

    assertFalse(outcome.converted)
    assertNotNull(outcome.error)
    assertTrue(file.isFile)
    assertEquals(0, dir.listFiles()!!.count { it.name.contains(".partial.") })
  }

  @Test
  fun `converted output with a wildly different duration is rejected`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg()
    val probe: (File) -> SincAudioPublication.ProbeOutcome = { candidate ->
      if (candidate == file) SincAudioPublication.ProbeOutcome(true, true, 180_000L)
      else SincAudioPublication.ProbeOutcome(true, true, 30_000L)
    }
    val outcome = processor(runner, probe).prepare(file)
    assertFalse(outcome.converted)
    assertTrue(file.isFile)
  }

  @Test
  fun `interrupted conversion leftovers are cleaned before a new attempt`() {
    val file = webm()
    val stale = File(dir, "${file.nameWithoutExtension}.partial.ogg").apply {
      writeBytes("OggS".toByteArray() + ByteArray(8))
    }
    val (runner, _) = fakeFfmpeg()
    val outcome = processor(runner).prepare(file)

    assertTrue(outcome.converted)
    assertFalse(stale.exists())
  }

  @Test
  fun `media store rejection of webm is turned into a successful ogg publication`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg()
    val outcome = processor(runner).prepare(file)

    // Simulates MediaProvider: audio/webm is rejected, audio/ogg is accepted.
    val published = mutableListOf<String>()
    val publish: (File) -> String = { candidate ->
      val mime = SincAudioContainer.mimeForExtension(candidate.extension)
      if (!SincAudioPublication.isAndroidAudioMime(mime)) {
        throw IllegalArgumentException("Unsupported MIME type $mime")
      }
      published += mime
      mime
    }

    val mime = publish(outcome.file)
    assertEquals(listOf("audio/ogg"), published)
    assertEquals("audio/ogg", mime)
    assertTrue(SincAudioPublication.isAndroidAudioMime(mime))
  }

  @Test
  fun `webm is never reported as a publishable extension`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg(acceptCopy = false, acceptAac = false)
    val outcome = processor(runner).prepare(file)
    // Even when conversion fails, the MIME stays truthful (never mp3/aac).
    assertNotEquals("audio/mpeg", outcome.mimeType)
    assertEquals("audio/webm", outcome.mimeType)
    assertFalse(SincAudioPublication.isAndroidAudioMime(outcome.mimeType))
  }
}
