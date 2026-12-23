package com.sinc.app.modules

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * JVM coverage for the publication engine. FFmpeg, the audio probe and the
 * platform MimeTypeMap are injected fakes, so container decisions, bounded
 * fallbacks and file-safety rules run without a device.
 */
class SincAudioPublicationTest {
  private lateinit var dir: File

  private val webmHeader = byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte())

  /** Android-like platform: no audio/webm, .webm is video/webm. */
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

  private fun noOggPlatform(): MimeLookup = object : MimeLookup {
    override fun extensionForMime(mime: String): String? =
      if (mime == "audio/ogg") null else androidLike.extensionForMime(mime)

    override fun mimeForExtension(extension: String): String? =
      androidLike.mimeForExtension(extension)
  }

  @Before
  fun setUp() {
    dir = Files.createTempDirectory("sinc-publication-test").toFile()
  }

  @After
  fun tearDown() {
    dir.deleteRecursively()
  }

  private fun webm(name: String = "song.webm"): File =
    File(dir, name).apply { writeBytes(webmHeader + ByteArray(64)) }

  private fun ogg(name: String = "song.ogg"): File =
    File(dir, name).apply { writeBytes("OggS".toByteArray() + ByteArray(64)) }

  private fun m4a(name: String = "song.m4a"): File =
    File(dir, name).apply {
      val ftyp = ByteArray(12)
      "ftyp".toByteArray().copyInto(ftyp, 4)
      writeBytes(ftyp + ByteArray(64))
    }

  private fun validProbe(durationMs: Long = 180_000L): (File) -> SincAudioPublication.ProbeOutcome =
    { file ->
      if (file.isFile && file.length() > 0L) {
        // Model the real probe: the codec follows the actual container.
        val codec = when (file.extension.lowercase()) {
          "m4a" -> "aac"
          "mp3" -> "mp3"
          "ogg", "webm" -> "opus"
          else -> "opus"
        }
        SincAudioPublication.ProbeOutcome(true, true, durationMs, codec)
      } else {
        SincAudioPublication.ProbeOutcome(false, false, 0L)
      }
    }

  /** Fake ffmpeg that writes a container-shaped output for the requested muxer. */
  private fun fakeFfmpeg(
    acceptCopy: Boolean = true,
    acceptAac: Boolean = true,
    acceptMp3: Boolean = true,
  ): Pair<(List<String>, Long) -> SincAudioPublication.FfmpegOutcome, MutableList<List<String>>> {
    val calls = mutableListOf<List<String>>()
    val runner: (List<String>, Long) -> SincAudioPublication.FfmpegOutcome = { args, _ ->
      calls += args
      val output = File(args.last())
      val copy = args.contains("copy")
      val aac = args.contains("aac")
      val mp3 = args.contains("libmp3lame")
      val accepted =
        when {
          copy -> acceptCopy
          aac -> acceptAac
          mp3 -> acceptMp3
          else -> false
        }
      if (!accepted) {
        SincAudioPublication.FfmpegOutcome(1, "muxer/encoder unavailable")
      } else {
        when (output.extension) {
          "ogg" -> output.writeBytes("OggS".toByteArray() + ByteArray(32))
          "m4a" -> {
            val ftyp = ByteArray(12)
            "ftyp".toByteArray().copyInto(ftyp, 4)
            output.writeBytes(ftyp + ByteArray(32))
          }
          else -> output.writeBytes(byteArrayOf(0x49, 0x44, 0x33, 0x04) + ByteArray(32))
        }
        SincAudioPublication.FfmpegOutcome(0)
      }
    }
    return runner to calls
  }

  private fun processor(
    runFfmpeg: (List<String>, Long) -> SincAudioPublication.FfmpegOutcome,
    probe: (File) -> SincAudioPublication.ProbeOutcome = validProbe(),
    platform: MimeLookup = androidLike,
  ) = SincAudioPublication.Processor(runFfmpeg, probe, platform)

  private fun publishAll(
    p: SincAudioPublication.Processor,
    file: File,
    accept: (AudioFormat) -> Boolean = { true },
  ): SincAudioPublication.Outcome =
    p.publishPrepared(
      p.prepare(file, "job", 1L)!!,
      "job",
      1L,
      { false },
      { format -> "Song.${format.extension ?: "bin"}" },
      { _, displayName, format ->
        if (accept(format)) {
          SincAudioPublication.PublishAttempt(
            success = true,
            displayName = displayName,
            uri = "content://media/external/audio/media/1",
            mimeType = format.mimeType,
          )
        } else {
          SincAudioPublication.PublishAttempt(
            success = false,
            displayName = displayName,
            mimeType = format.mimeType,
            error = "Unsupported MIME type ${format.mimeType}",
          )
        }
      },
    )

  @Test
  fun `webm is identified truthfully but is not platform publishable`() {
    val file = webm()
    val format = SincAudioContainer.detectFormat(file)
    assertEquals(AudioContainer.WEBM, format.container)
    assertEquals("audio/webm", format.mimeType)
    assertFalse(SincAudioContainer.isPlatformPublishable(format, androidLike))
  }

  @Test
  fun `prepares webm opus as a lossless ogg remux`() {
    val file = webm()
    val (runner, calls) = fakeFfmpeg()
    val prepared = processor(runner).prepare(file, "job", 1L)

    assertNotNull(prepared)
    assertEquals(AudioContainer.OGG, prepared!!.format.container)
    assertEquals("audio/ogg", prepared.format.mimeType)
    assertTrue(prepared.lossless)
    assertTrue(prepared.converted)
    assertTrue(calls.first().contains("copy"))
    assertFalse(calls.first().contains("aac"))
    assertEquals("OggS", prepared.file.inputStream().use { String(it.readNBytes(4)) })
    // The original is only dropped after the replacement validated.
    assertFalse(file.exists())
  }

  @Test
  fun `prepares webm vorbis through the same lossless path`() {
    val file = webm("vorbis.webm")
    val (runner, _) = fakeFfmpeg()
    val prepared = processor(runner, validProbe()).prepare(file, "job", 1L)
    assertNotNull(prepared)
    assertTrue(prepared!!.lossless)
    assertEquals(AudioContainer.OGG, prepared.format.container)
  }

  @Test
  fun `falls back to a real aac conversion when the platform cannot take ogg`() {
    val file = webm()
    val (runner, calls) = fakeFfmpeg(acceptCopy = false)
    val prepared = processor(runner, platform = noOggPlatform()).prepare(file, "job", 1L)

    assertNotNull(prepared)
    assertEquals(AudioContainer.M4A, prepared!!.format.container)
    assertEquals("audio/mp4", prepared.format.mimeType)
    assertFalse(prepared.lossless)
    assertTrue(calls.last().contains("aac"))
  }

  @Test
  fun `conversion failure preserves the original webm`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg(acceptCopy = false, acceptAac = false, acceptMp3 = false)
    val prepared = processor(runner).prepare(file, "job", 1L)

    assertNull(prepared)
    assertTrue(file.isFile)
    assertEquals("webm", file.extension)
    assertEquals(0, dir.listFiles()!!.count { it.name.contains(".tmp-") })
  }

  @Test
  fun `invalid converted output is rejected and the original kept`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg()
    val probe: (File) -> SincAudioPublication.ProbeOutcome = { candidate ->
      if (candidate == file) SincAudioPublication.ProbeOutcome(true, true, 180_000L)
      else SincAudioPublication.ProbeOutcome(true, true, 0L)
    }
    assertNull(processor(runner, probe).prepare(file, "job", 1L))
    assertTrue(file.isFile)
    assertEquals(0, dir.listFiles()!!.count { it.name.contains(".tmp-") })
  }

  @Test
  fun `converted output with a wildly different duration is rejected`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg()
    val probe: (File) -> SincAudioPublication.ProbeOutcome = { candidate ->
      if (candidate == file) SincAudioPublication.ProbeOutcome(true, true, 180_000L)
      else SincAudioPublication.ProbeOutcome(true, true, 30_000L)
    }
    assertNull(processor(runner, probe).prepare(file, "job", 1L))
    assertTrue(file.isFile)
  }

  @Test
  fun `interrupted conversion leftovers are cleaned before a new attempt`() {
    val file = webm()
    val stale = File(dir, "${file.nameWithoutExtension}.tmp-stale.ogg").apply {
      writeBytes("OggS".toByteArray() + ByteArray(8))
    }
    val (runner, _) = fakeFfmpeg()
    assertNotNull(processor(runner).prepare(file, "job", 1L))
    assertFalse(stale.exists())
  }

  @Test
  fun `two conversions with the same base never overwrite each other`() {
    val (runner, _) = fakeFfmpeg()
    val p = processor(runner)
    val first = webm("same.webm")
    val firstResult = p.prepare(first, "job-a", 1L)!!
    val second = webm("same.webm")
    val secondResult = p.prepare(second, "job-b", 2L)!!

    assertTrue(firstResult.file.exists())
    assertTrue(secondResult.file.exists())
    assertFalse(firstResult.file.canonicalPath == secondResult.file.canonicalPath)
  }

  @Test
  fun `a rejected publication converts once more and succeeds`() {
    val file = webm()
    val (runner, calls) = fakeFfmpeg()
    // MediaStore rejects the Ogg row even though MimeTypeMap claimed support;
    // the engine must fall back to AAC and publish that.
    val outcome = publishAll(processor(runner), file, accept = { it.container == AudioContainer.M4A })

    assertTrue(outcome.published)
    assertEquals(2, outcome.attempts)
    assertEquals(AudioContainer.M4A, outcome.format.container)
    assertEquals("audio/mp4", outcome.format.mimeType)
    assertEquals("content://media/external/audio/media/1", outcome.publishedUri)
    assertTrue(calls.any { it.contains("aac") })
  }

  @Test
  fun `publication is bounded when every container is rejected`() {
    val file = webm()
    val (runner, _) = fakeFfmpeg()
    val outcome = publishAll(processor(runner), file, accept = { false })

    assertFalse(outcome.published)
    assertEquals(SincAudioPublication.MAX_PUBLISH_ATTEMPTS, outcome.attempts)
    assertNotNull(outcome.error)
    // The prepared audio is preserved for a later republish.
    assertTrue(outcome.file.isFile)
  }

  @Test
  fun `a non-container publication failure is not retried`() {
    val file = ogg()
    var attempts = 0
    val outcome =
      processor(fakeFfmpeg().first).publishPrepared(
        SincAudioPublication.Conversion(file, AudioFormat(AudioContainer.OGG), false),
        "job",
        1L,
        { false },
        { format -> "Song.${format.extension}" },
        { _, displayName, format ->
          attempts += 1
          SincAudioPublication.PublishAttempt(
            success = false,
            displayName = displayName,
            mimeType = format.mimeType,
            error = "No space left on device",
          )
        },
      )
    assertFalse(outcome.published)
    assertEquals(1, attempts)
  }

  @Test
  fun `cancellation stops before publishing`() {
    val file = ogg()
    var attempts = 0
    val outcome =
      processor(fakeFfmpeg().first).publishPrepared(
        SincAudioPublication.Conversion(file, AudioFormat(AudioContainer.OGG), false),
        "job",
        1L,
        { true },
        { format -> "Song.${format.extension}" },
        { _, _, _ ->
          attempts += 1
          SincAudioPublication.PublishAttempt(success = true)
        },
      )
    assertTrue(outcome.cancelled)
    assertFalse(outcome.published)
    assertEquals(0, attempts)
  }

  @Test
  fun `unknown audio is never published as mp3`() {
    val file = File(dir, "mystery.bin").apply { writeBytes(ByteArray(64)) }
    val prepared = processor(fakeFfmpeg().first).prepare(file, "job", 1L)
    // No container could be identified, but the platform does support AAC, so
    // the engine converts to a real, validated container instead of guessing.
    assertNotNull(prepared)
    assertEquals(AudioContainer.M4A, prepared!!.format.container)
    assertEquals("audio/mp4", prepared.format.mimeType)
  }

  @Test
  fun `webm is converted even when the platform claims it can publish it`() {
    // Some devices' MimeTypeMap knows audio/webm while MediaStore still rejects
    // the insert. WebM must never be handed to the publisher directly.
    val permissiveWebm = object : MimeLookup {
      override fun extensionForMime(mime: String): String? =
        if (mime == "audio/webm") "webm" else androidLike.extensionForMime(mime)

      override fun mimeForExtension(extension: String): String? =
        if (extension == "webm") "audio/webm" else androidLike.mimeForExtension(extension)
    }
    val file = webm()
    val (runner, calls) = fakeFfmpeg()
    val prepared = processor(runner, platform = permissiveWebm).prepare(file, "job", 1L)

    assertNotNull(prepared)
    assertEquals(AudioContainer.OGG, prepared!!.format.container)
    assertTrue(calls.isNotEmpty())
  }

  @Test
  fun `an unreadable webm source is never converted or published`() {
    val file = webm()
    val (runner, calls) = fakeFfmpeg()
    val probe: (File) -> SincAudioPublication.ProbeOutcome = { candidate ->
      if (candidate == file) {
        SincAudioPublication.ProbeOutcome(false, false, 0L)
      } else {
        validProbe()(candidate)
      }
    }
    assertNull(processor(runner, probe).prepare(file, "job", 1L))
    // The corrupt original is preserved, and nothing was muxed/encoded.
    assertTrue(file.isFile)
    assertTrue(calls.isEmpty())
  }
}
