package com.sinc.app.modules

import java.io.File
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs
import kotlin.math.max

/**
 * The publication pipeline shared by both download paths.
 *
 * A finished download is only useful if Android can index it. MediaProvider
 * validates the MIME type against its own MimeTypeMap and against the media
 * family of the display-name extension; a container it cannot describe is
 * rejected at insert time regardless of how valid the audio is.
 *
 * This engine therefore:
 *  1. identifies the real format from bytes and the audio probe;
 *  2. asks the platform (injectable [MimeLookup]) whether it can be published;
 *  3. if not, converts to the best supported container (lossless Ogg remux
 *     when the codec allows it, validated AAC/MP4 otherwise);
 *  4. publishes, and if MediaStore still rejects the container, converts once
 *     more to a different supported container and publishes once more;
 *  5. never deletes the private audio unless a validated replacement exists,
 *     and never reports success without a real MediaStore URI.
 */
object SincAudioPublication {
  const val REMUX_TIMEOUT_MS = 120_000L
  const val TRANSCODE_TIMEOUT_MS = 300_000L

  /** A converted file outside this window of the source is not trusted. */
  const val DURATION_TOLERANCE_MS = 2_000L
  const val DURATION_TOLERANCE_RATIO = 0.02

  const val TRANSCODE_BITRATE = "192k"

  /** One initial publication plus one converted fallback. */
  const val MAX_PUBLISH_ATTEMPTS = 2

  data class FfmpegOutcome(val code: Int, val stderr: String = "")

  data class ProbeOutcome(
    val readable: Boolean,
    val hasAudioStream: Boolean,
    val durationMs: Long,
    val codec: String? = null,
  )

  data class Conversion(
    val file: File,
    val format: AudioFormat,
    val lossless: Boolean,
    /** True when [file] is a converted replacement of the downloaded file. */
    val converted: Boolean = false,
  )

  /** One call into MediaStore. */
  data class PublishAttempt(
    val success: Boolean,
    val displayName: String? = null,
    val uri: String? = null,
    val mimeType: String? = null,
    val error: String? = null,
    val cancelled: Boolean = false,
  )

  data class Outcome(
    val published: Boolean,
    val file: File,
    val format: AudioFormat,
    val displayName: String? = null,
    val publishedUri: String? = null,
    val error: String? = null,
    val cancelled: Boolean = false,
    val attempts: Int = 0,
    val converted: Boolean = false,
    val lossless: Boolean = false,
  )

  /** Targets are ordered by preference and filtered by actual platform support. */
  fun conversionTargets(
    source: AudioContainer,
    platform: MimeLookup,
    tried: Set<AudioContainer>,
  ): List<AudioContainer> {
    val preferred =
      if (source == AudioContainer.WEBM) {
        listOf(AudioContainer.OGG, AudioContainer.M4A, AudioContainer.MP3)
      } else {
        listOf(AudioContainer.M4A, AudioContainer.MP3, AudioContainer.OGG)
      }
    return preferred.filter { container ->
      container != source &&
        container !in tried &&
        SincAudioContainer.isPlatformPublishable(AudioFormat(container), platform)
    }
  }

  /**
   * True when a publication error describes a container/MIME rejection rather
   * than a real IO failure. MediaProvider's message is the only reliable
   * signal the bridge exposes.
   */
  fun isContainerRejection(error: String?): Boolean {
    val message = error?.lowercase() ?: return false
    return message.contains("unsupported mime") ||
      message.contains("mime type") ||
      message.contains("rejected this audio container")
  }

