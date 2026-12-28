package com.sinc.app.modules

import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * One attempt to materialize a preview locally. [file] is non-null only when
 * the bytes are a validated audio container; [error] explains a fetch failure.
 */
internal data class PreviewFetch(val file: File?, val error: String?)

/**
 * Pure verification state machine, separated from OkHttp/ffmpeg so every
 * branch can be tested on the JVM. The production verifier injects the real
 * downloader/decoder/fingerprint; tests inject deterministic fakes.
 */
internal class VerificationEngine(
  private val fetchPreview: (url: String, cache: File) -> PreviewFetch,
  private val decodeSamples: (file: File, maxSeconds: Int) -> ShortArray?,
  private val isAudioFile: (File) -> Boolean,
  private val fingerprint: (ShortArray) -> List<SincFingerprint.Hash> = SincFingerprint::fingerprint,
  private val match: (List<SincFingerprint.Hash>, List<SincFingerprint.Hash>) -> SincFingerprint.Match =
    SincFingerprint::match,
  private val isMatch: (SincFingerprint.Match) -> Boolean = SincFingerprint::isMatch,
  private val minReferenceHashes: Int = SincFingerprint.MIN_REFERENCE_HASHES,
  private val previewMaxSeconds: Int = 60,
  private val fullMaxSeconds: Int = 20 * 60,
) {
  fun verify(
    file: File,
    previewUrl: String?,
    cache: File,
  ): SincAudioFingerprint.Verification {
    val url = previewUrl?.trim().orEmpty()
    if (url.isEmpty()) {
      return SincAudioFingerprint.Verification(
        SincAudioFingerprint.Status.PREVIEW_UNAVAILABLE,
        "no preview URL",
      )
    }
    return try {
      val first = fetchPreview(url, cache)
      val preview = first.file
        ?: return SincAudioFingerprint.Verification(
          SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED,
          first.error ?: "preview download failed",
        )
      if (!isAudioFile(preview)) {
        preview.delete()
        return SincAudioFingerprint.Verification(
          SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED,
          "preview response was not audio",
        )
      }
      // A stale/truncated cache entry is recoverable: discard it, fetch a
      // fresh body, and only then distinguish fetch from decode failure.
      val reference = decodeSamples(preview, previewMaxSeconds)
        ?: run {
          preview.delete()
          val fresh = fetchPreview(url, cache)
          val freshFile = fresh.file
            ?: return SincAudioFingerprint.Verification(
              SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED,
              fresh.error ?: "preview download failed",
            )
          if (!isAudioFile(freshFile)) {
            freshFile.delete()
            return SincAudioFingerprint.Verification(
              SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED,
              "preview response was not audio",
            )
          }
          decodeSamples(freshFile, previewMaxSeconds)
            ?: return SincAudioFingerprint.Verification(
              SincAudioFingerprint.Status.PREVIEW_DECODE_FAILED,
              "preview could not be decoded as audio",
            )
        }

      val referenceHashes = fingerprint(reference)
      if (referenceHashes.size < minReferenceHashes) {
        return SincAudioFingerprint.Verification(
          SincAudioFingerprint.Status.PREVIEW_UNAVAILABLE,
          "preview has too little audio detail",
          referenceHashes = referenceHashes.size,
        )
      }

      // Release the reference PCM before decoding the full track: long files
      // can be ~20 MB of PCM and the hashes are all that is needed.
      val full = decodeSamples(file, fullMaxSeconds)
        ?: return SincAudioFingerprint.Verification(
          SincAudioFingerprint.Status.DOWNLOAD_AUDIO_DECODE_FAILED,
          "downloaded audio could not be decoded",
          referenceHashes = referenceHashes.size,
        )
      val fullHashes = fingerprint(full)
      val result = match(referenceHashes, fullHashes)
      val accepted = isMatch(result)
      SincAudioFingerprint.Verification(
        status =
          if (accepted) {
            SincAudioFingerprint.Status.AUDIO_MATCHED
          } else {
            SincAudioFingerprint.Status.AUDIO_MISMATCH
          },
        reason =
          if (accepted) "matched catalog preview" else "audio does not match catalog preview",
        matches = result.matches,
        referenceHashes = result.referenceHashes,
        offsetFrames = result.offsetFrames,
      )
    } catch (e: Exception) {
      SincAudioFingerprint.Verification(
        SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED,
        "verification failed: ${e.message ?: "unknown error"}",
      )
    }
  }
}

