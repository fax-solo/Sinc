package com.sinc.app.modules

import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

class SincDownloaderModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincDownloader"

  private companion object {
    const val LOG_TAG = "SincDownloader"
  }

  init {
    SincDownloads.attach(reactContext)
    // The direct path must be able to tag/publish even when JS never touched
    // the yt-dlp module (which owns the usual extraction/config entry point).
    val mediaAbiDir = File(reactContext.filesDir, "sinc_bin/yt")
    SincFfmpeg.configure(
      File(reactContext.applicationInfo.nativeLibraryDir, "libsincffmpeg.so"),
      File(mediaAbiDir, "lib"),
      mediaAbiDir,
    )
    SincAudioProbe.configure(
      File(reactContext.applicationInfo.nativeLibraryDir, "libsincffmpeg.so"),
      File(mediaAbiDir, "lib"),
    )
  }

  private val client = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .writeTimeout(30, TimeUnit.SECONDS)
    // A stalled body must eventually fail instead of leaving a non-cancelled
    // job and a growing `.part` forever. This is a total call deadline.
    .callTimeout(30, TimeUnit.MINUTES)
    .build()
  private val active = ConcurrentHashMap<String, Call>()
  private val mainHandler = Handler(Looper.getMainLooper())
  private val lastEmitAt = ConcurrentHashMap<String, Long>()

  /**
   * Identity of the remote object a `.part` belongs to. Appending bytes from a
   * different (or silently changed) source is how a corrupt song gets saved, so
   * a resume is only allowed when the URL and at least one validator/length are
   * still known to describe the same object.
   */
  private data class PartMeta(
    val url: String,
    val etag: String?,
    val lastModified: String?,
    val total: Long,
  )

  private fun partMetaFile(part: File): File = File(part.parentFile, "${part.name}.meta")

  private fun readPartMeta(part: File): PartMeta? {
    val file = partMetaFile(part)
    if (!file.isFile) return null
    return try {
      val json = JSONObject(file.readText())
      val url = json.optString("url")
      if (url.isBlank()) return null
      PartMeta(
        url = url,
        etag = json.optString("etag").takeIf { it.isNotBlank() },
        lastModified = json.optString("lastModified").takeIf { it.isNotBlank() },
        total = json.optLong("total", 0L).coerceAtLeast(0L),
      )
    } catch (_: Exception) {
      null
    }
  }

  private fun writePartMeta(part: File, meta: PartMeta) {
    try {
      partMetaFile(part).writeText(
        JSONObject()
          .put("url", meta.url)
          .put("etag", meta.etag ?: "")
          .put("lastModified", meta.lastModified ?: "")
          .put("total", meta.total)
          .toString()
      )
    } catch (_: Exception) {
      // A missing sidecar only costs a full restart on the next resume.
    }
  }

  private fun clearPartMeta(part: File) {
    try {
      partMetaFile(part).delete()
    } catch (_: Exception) {
    }
  }

  /** Seconds a server asked us to wait (Retry-After: delta or HTTP date). */
  private fun retryAfterSeconds(value: String?): Long? {
    val raw = value?.trim().orEmpty()
    if (raw.isEmpty()) return null
    raw.toLongOrNull()?.let { return it.coerceAtLeast(0L) }
    return try {
      val date = java.text.SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", java.util.Locale.US)
        .parse(raw)
      date?.let { ((it.time - System.currentTimeMillis()) / 1000).coerceAtLeast(0L) }
    } catch (_: Exception) {
      null
    }
  }

  /** Published copies live in Music/Sinc so they appear in music players. */
  private val publicDirectory = "${Environment.DIRECTORY_MUSIC}/Sinc"
  /** Pre-Q devices used the old Downloads location; kept for cleanup. */
  private val legacyDirectory = "${Environment.DIRECTORY_DOWNLOADS}/Sinc"

  private fun publicCollection(): Uri =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      // The audio collection makes MediaScanner index the file as music.
      MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    } else {
      MediaStore.Files.getContentUri("external")
    }

  /**
   * Publishes a finished audio file into the phone's public Music/Sinc folder
   * via MediaStore, tagged with track metadata so it shows up complete in
   * music apps. The caller must not report success unless this returns a
   * successful result: a silently missing public copy is a failed publish.
   */
  private fun publishToPublicStorage(
    jobId: String,
    generation: Long,
    source: File,
    displayName: String,
    title: String?,
    artist: String?,
    album: String?,
    mimeType: String,
    downloadFolder: String?,
  ): SincDownloads.PublishResult =
    SincDownloads.publishAudioFile(
      reactApplicationContext,
      reactApplicationContext.contentResolver,
      jobId,
      generation,
      source,
      displayName,
      title,
      artist,
      album,
      mimeType,
      downloadFolder,
    )

  /** Deletes the public MediaStore copy, preferring the exact tracked URI. */
  private fun removeFromPublicStorage(fileName: String, publishedUri: String? = null) {
    SincDownloads.removePublished(fileName, publishedUri)
  }

  /** Kept as a thin wrapper so the direct module path reads clearly. */
  private fun retargetExtension(file: File, extension: String): File =
    SincAudioContainer.retarget(file, extension)

  /**
   * A paused or cancelled job must not publish audio after the transfer. The
   * job intentionally stays registered through duration probing and
   * fingerprint verification so these actions can stop it.
   */
  private fun isStopped(jobId: String): Boolean =
    SincDownloads.isPaused(jobId) || !SincDownloads.isActive(jobId)

  @ReactMethod
  fun download(
    jobId: String,
    url: String,
    headers: ReadableMap?,
    destinationFileName: String?,
    metadata: ReadableMap?,
    resumePart: Boolean,
    promise: Promise,
  ) {
    // Bridge argument shapes are not compiled away: a null/absent string field
    // or a corrupt ReadableMap must REJECT the promise, never crash this
    // native thread (an uncaught throw here takes the whole app down).
    try {
      val dir = File(reactApplicationContext.filesDir, "sinc_downloads").apply { mkdirs() }
      val fileName = destinationFileName?.takeIf { it.isNotBlank() } ?: "$jobId.mp3"
      val target = File(dir, fileName)
      val metaTitle = metadata?.getString("title")
      val metaArtist = metadata?.getString("artist")
      val metaAlbum = metadata?.getString("album")
      // The published copy in Music/ shows just the song name; the app-private
      // file keeps its collision-safe name.
      val publicName = metadata?.getString("publicFileName")?.takeIf { it.isNotBlank() } ?: fileName
      // Optional: getDouble throws on a missing/null key, and most short-track
      // sources omit an expected length. Read the type first, then default null.
      val expectedMs = metadata
        ?.takeIf {
          it.hasKey("expectedDurationMs") &&
            it.getType("expectedDurationMs") == ReadableType.Number
        }
        ?.getDouble("expectedDurationMs")
        ?.takeIf { it > 0 }
        ?.toLong()
      // Trusted catalog preview for content-level verification. Optional so
      // legacy/offline callers still get the metadata + duration gates.
      val previewUrl = metadata
        ?.getString("previewUrl")
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
      val metaArtworkUrl = metadata
        ?.getString("artworkUrl")
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
      // Whitelisted public folder; native defaults to Music/Sinc for old callers.
      val downloadFolder = metadata?.getString("downloadFolder")
      // Rights gate, enforced natively and independently of any UI state.
      // Missing metadata is a refusal, never an optimistic grant.
      val downloadPermission =
        if (metadata?.hasKey("downloadPermission") == true) {
          metadata.getString("downloadPermission")
        } else {
          null
        }
      val downloadLicense =
        if (metadata?.hasKey("downloadLicense") == true) {
          metadata.getString("downloadLicense")
        } else {
          null
        }
      if (!SincDownloadPermission.allowsDownload(downloadPermission, downloadLicense)) {
        promise.reject(
          SincDownloadPermission.rejectionCode(downloadPermission),
          SincDownloadPermission.rejectionMessage(downloadPermission),
        )
        return
      }

      // A resume continues from an existing `.part` with an HTTP Range request;
      // a fresh start drops stale partials (their server-side source may have
      // changed, which otherwise fails with HTTP 416 forever). Partial bytes
      // are only reused when their source identity can still be proven.
      val part = File(dir, "$fileName.part")
      if (!resumePart) {
        part.delete()
        clearPartMeta(part)
      }
      enqueue(
        jobId,
        url,
        headers,
        target,
        part,
        publicName,
        metaTitle,
        metaArtist,
        metaAlbum,
        metaArtworkUrl,
        expectedMs,
        previewUrl,
        downloadFolder,
        resumePart,
        promise,
      )
    } catch (e: Exception) {
      SincDownloads.end(jobId, SincDownloads.OUTCOME_FAILED, e.message)
      Log.w("SincDownloader", "download config rejected for $jobId: ${e.message}")
      promise.reject("DOWNLOAD_BAD_CONFIG", e.message ?: "Malformed download request", e)
    }
  }

  /**
   * One transfer attempt. Writes to `part`; on success renames it to `target`
   * (the atomic hand-off — a .part is never playable/publishable), probes the
   * duration and publishes. A Range-rejected (416) attempt restarts once from
   * byte 0 with the same promise; a range-ignored (200) attempt truncates.
   */
  private fun enqueue(
    jobId: String,
    url: String,
    headers: ReadableMap?,
    target: File,
    part: File,
    publicName: String,
    metaTitle: String?,
    metaArtist: String?,
    metaAlbum: String?,
    metaArtworkUrl: String?,
    expectedMs: Long?,
    previewUrl: String?,
    downloadFolder: String?,
    allowResume: Boolean,
    promise: Promise,
  ) {
    // Partial bytes are reused only when the sidecar proves the same source
    // (URL + validator or known length). Otherwise they are discarded: a
    // mixed-source file is worse than a redownload.
    val storedMeta = if (allowResume) readPartMeta(part) else null
    val partIdentity = storedMeta?.let {
      SincResumePolicy.PartIdentity(it.url, it.etag, it.lastModified, it.total)
    }
    val resumeDecision =
      if (allowResume && part.isFile) {
        SincResumePolicy.canResume(part.length(), partIdentity, url)
      } else {
        SincResumePolicy.Decision(false)
      }
    val canResume = resumeDecision.allowed
    if (allowResume && part.isFile && !canResume) {
      Log.d(LOG_TAG, "discarding partial jobId=$jobId: ${resumeDecision.reason}")
      part.delete()
      clearPartMeta(part)
    }
    val builder = Request.Builder().url(url)
    if (canResume) {
      builder.header("Range", "bytes=${part.length()}-")
      // If the object changed, the server answers 200 with the full body
      // instead of appending incompatible bytes to the old partial.
      (storedMeta?.etag ?: storedMeta?.lastModified)?.let { builder.header("If-Range", it) }
    }
    if (headers != null) {
      val keys = headers.keySetIterator()
      while (keys.hasNextKey()) {
        val key = keys.nextKey()
        headers.getString(key)?.let { builder.header(key, it) }
      }
    }

    val call = client.newCall(builder.build())
    // Never orphan a previous call for the same job (re-entrant retry would
    // otherwise leave two transfers writing one file).
    active.remove(jobId)?.cancel()
    active[jobId] = call
    val generation = SincDownloads.begin(
      jobId,
      metaTitle ?: target.nameWithoutExtension,
      artist = metaArtist,
      artworkUrl = metaArtworkUrl,
      kill = call::cancel,
      cleanup = {
        part.delete()
        clearPartMeta(part)
      },
    )
    // The job id is stable across retries; the generation is not. A superseded
    // callback must not publish over (or end) the attempt that replaced it.
    fun attemptStopped(): Boolean =
      isStopped(jobId) || !SincDownloads.isCurrent(jobId, generation)

    call.enqueue(object : Callback {
      /** Only this call may deregister itself — a superseding retry reuses the jobId. */
      private fun releaseSelf() {
        if (active[jobId] === call) active.remove(jobId)
      }

      private fun fail(code: String, message: String?) {
        val stopped = attemptStopped()
        releaseSelf()
        clearSpeedSample(jobId)
        if (stopped) {
          SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
          Log.i(LOG_TAG, "download cancelled jobId=$jobId")
          promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
          return
        }
        SincDownloads.end(
            jobId,
            SincDownloads.OUTCOME_FAILED,
            message ?: code,
            generation,
          )
        Log.w(LOG_TAG, "download failed jobId=$jobId: $code $message")
        promise.reject(code, message ?: "Download failed")
      }

      /** Range refused or the part is corrupt: start over exactly once. */
      private fun restartFromZero() {
        if (attemptStopped()) {
          releaseSelf()
          SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
          clearSpeedSample(jobId)
          promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
          return
        }
        releaseSelf()
        part.delete()
        clearPartMeta(part)
        enqueue(
          jobId,
          url,
          headers,
          target,
          part,
          publicName,
          metaTitle,
          metaArtist,
          metaAlbum,
          metaArtworkUrl,
          expectedMs,
          previewUrl,
          downloadFolder,
          false,
          promise,
        )
      }

      override fun onFailure(call: Call, e: IOException) {
        // The `.part` survives so a resume/retry continues from the same
        // offset instead of restarting the whole transfer.
        val stopped = attemptStopped()
        releaseSelf()
        clearSpeedSample(jobId)
        if (stopped) {
          SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
          Log.i(LOG_TAG, "download cancelled jobId=$jobId: ${e.message}")
          promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
          return
        }
        SincDownloads.end(jobId, SincDownloads.OUTCOME_FAILED, e.message, generation)
        Log.w(LOG_TAG, "download failed jobId=$jobId: ${e.message}")
        promise.reject("DOWNLOAD_ERROR", e.message ?: "Download failed")
      }

      override fun onResponse(call: Call, response: Response) {
        response.use { resp ->
          if (!resp.isSuccessful) {
            if (resp.code == 416 && canResume) {
              restartFromZero()
              return
            }
            val retryAfter = retryAfterSeconds(resp.header("Retry-After"))
            val detail = listOfNotNull(
              resp.message?.takeIf { it.isNotBlank() },
              retryAfter?.let { "retry-after=$it" },
            ).joinToString(" ").ifBlank { null }
            fail("HTTP_${resp.code}", detail)
            return
          }
          val contentLen = resp.body?.contentLength() ?: -1L
          val contentRange = resp.header("Content-Range")
          val rangeStart = Regex("bytes\\s+(\\d+)-").find(contentRange ?: "")
            ?.groupValues?.get(1)?.toLongOrNull()
          val rangeTotal = contentRange
            ?.substringAfterLast('/')?.toLongOrNull()?.takeIf { it > 0 }
          // 206 = server honored the range (append); 200 = it ignored it
          // (truncate and download the full body into the same part file).
          val appended = canResume && resp.code == 206
          if (canResume && resp.code == 206) {
            // The server must confirm it is appending exactly where our part
            // ends. A different offset (or a 206 without a usable
            // Content-Range) would silently interleave two files.
            val rangeDecision = SincResumePolicy.validatePartialResponse(
              part.length(),
              rangeStart,
              rangeTotal,
              partIdentity,
            )
            if (!rangeDecision.allowed) {
              Log.w(LOG_TAG, "resume rejected jobId=$jobId: ${rangeDecision.reason}")
              restartFromZero()
              return
            }
          }
          val total = when {
            rangeTotal != null && rangeTotal > 0 -> rangeTotal
            appended && contentLen > 0 -> part.length() + contentLen
            contentLen > 0 -> contentLen
            else -> -1L
          }
          // Remember the source identity for the next resume. A 200 (range
          // ignored / If-Range mismatch) rewrites it for the full body.
          writePartMeta(
            part,
            PartMeta(
              url = url,
              etag = resp.header("ETag"),
              lastModified = resp.header("Last-Modified"),
              total = if (total > 0) total else 0L,
            ),
          )
          if (total <= 0L) SincDownloads.updateUnknown(jobId)
          var written = if (appended) part.length() else 0L
          var received = 0L
          try {
            resp.body!!.byteStream().use { input ->
              FileOutputStream(part, appended).use { output ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                  val n = input.read(buf)
                  if (n == -1) break
                  output.write(buf, 0, n)
                  received += n
                  written += n
                  emitProgress(jobId, written, total)
                }
              }
            }
            // Zero bytes / a silent truncation (proxy drop, server bug) must
            // never be renamed into place as a "complete" file.
            val bodyDecision = SincResumePolicy.validateCompletedBody(received, written, total)
            if (!bodyDecision.allowed) {
              throw IOException(bodyDecision.reason ?: "Incomplete download")
            }
            releaseSelf()
            clearSpeedSample(jobId)
            val drained = target.exists() && target.delete()
            if (!part.renameTo(target)) {
              part.copyTo(target, overwrite = true)
              part.delete()
            }
            clearPartMeta(part)
            if (drained) Log.d(LOG_TAG, "overwrote existing target for jobId=$jobId")
            // The transfer is done, but the user can still pause/cancel while
            // the probe and fingerprint verification run. Never publish a file
            // for a job the user has already stopped.
            if (attemptStopped()) {
              target.delete()
              SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
              return
            }
            SincDownloads.postStage(jobId, "processing")
            // A provider URL can be `.mp3` while the bytes are Ogg/FLAC. The
            // private name, public name and MIME must all follow the bytes.
            // Sniff BEFORE tagging so the tagger uses the real container.
            var finalFile = target
            val detected = SincAudioContainer.detectExtension(finalFile)
            if (detected != null) finalFile = retargetExtension(finalFile, detected)
            // Direct providers send raw files. Write metadata/artwork before
            // probing/publishing, using a lossless remux (never libmp3lame).
            SincDownloads.postStage(jobId, "tagging")
            SincMediaTagger.tagInPlace(
              finalFile,
              metaTitle,
              metaArtist,
              metaAlbum,
              metaArtworkUrl,
            )
            if (attemptStopped()) {
              finalFile.delete()
              SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
              return
            }
            // Make sure Android can actually index the container before it is
            // probed/published. The engine identifies the real format, asks
            // the platform's MimeTypeMap, and converts only when needed
            // (lossless Ogg remux first, validated AAC/MP4 second). A failed
            // preparation keeps the downloaded file and reports why.
            SincDownloads.postStage(jobId, "converting")
            val prepared = SincAudioPublication.prepareForPublication(
              finalFile,
              jobId,
              generation,
            )
            if (prepared == null) {
              SincDownloads.end(
                jobId,
                SincDownloads.OUTCOME_FAILED,
                "Could not produce a format this device can publish; the downloaded file was kept",
                generation,
              )
              promise.reject(
                "PUBLISH_FAILED",
                "Could not produce a format this device can publish; the downloaded file was kept",
              )
              return
            }
            finalFile = prepared.file
            val mimeType = prepared.format.mimeType ?: "application/octet-stream"
            // Public display name without an extension; the engine appends the
            // real container extension of whatever is finally published.
            val displayNameBase = publicName.substringBeforeLast('.', publicName).ifBlank { "song" }
            SincDownloads.postStage(jobId, "validating")
            // Real duration of the saved file. Reject a preview/compilation
            // segment BEFORE it is published to Music/Sinc or recorded as a
            // completed download. An unreadable probe is not allowed to pass
            // when the catalog length is known — the engine tier can still
            // fetch a verifiable copy. JS keeps a backstop for callers that
            // bypass this module.
            val probe = SincAudioProbe.probeAudioWithRetry(finalFile)
            val validation = SincDownloadRules.validateAudio(
              actualMs = probe.durationMs,
              expectedMs = expectedMs,
              fileReadable = probe.readable,
              hasAudioStream = probe.hasAudioStream,
            )
            // Missing duration metadata on readable audio is not a bad file:
            // publish it as unverified instead of deleting it (which made the
            // app download the same song again).
            val durationMs = probe.durationMs
            if (validation.isFailed) {
              finalFile.delete()
              val diagnosticJson = validation.toJson()
              Log.w(LOG_TAG, "download validation failed for jobId=$jobId: $diagnosticJson")
              SincDownloads.end(
                jobId,
                SincDownloads.OUTCOME_FAILED,
                validation.message ?: "Downloaded file failed duration validation",
                generation,
              )
              promise.reject("DOWNLOAD_UNVERIFIED", diagnosticJson)
              return
            }
            // Length + metadata can still describe the wrong audio (covers,
            // tributes, same-length edits). Match the finished bytes against the
            // trusted catalog preview before publishing. No preview means there
            // is no reference to compare against; every other failure is closed.
            var contentVerified = false
            var verificationReason: String? = when {
              !validation.metadataAvailable -> validation.message ?: "duration metadata unavailable"
              previewUrl.isNullOrBlank() -> "no preview URL"
              else -> null
            }
            if (!previewUrl.isNullOrBlank()) {
              val fingerprint = SincAudioFingerprint.verify(finalFile, previewUrl)
              when (fingerprint.status) {
                SincAudioFingerprint.Status.AUDIO_MATCHED -> {
                  contentVerified = true
                  Log.i(
                    LOG_TAG,
                    "fingerprint accepted jobId=$jobId score=${fingerprint.matches}/" +
                      "${fingerprint.referenceHashes}"
                  )
                }
                SincAudioFingerprint.Status.AUDIO_MISMATCH -> {
                  finalFile.delete()
                  SincDownloads.end(
                    jobId,
                    SincDownloads.OUTCOME_FAILED,
                    "Downloaded audio does not match the selected recording",
                    generation,
                  )
                  Log.w(
                    LOG_TAG,
                    "download rejected: audio mismatch ${fingerprint.matches}/" +
                      "${fingerprint.referenceHashes} for jobId=$jobId"
                  )
                  promise.reject(
                    "AUDIO_MISMATCH",
                    "Downloaded audio does not match the selected recording",
                  )
                  return
                }
                SincAudioFingerprint.Status.DOWNLOAD_AUDIO_DECODE_FAILED -> {
                  // The platform probe already read valid audio. A decoder
                  // failure is not a content mismatch and must not delete the
                  // finished file (that caused a duplicate download).
                  verificationReason = "download audio could not be decoded for verification"
                  Log.w(
                    LOG_TAG,
                    "fingerprint decode failed (${fingerprint.reason}) jobId=$jobId"
                  )
                }
                SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED -> {
                  // Preview CDN/network problem: publish unverified, keep file.
                  verificationReason = "catalog preview could not be fetched"
                  Log.w(
                    LOG_TAG,
                    "fingerprint preview fetch failed (${fingerprint.reason}) jobId=$jobId"
                  )
                }
                SincAudioFingerprint.Status.PREVIEW_DECODE_FAILED -> {
                  verificationReason = "catalog preview could not be decoded"
                  Log.w(
                    LOG_TAG,
                    "fingerprint preview decode failed (${fingerprint.reason}) jobId=$jobId"
                  )
                }
                SincAudioFingerprint.Status.PREVIEW_UNAVAILABLE -> {
                  verificationReason = fingerprint.reason
                  Log.w(
                    LOG_TAG,
                    "fingerprint skipped jobId=$jobId reason=${fingerprint.reason}"
                  )
                }
              }
            }
            // One signal is never "verified": duration and content fingerprint
            // are independent evidence and both are required for that claim.
            val verificationStatus =
              SincDownloadRules.verificationOutcome(validation.isValid, contentVerified)
            if (!validation.isValid && verificationReason == null) {
              verificationReason = "duration could not be checked against a trustworthy reference"
            }
            if (!contentVerified && verificationReason == null) {
              verificationReason = "audio fingerprint did not confirm the recording"
            }
            // The verification can take seconds; a pause/cancel during it must
            // still win over publishing.
            if (attemptStopped()) {
              finalFile.delete()
              SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
              return
            }
            // Bounded publication: if MediaStore rejects the container, the
            // engine converts to a genuinely different supported one and
            // publishes once more. The downloaded audio is never discarded on
            // a publication failure.
            SincDownloads.postStage(jobId, "publishing")
            val outcome = SincAudioPublication.publishPreparedForJob(
              prepared,
              jobId,
              generation,
              isStopped = { attemptStopped() },
              displayNameFor = { format -> "$displayNameBase.${format.extension ?: "bin"}" },
              publish = { candidate, candidateName, format ->
                // Record the prepared file first: if the insert is rejected
                // (or the process dies), the audio stays recoverable.
                SincDownloads.writePendingJournal(
                  reactApplicationContext,
                  jobId,
                  generation,
                  candidate,
                  candidateName,
                  format.mimeType ?: mimeType,
                  downloadFolder,
                )
                val attempt = SincDownloads.publishIfCurrent(jobId, generation) {
                  publishToPublicStorage(
                    jobId,
                    generation,
                    candidate,
                    candidateName,
                    metaTitle,
                    metaArtist,
                    metaAlbum,
                    format.mimeType ?: mimeType,
                    downloadFolder,
                  )
                }
                when {
                  attempt == null ->
                    SincAudioPublication.PublishAttempt(success = false, cancelled = true)
                  attempt.success ->
                    SincAudioPublication.PublishAttempt(
                      success = true,
                      displayName = attempt.displayName,
                      uri = attempt.uri?.toString(),
                      mimeType = format.mimeType,
                    )
                  else ->
                    SincAudioPublication.PublishAttempt(
                      success = false,
                      displayName = attempt.displayName,
                      mimeType = format.mimeType,
                      error = attempt.error,
                    )
                }
              },
            )
            // A retry/cancel can win after the publication transaction releases
            // its per-job lock. Remove exactly this row rather than leaving an
            // orphan or reporting a stale success.
            if (outcome.published && attemptStopped()) {
              SincDownloads.removePublished(outcome.displayName, outcome.publishedUri)
              SincDownloads.ackJob(jobId, generation)
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
              return
            }
            if (outcome.cancelled) {
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
              return
            }
            if (!outcome.published) {
              val error = outcome.error ?: "Could not publish the download"
              SincDownloads.end(jobId, SincDownloads.OUTCOME_FAILED, error, generation)
              promise.reject("PUBLISH_FAILED", error)
              return
            }
            if (!SincDownloads.end(jobId, SincDownloads.OUTCOME_COMPLETED, generation = generation)) {
              SincDownloads.removePublished(outcome.displayName, outcome.publishedUri)
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
              return
            }
            promise.resolve(
              Arguments.createMap().apply {
                putString("localUri", "file://${outcome.file.absolutePath}")
                putDouble("sizeBytes", outcome.file.length().toDouble())
                putDouble("durationMs", durationMs.toDouble())
                putString("mimeType", outcome.format.mimeType ?: mimeType)
                putString("verificationStatus", verificationStatus)
                putString("verificationReason", verificationReason)
                putString("publishedName", outcome.displayName)
                outcome.publishedUri?.let { putString("publishedUri", it) }
              },
            )
          } catch (e: Exception) {
            val stopped = attemptStopped()
            releaseSelf()
            clearSpeedSample(jobId)
            if (stopped) {
              SincDownloads.end(jobId, SincDownloads.OUTCOME_CANCELLED, generation = generation)
              Log.i(LOG_TAG, "download cancelled jobId=$jobId: ${e.message}")
              promise.reject("DOWNLOAD_CANCELLED", "Download cancelled")
            } else {
              Log.e(
                LOG_TAG,
                "download failed jobId=$jobId stage=${SincDownloads.stageOf(jobId) ?: "transfer"} " +
                  "exception=${e.javaClass.simpleName}: ${e.message}",
                e,
              )
              SincDownloads.end(jobId, SincDownloads.OUTCOME_FAILED, e.message, generation)
              promise.reject("DOWNLOAD_ERROR", e.message ?: "Download failed")
            }
          }
        }
      }
    })
  }

  @ReactMethod
  fun cancel(jobId: String, promise: Promise) {
    if (SincDownloads.isActive(jobId) || SincDownloads.isPaused(jobId)) {
      SincDownloads.cancel(jobId)
    } else {
      active.remove(jobId)?.cancel()
    }
    promise.resolve(null)
  }

  @ReactMethod
  fun remove(
    jobId: String,
    fileName: String?,
    publicFileName: String?,
    publishedUri: String?,
    promise: Promise,
  ) {
    // Internal cleanup (duration reject, user delete) must not emit a
    // "cancelled" action: JS uses that signal to stop its own fallback chain.
    SincDownloads.discard(jobId)
    active.remove(jobId)?.cancel()
    val dir = File(reactApplicationContext.filesDir, "sinc_downloads")
    if (!fileName.isNullOrBlank()) {
      // Confine to the downloads dir — fileName arrives from JS/localUri.
      val target = File(dir, fileName)
      try {
        if (target.canonicalPath.startsWith(dir.canonicalPath + File.separator)) {
          // The finished file may have been renamed to the real container
          // extension after transfer (e.g. `.mp3` URL → `.ogg` bytes). Delete
          // the whole hash-scoped stem, plus the `.part` from an interrupted
          // transfer, or the next resume would append a removed song's bytes.
          val stem = fileName.substringBeforeLast('.', fileName)
          dir.listFiles()
            ?.filter {
              it.name == fileName ||
                it.name.startsWith("$stem.") ||
                it.name.startsWith("$stem-")
            }
            ?.forEach { it.delete() }
          // Prefer the exact URI from the completed record. The name fallback
          // is only for legacy rows and can no longer delete a same-named
          // different track when the URI is known.
          removeFromPublicStorage(fileName, publishedUri)
          if (
            publishedUri.isNullOrBlank() &&
            !publicFileName.isNullOrBlank() &&
            publicFileName != fileName
          ) {
            removeFromPublicStorage(publicFileName)
          }
        }
      } catch (_: Exception) {
      }
    } else {
      dir.listFiles()
        ?.filter { it.name.startsWith("$jobId.") }
        ?.forEach { it.delete() }
    }
    promise.resolve(null)
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  @ReactMethod
  fun getLocalUri(jobId: String, promise: Promise) {
    val dir = File(reactApplicationContext.filesDir, "sinc_downloads")
    val file = dir.listFiles()?.firstOrNull { it.name.startsWith("$jobId.") && it.length() > 0 }
    promise.resolve(file?.let { "file://${it.absolutePath}" })
  }

  /**
   * Reconciles a publication that finished natively before JS persisted it.
   * Returns null when there is nothing to recover.
   */
  @ReactMethod
  fun recoverJob(jobId: String, promise: Promise) {
    promise.resolve(SincDownloads.recoverJob(jobId))
  }

  /** Clears the recovery journal once JS has persisted the completed row. */
  @ReactMethod
  fun ackJob(jobId: String, promise: Promise) {
    SincDownloads.ackJob(jobId)
    promise.resolve(null)
  }

  /**
   * Retries MediaStore publication of an already downloaded/prepared file.
   * Used when a publication failed: the user must never have to download the
   * same audio again to get it into Music/Sinc. Resolves null when there is
   * nothing recoverable.
   */
  @ReactMethod
  fun republish(jobId: String, promise: Promise) {
    try {
      promise.resolve(SincDownloads.republishJob(jobId))
    } catch (e: Exception) {
      Log.w(LOG_TAG, "republish failed for $jobId: ${e.message}")
      promise.resolve(null)
    }
  }

  /**
   * Compares a finished song's app copy with its public copy, byte by byte.
   * Resolves { status, uri }; the uri is the public copy that was compared.
   */
  @ReactMethod
  fun comparePublicCopy(
    localUri: String,
    publishedUri: String?,
    publishedName: String?,
    promise: Promise,
  ) {
    copyExecutor.execute {
      val public = publishedUri?.takeIf { it.startsWith("content://") }?.let(Uri::parse)
        ?: SincDownloads.findPublishedUri(reactApplicationContext, publishedName)
      val status =
        if (public == null) SincStoredCopies.MISSING
        else SincStoredCopies.compare(reactApplicationContext, localUri, public)
      promise.resolve(
        Arguments.createMap().apply {
          putString("status", status)
          putString("uri", public?.toString())
        },
      )
    }
  }

  /** Deletes the app copy once JS plays the song from the public one. */
  @ReactMethod
  fun releasePrivateCopy(privateUri: String, publicUri: String, promise: Promise) {
    copyExecutor.execute {
      promise.resolve(
        SincStoredCopies.release(reactApplicationContext, privateUri, Uri.parse(publicUri)),
      )
    }
  }

  /** Resolves false only when the public file is certainly gone, null when unknown. */
  @ReactMethod
  fun publicCopyExists(publicUri: String, promise: Promise) {
    copyExecutor.execute {
      promise.resolve(SincStoredCopies.publicExists(reactApplicationContext, Uri.parse(publicUri)))
    }
  }

  private val copyExecutor = Executors.newSingleThreadExecutor()

  /** Last (timestamp, bytes) per job, so emits can carry a live speed. */
  private val lastSpeedSample = ConcurrentHashMap<String, Pair<Long, Long>>()

  fun clearSpeedSample(jobId: String) {
    lastEmitAt.remove(jobId)
    lastSpeedSample.remove(jobId)
  }

  private fun emitProgress(jobId: String, bytesDownloaded: Long, bytesTotal: Long) {
    val now = SystemClock.elapsedRealtime()
    val prev = lastEmitAt[jobId] ?: 0L
    if (now - prev < 150) return
    lastEmitAt[jobId] = now
    // Instantaneous speed from the previous emit sample (first emit: unknown).
    val prevSample = lastSpeedSample[jobId]
    lastSpeedSample[jobId] = now to bytesDownloaded
    val speedBytesPerSec = if (prevSample != null && now > prevSample.first) {
      val dtSec = (now - prevSample.first) / 1000.0
      if (dtSec > 0) (bytesDownloaded - prevSample.second) / dtSec else 0.0
    } else {
      0.0
    }
    if (bytesTotal > 0) {
      SincDownloads.updateBytes(
        jobId,
        (bytesDownloaded.toDouble() / bytesTotal * 100).toInt(),
        bytesDownloaded,
        bytesTotal,
      )
    } else {
      // No Content-Length and no Content-Range total. Reporting 99% (the old
      // `total = 1` JS fallback) is a lie; keep the notification/UI
      // indeterminate until the transfer actually completes.
      SincDownloads.updateUnknown(jobId)
      SincDownloads.updateBytes(jobId, null, bytesDownloaded, 0)
    }
    mainHandler.post {
      try {
        reactApplicationContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          ?.emit(
            "SincDownloadProgress",
            Arguments.createMap().apply {
              putString("jobId", jobId)
              putDouble("bytesDownloaded", bytesDownloaded.toDouble())
              putDouble("bytesTotal", if (bytesTotal > 0) bytesTotal.toDouble() else 0.0)
              putBoolean("indeterminate", bytesTotal <= 0L)
              putDouble("speedBytesPerSec", speedBytesPerSec.coerceAtLeast(0.0))
            },
          )
      } catch (_: RuntimeException) {
        // Catalyst torn down mid-download: progress events after death are
        // meaningless, so swallow instead of crashing the handler thread.
      }
    }
  }
}