  class Processor(
    private val runFfmpeg: (args: List<String>, timeoutMs: Long) -> FfmpegOutcome,
    private val probe: (File) -> ProbeOutcome,
    private val platform: MimeLookup,
  ) {
    private val sequence = AtomicLong(0)

    /** Format from bytes only; the codec is added when a probe runs. */
    fun identify(file: File): AudioFormat = SincAudioContainer.detectFormat(file)

    /**
     * Produces the best publishable version of [source] without touching
     * MediaStore. Returns null when nothing supported can be produced; the
     * original file is then still intact.
     */
    fun prepare(source: File, jobId: String, generation: Long): Conversion? {
      var current = source
      var format = identify(source)
      var lossless = false
      var converted = false
      val tried = mutableSetOf<AudioContainer>()
      // WebM is never handed to MediaStore even when the platform's
      // MimeTypeMap claims to know audio/webm: the audio collection rejects it
      // on many devices ("Unsupported MIME type audio/webm"). Convert first.
      while (
        format.container == AudioContainer.WEBM ||
        !SincAudioContainer.isPlatformPublishable(format, platform)
      ) {
        val target = conversionTargets(format.container, platform, tried).firstOrNull()
          ?: return null
        val conversion = convert(current, format, target, jobId, generation)
        if (conversion == null) {
          tried += target
          continue
        }
        current = conversion.file
        format = conversion.format
        lossless = lossless || conversion.lossless
        converted = true
      }
      return Conversion(current, format, lossless, converted)
    }

    /**
     * Runs the bounded publication sequence on an already prepared file.
     *
     * [publish] must perform the actual MediaStore transaction (generation
     * checked by the caller) and report success only with a real URI.
     */
    fun publishPrepared(
      prepared: Conversion,
      jobId: String,
      generation: Long,
      isStopped: () -> Boolean,
      displayNameFor: (AudioFormat) -> String,
      publish: (file: File, displayName: String, format: AudioFormat) -> PublishAttempt,
    ): Outcome {
      var current = prepared.file
      var format = prepared.format
      var converted = prepared.converted
      var lossless = prepared.lossless
      var attempts = 0
      val tried = mutableSetOf<AudioContainer>()
      var lastError: String? = null

      while (true) {
        if (isStopped()) {
          return Outcome(
            published = false,
            file = current,
            format = format,
            cancelled = true,
            attempts = attempts,
            converted = converted,
            lossless = lossless,
          )
        }
        tried += format.container
        attempts += 1
        val displayName = displayNameFor(format)
        val attempt = publish(current, displayName, format)
        if (attempt.cancelled) {
          return Outcome(
            published = false,
            file = current,
            format = format,
            cancelled = true,
            attempts = attempts,
            converted = converted,
            lossless = lossless,
          )
        }
        if (attempt.success) {
          return Outcome(
            published = true,
            file = current,
            format = format,
            displayName = attempt.displayName ?: displayName,
            publishedUri = attempt.uri,
            attempts = attempts,
            converted = converted,
            lossless = lossless,
          )
        }

        lastError = attempt.error ?: "Publication failed"
        if (!isContainerRejection(attempt.error) || attempts >= MAX_PUBLISH_ATTEMPTS) {
          return fail(current, format, lastError, attempts, converted, lossless)
        }
        // MediaStore rejected the container: try a genuinely different one.
        val target = conversionTargets(format.container, platform, tried).firstOrNull()
          ?: return fail(current, format, lastError, attempts, converted, lossless)
        val conversion = convert(current, format, target, jobId, generation)
          ?: return fail(
            current,
            format,
            "$lastError (fallback conversion to ${target.name.lowercase()} failed)",
            attempts,
            converted,
            lossless,
          )
        current = conversion.file
        format = conversion.format
        converted = true
        lossless = lossless || conversion.lossless
      }
    }

    private fun fail(
      file: File,
      format: AudioFormat,
      error: String,
      attempts: Int,
      converted: Boolean,
      lossless: Boolean,
    ): Outcome =
      Outcome(
        published = false,
        file = file,
        format = format,
        error = error,
        attempts = attempts,
        converted = converted,
        lossless = lossless,
      )

    /**
     * Converts [source] into [target], writing to a unique temporary file and
     * only replacing anything after the output validates. The source is
     * deleted only after a validated replacement exists.
     */
    fun convert(
      source: File,
      sourceFormat: AudioFormat,
      target: AudioContainer,
      jobId: String,
      generation: Long,
    ): Conversion? {
      val extension = target.extension ?: return null
      val dir = source.parentFile ?: return null
      val base = source.nameWithoutExtension
      cleanupStalePartials(dir, base)

      val sourceProbe = probe(source)
      if (!sourceProbe.readable || !sourceProbe.hasAudioStream) return null
      val sourceDuration = sourceProbe.durationMs
      val format = sourceFormat.withCodec(sourceProbe.codec)

      val suffix = "${sanitize(jobId)}-${generation}-${sequence.incrementAndGet()}"
      val temp = File(dir, "$base.tmp-$suffix.$extension")
      temp.delete()

      val baseArgs = mutableListOf("-nostdin", "-y", "-i", source.absolutePath, "-map", "0:a:0")
      // Keep an embedded cover when the target container supports one. The
      // optional map means a source without artwork is not an error; if the
      // cover mux fails, the retry below runs without it.
      val coverArgs =
        if (target == AudioContainer.M4A || target == AudioContainer.MP3) {
          listOf("-map", "0:v?", "-c:v", "copy", "-disposition:v:0", "attached_pic")
        } else {
          listOf("-vn")
        }
      when (target) {
        AudioContainer.OGG ->
          // Only codecs that Ogg can actually carry are remuxed losslessly.
          baseArgs += if (format.codec != null && format.codec in setOf("opus", "vorbis", "flac")) {
            listOf("-c:a", "copy")
          } else {
            return null
          }
        AudioContainer.M4A ->
          baseArgs += if (format.codec == "aac") {
            listOf("-c:a", "copy", "-movflags", "+faststart")
          } else {
            listOf("-c:a", "aac", "-b:a", TRANSCODE_BITRATE, "-movflags", "+faststart")
          }
        AudioContainer.MP3 ->
          baseArgs += if (format.codec == "mp3") {
            listOf("-c:a", "copy", "-id3v2_version", "3")
          } else {
            listOf("-c:a", "libmp3lame", "-b:a", TRANSCODE_BITRATE, "-id3v2_version", "3")
          }
        else -> return null
      }
      val timeout = if (target == AudioContainer.OGG) REMUX_TIMEOUT_MS else TRANSCODE_TIMEOUT_MS
      val expectedCodec = when (target) {
        AudioContainer.OGG -> format.codec
        AudioContainer.M4A -> "aac"
        AudioContainer.MP3 -> "mp3"
        else -> null
      }
      var result = runFfmpeg(
        baseArgs + coverArgs + listOf("-map_metadata", "0", temp.absolutePath),
        timeout,
      )
      if (result.code != 0 || !isValidConversion(temp, sourceDuration, expectedCodec)) {
        temp.delete()
        // Second attempt drops the cover (a webp/png attached picture can make
        // some muxers fail) and the source metadata (exotic Matroska tags).
        result = runFfmpeg(baseArgs + listOf(temp.absolutePath), timeout)
        if (result.code != 0 || !isValidConversion(temp, sourceDuration, expectedCodec)) {
          temp.delete()
          return null
        }
      }

      val final = reserveTarget(dir, base, extension)
      if (final == null) {
        temp.delete()
        return null
      }
      // The target was reserved by us, so a rename over it can never clobber
      // an unrelated audio file.
      val placed =
        temp.renameTo(final) ||
          try {
            temp.copyTo(final, overwrite = true)
            temp.delete()
            true
          } catch (_: Exception) {
            false
          }
      if (!placed || !final.isFile || final.length() == 0L) {
        if (final.isFile && final.length() == 0L) final.delete()
        temp.delete()
        return null
      }
      source.delete()
      val outputCodec = when (target) {
        AudioContainer.OGG -> format.codec
        AudioContainer.M4A -> "aac"
        AudioContainer.MP3 -> "mp3"
        else -> null
      }
      val convertedFormat = SincAudioContainer.detectFormat(final).withCodec(outputCodec)
      return Conversion(
        final,
        convertedFormat,
        lossless =
          target == AudioContainer.OGG ||
            (target == AudioContainer.M4A && format.codec == "aac") ||
            (target == AudioContainer.MP3 && format.codec == "mp3"),
        converted = true,
      )
    }

    /**
     * A converted file is accepted only when it is readable audio with a real
     * stream, the expected codec (when the probe can tell), and a duration
     * consistent with the source. Zero duration is treated as unverified,
     * never as success.
     */
    private fun isValidConversion(
      candidate: File,
      sourceDurationMs: Long,
      expectedCodec: String? = null,
    ): Boolean {
      if (!candidate.isFile || candidate.length() == 0L) return false
      val probed = probe(candidate)
      if (!probed.readable || !probed.hasAudioStream || probed.durationMs <= 0L) return false
      if (expectedCodec != null && probed.codec != null && probed.codec != expectedCodec) return false
      if (sourceDurationMs > 0L) {
        val tolerance =
          max(DURATION_TOLERANCE_MS, (sourceDurationMs * DURATION_TOLERANCE_RATIO).toLong())
        if (abs(probed.durationMs - sourceDurationMs) > tolerance) return false
      }
      return true
    }

    /**
     * Atomically reserves a free target name. Never returns an existing file,
     * so an unrelated song sharing the base name cannot be overwritten.
     */
    private fun reserveTarget(dir: File, base: String, extension: String): File? {
      for (counter in 0..999) {
        val name = if (counter == 0) "$base.$extension" else "$base-$counter.$extension"
        val candidate = File(dir, name)
        try {
          if (candidate.createNewFile()) return candidate
        } catch (_: Exception) {
          // Unwritable candidate: try the next suffix.
        }
      }
      return null
    }

    private fun cleanupStalePartials(dir: File, base: String) {
      dir.listFiles()
        ?.filter { it.name.startsWith("$base.tmp-") }
        ?.forEach { it.delete() }
    }

    private fun sanitize(value: String): String =
      value.replace(Regex("[^A-Za-z0-9._-]"), "_").take(48)
  }