/**
 * Content-level download verification.
 *
 * The catalog's short preview is the trusted reference. Both it and the
 * finished file are decoded by the bundled ffmpeg and reduced to landmark
 * hashes by [SincFingerprint]. A strong match at one time offset means the
 * download really contains the selected recording; otherwise the caller
 * deletes it instead of publishing an unverified/wrong file.
 *
 * This is deliberately independent of titles, artwork and duration: a source
 * can lie convincingly about all three.
 */
object SincAudioFingerprint {
  private const val LOG_TAG = "SincAudioFingerprint"
  private const val PREVIEW_MAX_BYTES = 12L * 1024 * 1024
  private const val DECODE_TIMEOUT_MS = 180_000L
  private const val MAX_CACHED_PREVIEWS = 32
  private const val USER_AGENT =
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Sinc/1.0"

  enum class Status {
    /** The finished file contains the preview recording. */
    AUDIO_MATCHED,
    /** The finished file is a different recording. */
    AUDIO_MISMATCH,
    /** There is no usable reference (no preview, or an unusable preview). */
    PREVIEW_UNAVAILABLE,
    /** A preview URL was supplied but the audio could not be downloaded. */
    PREVIEW_FETCH_FAILED,
    /** The preview bytes were fetched but could not be decoded as audio. */
    PREVIEW_DECODE_FAILED,
    /** The finished download bytes could not be decoded; not a mismatch. */
    DOWNLOAD_AUDIO_DECODE_FAILED,
  }

  data class Verification(
    val status: Status,
    val reason: String = "",
    val matches: Int = 0,
    val referenceHashes: Int = 0,
    val offsetFrames: Int = 0,
  )

  @Volatile
  private var ffmpegBinary: File? = null

  @Volatile
  private var libDir: File? = null

  @Volatile
  private var previewDir: File? = null

  private val gate = Semaphore(1)
  private val client = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .followRedirects(true)
    .build()

  /** Called by the yt-dlp module during init (it owns the bundled binaries). */
  fun configure(ffmpeg: File, libs: File, cacheRoot: File) {
    ffmpegBinary = ffmpeg
    libDir = libs
    previewDir = File(cacheRoot, "sinc_previews")
  }

  fun verify(file: File, previewUrl: String?): Verification {
    val url = previewUrl?.trim().orEmpty()
    if (url.isEmpty()) return Verification(Status.PREVIEW_UNAVAILABLE, "no preview URL")
    val ffmpeg =
      ffmpegBinary ?: return Verification(Status.PREVIEW_UNAVAILABLE, "verifier not configured")
    val libs =
      libDir ?: return Verification(Status.PREVIEW_UNAVAILABLE, "verifier not configured")
    val cache =
      previewDir ?: return Verification(Status.PREVIEW_UNAVAILABLE, "preview cache unavailable")

    return try {
      gate.acquire()
      try {
        val engine = VerificationEngine(
          fetchPreview = { targetUrl, targetCache -> downloadPreview(targetUrl, targetCache) },
          decodeSamples = { target, maxSeconds ->
            decodeSamples(ffmpeg, libs, target, maxSeconds)
          },
          isAudioFile = { looksLikeAudio(it) },
        )
        val result = engine.verify(file, url, cache)
        Log.i(
          LOG_TAG,
          "verify ${result.status} file=${file.name} score=${result.matches}/" +
            "${result.referenceHashes} offset=${result.offsetFrames}",
        )
        result
      } finally {
        gate.release()
      }
    } catch (e: InterruptedException) {
      Thread.currentThread().interrupt()
      Verification(Status.PREVIEW_FETCH_FAILED, "verification interrupted")
    } catch (e: Exception) {
      Log.w(LOG_TAG, "verification failed: ${e.message}")
      Verification(Status.PREVIEW_FETCH_FAILED, "verification failed")
    }
  }

  /** Gets the preview while the song is still downloading, so [verify] finds it here. */
  fun prefetch(previewUrl: String?) {
    val url = previewUrl?.trim().orEmpty()
    val cache = previewDir
    if (url.isNotEmpty() && cache != null) downloadPreview(url, cache)
  }

