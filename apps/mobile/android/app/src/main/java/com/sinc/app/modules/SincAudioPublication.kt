package com.sinc.app.modules

import java.io.File
import java.util.concurrent.Semaphore
import kotlin.math.abs
import kotlin.math.max

/**
 * Makes a finished download acceptable to Android's MediaStore before it is
 * published.
 *
 * Why this exists: `MediaStore.Audio.Media` only accepts MIME types that
 * Android's `MimeTypeMap` knows. `audio/webm` is not registered, and a
 * `.webm` display name resolves to `video/webm`, which does not belong to the
 * audio collection. MediaProvider therefore throws
 * `IllegalArgumentException: Unsupported MIME type audio/webm` at insert time,
 * even though the bytes are perfectly valid audio. Relabelling the file as
 * MP3 would be a lie, so the container is converted first:
 *
 *  1. lossless remux of the audio stream into Ogg (`-c:a copy`), which covers
 *     WebM/Opus -> Ogg Opus and WebM/Vorbis -> Ogg Vorbis;
 *  2. only if that fails, a real AAC/MP4 transcode (`-c:a aac`).
 *
 * Every candidate is written to a temporary file and probed (readable audio
 * stream, real duration close to the source) before it replaces the original.
 * A failed conversion never deletes the original file.
 */
object SincAudioPublication {
  const val REMUX_TIMEOUT_MS = 120_000L
  const val TRANSCODE_TIMEOUT_MS = 300_000L

  /** A converted file outside this window of the source is not trusted. */
  const val DURATION_TOLERANCE_MS = 2_000L
  const val DURATION_TOLERANCE_RATIO = 0.02

  /** AAC bitrate for the lossy fallback (Opus/Vorbis sources are already lossy). */
  const val TRANSCODE_BITRATE = "192k"

  data class FfmpegOutcome(val code: Int, val stderr: String = "")

  data class ProbeOutcome(
    val readable: Boolean,
    val hasAudioStream: Boolean,
    val durationMs: Long,
  )

  data class Target(val extension: String, val mimeType: String, val lossless: Boolean)

  data class Outcome(
    val file: File,
    val extension: String,
    val mimeType: String,
    val converted: Boolean = false,
    val lossless: Boolean = false,
    /**
     * Conversion was required but every strategy failed. [file] is still the
     * untouched original; callers must report this instead of publishing.
     */
    val error: String? = null,
  )

  /**
   * MediaStore's audio collection cannot describe WebM reliably on Android.
   * Kept as a pure rule so the strategy is testable without a device.
   */
  fun requiresConversion(extension: String): Boolean =
    SincAudioContainer.normalizeExtension(extension) == "webm"

  /** MIME types the Android audio stack (MediaStore + ExoPlayer) understands. */
  fun isAndroidAudioMime(mime: String): Boolean =
    mime in
      setOf(
        "audio/mpeg",
        "audio/mp4",
        "audio/ogg",
        "audio/flac",
        "audio/wav",
        "audio/aac",
      )

  /** Strategy order: always prefer the lossless Ogg remux. */
  fun conversionTargets(): List<Target> =
    listOf(
      Target("ogg", "audio/ogg", lossless = true),
      Target("m4a", "audio/mp4", lossless = false),
    )

  /**
   * Executes the publication strategy with injected IO so container handling
   * can be tested on the JVM without MediaStore, FFmpeg or a device.
   */
  class Processor(
    private val runFfmpeg: (args: List<String>, timeoutMs: Long) -> FfmpegOutcome,
    private val probe: (File) -> ProbeOutcome,
  ) {
    fun prepare(file: File): Outcome {
      val extension =
        SincAudioContainer.detectExtension(file)
          ?: SincAudioContainer.normalizeExtension(file.extension)
      val mime = SincAudioContainer.mimeForExtension(extension)
      if (!requiresConversion(extension)) {
        return Outcome(file, extension, mime)
      }
      if (!file.isFile || file.length() == 0L) {
        return Outcome(
          file,
          extension,
          mime,
          error = "The downloaded WebM file is missing or empty",
        )
      }
      val source = probe(file)
      if (!source.readable || !source.hasAudioStream) {
        return Outcome(
          file,
          extension,
          mime,
          error = "The downloaded WebM file is not readable audio",
        )
      }

      // A killed process may have left an unvalidated partial conversion.
      cleanupPartials(file)

      val base = file.nameWithoutExtension
      for (target in conversionTargets()) {
        val temp = File(file.parentFile, "$base.partial.${target.extension}")
        temp.delete()
        val args =
          mutableListOf("-nostdin", "-y", "-i", file.absolutePath, "-map", "0:a:0")
        if (target.lossless) {
          args += listOf("-c:a", "copy")
        } else {
          args += listOf("-c:a", "aac", "-b:a", TRANSCODE_BITRATE)
        }
        args += listOf("-map_metadata", "0", temp.absolutePath)

        val result = runFfmpeg(args, if (target.lossless) REMUX_TIMEOUT_MS else TRANSCODE_TIMEOUT_MS)
        if (result.code != 0 || !isValidConversion(temp, source.durationMs)) {
          temp.delete()
          continue
        }

        // The replacement is confirmed valid; publish it atomically under its
        // final container name and only then drop the original.
        val final = File(file.parentFile, "$base.${target.extension}")
        if (final.exists()) final.delete()
        val moved =
          temp.renameTo(final) ||
            try {
              temp.copyTo(final, overwrite = true)
              temp.delete()
              true
            } catch (_: Exception) {
              false
            }
        if (!moved || !final.isFile || final.length() == 0L) {
          final.delete()
          temp.delete()
          continue
        }
        file.delete()
        return Outcome(
          final,
          target.extension,
          target.mimeType,
          converted = true,
          lossless = target.lossless,
        )
      }

      return Outcome(
        file,
        extension,
        mime,
        error =
          "WebM audio could not be converted to a format Android can publish; " +
            "the original file was kept",
      )
    }

    /**
     * A converted file is accepted only when it is readable audio with a real
     * stream and a duration consistent with the source. A zero duration is
     * treated as unverified, never as success.
     */
    private fun isValidConversion(candidate: File, sourceDurationMs: Long): Boolean {
      if (!candidate.isFile || candidate.length() == 0L) return false
      val probed = probe(candidate)
      if (!probed.readable || !probed.hasAudioStream || probed.durationMs <= 0L) return false
      if (sourceDurationMs > 0L) {
        val tolerance =
          max(DURATION_TOLERANCE_MS, (sourceDurationMs * DURATION_TOLERANCE_RATIO).toLong())
        if (abs(probed.durationMs - sourceDurationMs) > tolerance) return false
      }
      return true
    }

    private fun cleanupPartials(file: File) {
      val base = file.nameWithoutExtension
      file.parentFile
        ?.listFiles()
        ?.filter { it.name.startsWith("$base.partial.") }
        ?.forEach { it.delete() }
    }
  }

  private val gate = Semaphore(2)

  /**
   * Real wiring shared by the OkHttp downloader and the yt-dlp engine, so both
   * paths use identical container and publication rules.
   */
  fun prepareForPublication(file: File): Outcome =
    Processor(
      runFfmpeg = { args, timeoutMs ->
        val result = SincFfmpeg.run(args, timeoutMs, gate)
        FfmpegOutcome(result.code, result.stderr)
      },
      probe = { candidate ->
        val result = SincAudioProbe.probeAudioWithRetry(candidate)
        ProbeOutcome(result.readable, result.hasAudioStream, result.durationMs)
      },
    ).prepare(file)
}