  private val gate = Semaphore(2)

  private val production: Processor by lazy {
    Processor(
      runFfmpeg = { args, timeoutMs ->
        val result = SincFfmpeg.run(args, timeoutMs, gate)
        if (result.code != 0) {
          android.util.Log.w(
            "SincAudioPublication",
            "ffmpeg failed code=${result.code}: ${result.stderr.trim().take(400)}",
          )
        }
        FfmpegOutcome(result.code, result.stderr)
      },
      probe = { candidate ->
        val result = SincAudioProbe.probeAudioWithRetry(candidate)
        ProbeOutcome(result.readable, result.hasAudioStream, result.durationMs, result.codec)
      },
      platform = SincAudioContainer.androidMimeLookup(),
    )
  }

  /** Real wiring used by both native download modules. */
  fun prepareForPublication(source: File, jobId: String, generation: Long): Conversion? =
    production.prepare(source, jobId, generation)

  fun publishPreparedForJob(
    prepared: Conversion,
    jobId: String,
    generation: Long,
    isStopped: () -> Boolean,
    displayNameFor: (AudioFormat) -> String,
    publish: (file: File, displayName: String, format: AudioFormat) -> PublishAttempt,
  ): Outcome =
    production.publishPrepared(
      prepared,
      jobId,
      generation,
      isStopped,
      displayNameFor,
      publish,
    )

  /** Convenience for callers that need no intermediate validation. */
  fun publishForJob(
    source: File,
    jobId: String,
    generation: Long,
    isStopped: () -> Boolean,
    displayNameFor: (AudioFormat) -> String,
    publish: (file: File, displayName: String, format: AudioFormat) -> PublishAttempt,
  ): Outcome {
    val prepared = prepareForPublication(source, jobId, generation)
      ?: return Outcome(
        published = false,
        file = source,
        format = SincAudioContainer.detectFormat(source),
        error = "Could not produce a format this device can publish; the downloaded file was kept",
      )
    return publishPreparedForJob(
      prepared,
      jobId,
      generation,
      isStopped,
      displayNameFor,
      publish,
    )
  }
}