  private fun downloadPreview(url: String, cache: File): PreviewFetch {
    val parsed = url.toHttpUrlOrNull()
      ?: return PreviewFetch(null, "invalid preview URL")
    if (parsed.scheme != "https" && parsed.scheme != "http") {
      return PreviewFetch(null, "invalid preview URL")
    }
    cache.mkdirs()
    val name = MessageDigest.getInstance("SHA-256")
      .digest(url.toByteArray(Charsets.UTF_8))
      .joinToString("") { "%02x".format(it) }
    val target = File(cache, "$name.audio")
    if (target.exists() && target.length() > 1_024L) {
      // Old app versions cached any HTTP body, including HTML error pages.
      // Never trust a cache entry without checking its container magic.
      if (looksLikeAudio(target)) return PreviewFetch(target, null)
      target.delete()
    }

    var lastError = "preview download failed"
    repeat(2) { attempt ->
      if (attempt > 0) {
        try {
          Thread.sleep(500)
        } catch (e: InterruptedException) {
          Thread.currentThread().interrupt()
          return PreviewFetch(null, "preview download interrupted")
        }
      }
      try {
        val request = Request.Builder()
          .url(parsed)
          .header("User-Agent", USER_AGENT)
          .build()
        client.newCall(request).execute().use { response ->
          if (!response.isSuccessful) {
            lastError = "preview request failed (${response.code})"
            return@use
          }
          val body = response.body
          if (body == null) {
            lastError = "preview response had no body"
            return@use
          }
          val length = body.contentLength()
          if (length > PREVIEW_MAX_BYTES) {
            lastError = "preview is too large"
            return@use
          }
          val temp = File(cache, "$name.tmp")
          var total = 0L
          var tooLarge = false
          body.byteStream().use { input ->
            FileOutputStream(temp).use { output ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                total += read
                if (total > PREVIEW_MAX_BYTES) {
                  tooLarge = true
                  break
                }
                output.write(buffer, 0, read)
              }
            }
          }
          if (tooLarge) {
            temp.delete()
            lastError = "preview is too large"
            return@use
          }
          if (total < 1_024L) {
            temp.delete()
            lastError = "preview response was too small"
            return@use
          }
          if (!looksLikeAudio(temp)) {
            temp.delete()
            lastError = "preview response was not audio"
            return@use
          }
          target.delete()
          if (!temp.renameTo(target)) {
            temp.copyTo(target, overwrite = true)
            temp.delete()
          }
          prunePreviews(cache)
          return PreviewFetch(target, null)
        }
      } catch (e: Exception) {
        lastError = e.message ?: "preview download failed"
        Log.w(LOG_TAG, "preview fetch attempt ${attempt + 1} failed: ${e.message}")
      }
    }
    return PreviewFetch(null, lastError)
  }

  /**
   * Validates container magic before accepting preview bytes. Providers
   * occasionally answer with an HTML/JSON error page and HTTP 200; feeding
   * that to ffmpeg used to be reported as a content mismatch.
   */
  internal fun looksLikeAudio(file: File): Boolean {
    if (file.length() < 12L) return false
    val header = ByteArray(12)
    val read = try {
      file.inputStream().use { it.read(header) }
    } catch (e: Exception) {
      return false
    }
    if (read < 4) return false
    fun byteAt(index: Int): Int = header[index].toInt() and 0xFF
    // ID3-tagged MP3.
    if (byteAt(0) == 0x49 && byteAt(1) == 0x44 && byteAt(2) == 0x33) return true
    // MPEG audio/ADTS frame sync.
    if (byteAt(0) == 0xFF && (byteAt(1) and 0xE0) == 0xE0) return true
    // FLAC.
    if (byteAt(0) == 0x66 && byteAt(1) == 0x4C && byteAt(2) == 0x61 && byteAt(3) == 0x43) {
      return true
    }
    // Ogg / Opus.
    if (byteAt(0) == 0x4F && byteAt(1) == 0x67 && byteAt(2) == 0x67 && byteAt(3) == 0x53) {
      return true
    }
    // RIFF/WAVE.
    if (
      read >= 12 &&
      byteAt(0) == 0x52 && byteAt(1) == 0x49 && byteAt(2) == 0x46 && byteAt(3) == 0x46 &&
      byteAt(8) == 0x57 && byteAt(9) == 0x41 && byteAt(10) == 0x56 && byteAt(11) == 0x45
    ) {
      return true
    }
    // ISO BMFF (m4a/mp4): 4-byte box size followed by "ftyp".
    if (read >= 8 && byteAt(4) == 0x66 && byteAt(5) == 0x74 && byteAt(6) == 0x79 && byteAt(7) == 0x70) {
      return true
    }
    // Matroska/WebM EBML.
    if (
      byteAt(0) == 0x1A && byteAt(1) == 0x45 && byteAt(2) == 0xDF && byteAt(3) == 0xA3
    ) {
      return true
    }
    return false
  }

  /** Bound disk use from repeated preview caching. */
  private fun prunePreviews(dir: File) {
    try {
      val files = dir.listFiles()?.filter {
        it.name.endsWith(".audio") || it.name.endsWith(".tmp")
      } ?: return
      if (files.size <= MAX_CACHED_PREVIEWS) return
      files.sortedBy { it.lastModified() }
        .take(files.size - MAX_CACHED_PREVIEWS)
        .forEach { it.delete() }
    } catch (e: Exception) {
      Log.w(LOG_TAG, "preview cache prune failed: ${e.message}")
    }
  }

  /**
   * Decodes [file] to mono 16-bit PCM at [SincFingerprint.SAMPLE_RATE] using
   * the bundled ffmpeg. Returns null on any failure/timeout; callers treat that
   * as an unverifiable file, never as a pass.
   */
  private fun decodeSamples(ffmpeg: File, libs: File, file: File, maxSeconds: Int): ShortArray? {
    val pb = ProcessBuilder(
      ffmpeg.absolutePath,
      "-nostdin",
      "-v",
      "error",
      "-i",
      file.absolutePath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      SincFingerprint.SAMPLE_RATE.toString(),
      "-t",
      maxSeconds.toString(),
      "-f",
      "s16le",
      "-",
    )
    pb.environment().apply {
      put("LD_LIBRARY_PATH", libs.absolutePath)
      put("PATH", "${libs.parentFile?.absolutePath.orEmpty()}:/system/bin:/system/xbin")
    }
    val process = try {
      pb.start()
    } catch (e: Exception) {
      Log.w(LOG_TAG, "ffmpeg start failed: ${e.message}")
      return null
    }

    // Android's ProcessBuilder has no Redirect.DISCARD; drain stderr so a
    // verbose failure can never fill the pipe and wedge ffmpeg.
    val errorReader = Thread {
      try {
        process.errorStream.use { input ->
          val sink = ByteArray(4_096)
          while (input.read(sink) >= 0) {
            // discard
          }
        }
      } catch (_: Exception) {
        // Process died; the exit status is checked below.
      }
    }.apply {
      isDaemon = true
      start()
    }

    val output = ByteArrayOutputStream()
    val reader = Thread {
      try {
        process.inputStream.use { input -> input.copyTo(output) }
      } catch (_: Exception) {
        // Process kill/timeout closes the pipe; the main thread decides.
      }
    }.apply {
      isDaemon = true
      start()
    }

    val finished = try {
      process.waitFor(DECODE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    } catch (e: InterruptedException) {
      Thread.currentThread().interrupt()
      process.destroyForcibly()
      return null
    }
    if (!finished) {
      process.destroyForcibly()
      reader.join(2_000)
      errorReader.join(500)
      Log.w(LOG_TAG, "ffmpeg decode timed out for ${file.name}")
      return null
    }
    reader.join(5_000)
    errorReader.join(500)
    if (reader.isAlive) {
      Log.w(LOG_TAG, "ffmpeg decode reader stuck for ${file.name}")
      return null
    }
    val exit = process.exitValue()
    if (exit != 0) {
      Log.w(LOG_TAG, "ffmpeg decode failed (exit=$exit) for ${file.name}")
      return null
    }
    val bytes = output.toByteArray()
    if (bytes.size < 2) return null
    val shorts = ShortArray(bytes.size / 2)
    ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(shorts)
    return shorts
  }
}
