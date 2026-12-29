package com.sinc.app.modules

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentResolver
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.sinc.app.MainActivity
import com.sinc.app.R
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Collections
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

/** One crash-recovery journal entry. [generation] prevents an old attempt from acknowledging a newer one. */
internal data class RecoveryEntry(
  val jobId: String,
  val generation: Long,
  val localUri: String,
  val publishedName: String?,
  val publishedUri: String?,
  val mimeType: String?,
  val createdAt: Long,
  /**
   * False while the file has been prepared but not yet accepted by MediaStore.
   * Legacy entries were only ever written after a successful publication, so
   * a missing field means true.
   */
  val published: Boolean = true,
  /** Public folder this publication went to; legacy entries default to Music/Sinc. */
  val relativeDir: String? = null,
) {
  /**
   * The surviving artifact for recovery: the private file when it still
   * exists, otherwise the public MediaStore URI. Null means there is nothing
   * to recover (and the journal may be acknowledged).
   */
  fun artifactUri(publishedExists: Boolean): String? {
    val source = File(localUri)
    return when {
      source.isFile && source.length() > 0 -> "file://${source.absolutePath}"
      publishedExists -> publishedUri
      else -> null
    }
  }

  fun toJson(): JSONObject =
    JSONObject().apply {
      put("jobId", jobId)
      put("generation", generation)
      put("localUri", localUri)
      put("publishedName", publishedName ?: "")
      put("publishedUri", publishedUri ?: "")
      put("mimeType", mimeType ?: "")
      put("createdAt", createdAt)
      put("published", published)
      put("relativeDir", relativeDir ?: "")
    }

  companion object {
    fun fromJson(json: JSONObject): RecoveryEntry? {
      val jobId = json.optString("jobId").takeIf { it.isNotBlank() } ?: return null
      val generation = json.optLong("generation", -1L)
      if (generation <= 0L) return null
      val localUri = json.optString("localUri")
      if (localUri.isBlank()) return null
      return RecoveryEntry(
        jobId = jobId,
        generation = generation,
        localUri = localUri,
        publishedName = json.optString("publishedName").takeIf { it.isNotBlank() },
        publishedUri = json.optString("publishedUri").takeIf { it.isNotBlank() },
        mimeType = json.optString("mimeType").takeIf { it.isNotBlank() },
        createdAt = json.optLong("createdAt", 0L),
        published = if (json.has("published")) json.optBoolean("published", true) else true,
        relativeDir = json.optString("relativeDir").takeIf { it.isNotBlank() },
      )
    }
  }
}

/**
 * Crash-safe journal storage. Writes go to a uniquely named temporary file,
 * are fsynced, and only then replace the target by rename. A crash therefore
 * leaves either the complete old entry or the complete new entry, never a
 * half-written target. Corrupt journals are treated as absent and are never
 * allowed to delete the audio they might have described.
 */
internal class RecoveryJournal(private val root: File) {
  fun fileFor(jobId: String): File {
    val safe = jobId.replace(Regex("[^A-Za-z0-9._-]"), "_").take(120)
    return File(root, "$safe.json")
  }

  fun write(entry: RecoveryEntry): Boolean {
    val target = fileFor(entry.jobId)
    return try {
      root.mkdirs()
      val temp = File(root, "${target.name}.tmp-${UUID.randomUUID()}")
      FileOutputStream(temp).use { out ->
        out.write(entry.toJson().toString().toByteArray(Charsets.UTF_8))
        out.fd.sync()
      }
      try {
        Files.move(
          temp.toPath(),
          target.toPath(),
          StandardCopyOption.ATOMIC_MOVE,
          StandardCopyOption.REPLACE_EXISTING,
        )
      } catch (_: Exception) {
        try {
          Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
        } catch (_: Exception) {
          if (!temp.renameTo(target)) throw IOException("journal rename failed")
        }
      }
      true
    } catch (_: Exception) {
      false
    }
  }

  /** Returns null for a missing OR corrupt entry; the target file is untouched. */
  fun read(jobId: String): RecoveryEntry? {
    val file = fileFor(jobId)
    if (!file.isFile) return null
    return try {
      RecoveryEntry.fromJson(JSONObject(file.readText()))
    } catch (_: Exception) {
      null
    }
  }

  /**
   * Deletes the journal. With [generation], only that attempt's entry is
   * acknowledged; a newer attempt's journal survives a stale cleanup.
   */
  fun ack(jobId: String, generation: Long? = null): Boolean {
    val file = fileFor(jobId)
    if (!file.isFile) return false
    if (generation != null) {
      val entry = read(jobId) ?: return false
      if (entry.generation != generation) return false
    }
    return file.delete()
  }
}

/**
 * Atomic ownership of the stable native job id.
 *
 * `begin` installs a new generation while holding the same lock that `end`,
 * `claim` and `transfer` use. Consequently an old attempt can never pass a
 * generation check and then remove a newer attempt: validation and mutation
 * are one critical section. The callbacks run inside the lock and must only
 * touch the in-memory ownership maps (never start/kill a transfer or post a
 * notification).
 *
 * Pure Kotlin so the begin/end/cancel/retry races are unit-testable without an
 * Android runtime.
 */
internal class AttemptOwnership {
  private val lock = Any()
  private val generations = HashMap<String, Long>()
  private var nextGeneration = 0L

  fun begin(jobId: String, install: (Long) -> Unit): Long =
    synchronized(lock) {
      val generation = ++nextGeneration
      generations[jobId] = generation
      try {
        install(generation)
      } catch (t: Throwable) {
        generations.remove(jobId)
        throw t
      }
      generation
    }

  fun isCurrent(jobId: String, generation: Long): Boolean =
    synchronized(lock) { generations[jobId] == generation }

  fun current(jobId: String): Long? = synchronized(lock) { generations[jobId] }

  /**
   * Removes [jobId] only when [generation] still owns it (or, for legacy
   * callers, when it is the current generation). [remove] runs in the same
   * critical section as the validation.
   */
  fun end(jobId: String, generation: Long?, remove: (Long) -> Unit): Boolean =
    synchronized(lock) {
      val current = generations[jobId] ?: return false
      if (generation != null && current != generation) return false
      generations.remove(jobId)
      remove(current)
      true
    }

  /** Claims the current attempt for cancel/discard; removes it atomically. */
  fun claim(jobId: String, remove: (Long) -> Unit): Long? =
    synchronized(lock) {
      val generation = generations.remove(jobId) ?: return null
      remove(generation)
      generation
    }

  /** Moves state (active <-> paused) without changing the generation. */
  fun transfer(jobId: String, move: (Long) -> Boolean): Long? =
    synchronized(lock) {
      val generation = generations[jobId] ?: return null
      if (!move(generation)) return null
      generation
    }
}

/** What the card says while no transfer runs. */
internal fun downloadsLeftText(left: Int, state: String, stopped: Boolean): String {
  val why = when {
    state == SincDownloads.QUEUE_OFFLINE -> "Waiting for internet"
    state == SincDownloads.QUEUE_WIFI -> "Waiting for Wi-Fi"
    stopped -> "Open Sinc to continue"
    state == SincDownloads.QUEUE_RETRYING -> "Trying again soon"
    left > 0 -> "Getting the next song ready"
    else -> "Preparing download…"
  }
  return if (left > 0) "$why · $left ${if (left == 1) "song" else "songs"} left" else why
}

/**
 * Shared registry + ongoing notification for active downloads (both the native
 * HTTP downloader and the on-device yt-dlp engine). Owns each job's process /
 * call handle so "pause" and "cancel" work from the notification or in-app:
 *
 *  - cancel always kills the transfer and drops any partial file.
 *  - pause (yt-dlp engine only) kills the process but keeps the `.part`; JS
 *    resumes the same bytes when the user hits Resume.
 *
 * While any download is in flight [SincDownloadService] runs as a foreground
 * service so the OS doesn't freeze or murder the transfer when the app hides.
 */
object SincDownloads {
  const val LOG_TAG = "SincDownloads"
  const val CHANNEL_ID = "sinc_downloads"
  const val RESULTS_CHANNEL_ID = "sinc_download_results"
  const val NOTIF_ID = 94000
  /** Songs that wait while nothing runs, for example without internet. */
  private const val WAITING_ID = 94001
  private const val RESULT_ID = 94002
  /** Results are told apart by this and their key, also after a restart. */
  private const val RESULT_TAG = "download-result:"

  const val OUTCOME_COMPLETED = "completed"
  const val OUTCOME_FAILED = "failed"
  const val OUTCOME_CANCELLED = "cancelled"

  const val QUEUE_RUNNING = "running"
  const val QUEUE_RETRYING = "retrying"
  const val QUEUE_OFFLINE = "offline"
  const val QUEUE_WIFI = "wifi"

  private const val PREFS = "sinc_download_notifications"
  private const val KEY_IDS = "progress_ids"

  private data class Job(
    val title: String,
    val artist: String?,
    val artworkUrl: String?,
    /** Stable start order, so the foreground card never jumps between jobs. */
    val order: Long,
    /**
     * Monotonic attempt generation. A retry reuses the stable job id, so an
     * older native attempt must not be able to end or publish over it.
     */
    val generation: Long,
    val kill: () -> Unit,
    val cleanup: () -> Unit,
  )

  /** Transferring jobs. */
  private val active = ConcurrentHashMap<String, Job>()
  /** Paused (yt-dlp) jobs kept around so resume finds them. */
  private val paused = ConcurrentHashMap<String, Job>()
  private val progress = ConcurrentHashMap<String, Int>()
  /** Post-transfer stage ("processing", "tagging", "validating"). */
  private val stages = ConcurrentHashMap<String, String>()
  /** Jobs whose total byte count is unknown; never render these as a percent. */
  private val indeterminate = Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
  private val bytesDone = ConcurrentHashMap<String, Long>()
  private val bytesTotal = ConcurrentHashMap<String, Long>()
  private val nextOrder = AtomicInteger(0)
  private val ownership = AttemptOwnership()
  /**
   * One finalization critical section per stable job id. begin() takes the
   * same lock briefly, so a publication cannot overlap the installation of a
   * newer attempt. The lock is per job, never held while touching another job.
   */
  private val finalizationLocks = ConcurrentHashMap<String, Any>()

  private fun finalizationLock(jobId: String): Any =
    finalizationLocks.computeIfAbsent(jobId) { Any() }

  /** Cards of all jobs but the one the service shows. */
  private val progressNotifIds = ConcurrentHashMap<String, Int>()
  private val nextProgressNotifId = AtomicInteger(95000)
  /** What each card says now, so that only a card with news is posted again. */
  private val shownCards = ConcurrentHashMap<Int, String>()
  @Volatile private var refreshedAt = 0L
  private val refreshPlanned = AtomicBoolean(false)

  /** Android was asked for the service and has not started it yet. */
  @Volatile private var serviceRequested = false

  /** Resume was pressed on the card; the app starts the transfer in a moment. */
  private val resuming = Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
  /** Songs the app still wants, or -1 while it has not said so; see [setQueue]. */
  @Volatile private var queueLeft = -1
  @Volatile private var queueState = QUEUE_RUNNING
  /** Counted in [queueLeft], so a card that calls them paused would be wrong. */
  @Volatile private var queueWaiting: Set<String> = emptySet()

  /** Artwork is prefetched once per URL for the notification's large icon. */
  private val artworkCache = ConcurrentHashMap<String, Bitmap>()
  private val artworkLoading = Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
  private val artworkFailed = Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())
  private val artworkExecutor = Executors.newFixedThreadPool(2)

  @Volatile
  private var react: ReactApplicationContext? = null

  /** Notification ids currently posted for progress, mirrored to disk so a
   *  process killed mid-download does not leave undismissable stale cards. */
  private var persistedIds: Set<Int> = emptySet()
  private val staleCardsCleaned = AtomicBoolean(false)

  /** Sets the RN context used for JS progress/action events. */
  fun attach(ctx: ReactApplicationContext) {
    react = ctx
    // First attach in a process: any progress card we persisted belongs to a
    // dead transfer (the in-memory registry starts empty). Cancel it.
    if (staleCardsCleaned.compareAndSet(false, true)) {
      val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val stale = prefs.getStringSet(KEY_IDS, null) ?: emptySet()
      val nm = NotificationManagerCompat.from(ctx)
      (stale + NOTIF_ID.toString() + WAITING_ID.toString()).forEach { raw ->
        raw.toIntOrNull()?.let { id ->
          try {
            nm.cancel(id)
          } catch (_: SecurityException) {
          }
        }
      }
      prefs.edit().remove(KEY_IDS).apply()
    }
  }

  private fun persistProgressIds() {
    val ctx = react ?: return
    val ids = progressNotifIds.values.toSet()
    if (ids == persistedIds) return
    persistedIds = ids
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      .edit()
      .putStringSet(KEY_IDS, ids.mapTo(HashSet()) { it.toString() })
      .apply()
  }

  fun begin(
    jobId: String,
    title: String,
    artist: String? = null,
    artworkUrl: String? = null,
    kill: () -> Unit,
    cleanup: () -> Unit = {},
  ): Long {
    // Generation installation and the active/paused map swap are one critical
    // section. An old attempt's end() either wins before this and is harmless,
    // or loses and can no longer remove this job.
    var previous: Job? = null
    val generation = synchronized(finalizationLock(jobId)) {
      ownership.begin(jobId) { generation ->
        previous = active.put(
          jobId,
          Job(
            title,
            artist,
            artworkUrl,
            nextOrder.getAndIncrement().toLong(),
            generation,
            kill,
            cleanup,
          ),
        )
        // A resume replaces the paused handle with the new attempt; leaving
        // the old entry behind made a later cancel hit only one of the two maps.
        paused.remove(jobId)
      }
    }
    previous?.let {
      try {
        it.kill()
      } catch (_: Exception) {
      }
    }
    progress[jobId] = 0
    stages.remove(jobId)
    indeterminate.remove(jobId)
    bytesDone.remove(jobId)
    bytesTotal.remove(jobId)
    resuming.remove(jobId)
    // What the last try came to is no longer true.
    cancelResult(jobId)
    loadArtwork(artworkUrl)
    ensureServiceRunning()
    refresh()
    return generation
  }

  /** True while [generation] still owns the stable job id. */
  fun isCurrent(jobId: String, generation: Long): Boolean =
    ownership.isCurrent(jobId, generation)

  fun update(jobId: String, percent: Int) {
    if (!active.containsKey(jobId)) return
    indeterminate.remove(jobId)
    progress[jobId] = percent.coerceIn(0, 99)
    refreshProgress()
  }

  /** HTTP transfers know real byte counts; yt-dlp only some of the time. */
  fun updateBytes(jobId: String, percent: Int?, bytesDownloaded: Long, totalBytes: Long) {
    if (!active.containsKey(jobId)) return
    if (percent != null) {
      indeterminate.remove(jobId)
      progress[jobId] = percent.coerceIn(0, 99)
    }
    if (bytesDownloaded > 0) bytesDone[jobId] = bytesDownloaded else bytesDone.remove(jobId)
    if (totalBytes > 0) bytesTotal[jobId] = totalBytes else bytesTotal.remove(jobId)
    refreshProgress()
  }

  /** The transfer is running but the server did not provide a total size. */
  fun updateUnknown(jobId: String) {
    if (!active.containsKey(jobId)) return
    indeterminate.add(jobId)
    refreshProgress()
  }

  fun attachKill(jobId: String, kill: () -> Unit) {
    ownership.transfer(jobId) {
      active[jobId]?.let { active[jobId] = it.copy(kill = kill) }
      paused[jobId]?.let { paused[jobId] = it.copy(kill = kill) }
      true
    }
  }

  /** Attaches a best-effort cleanup for files created after the job began. */
  fun attachCleanup(jobId: String, cleanup: () -> Unit) {
    ownership.transfer(jobId) {
      active[jobId]?.let { active[jobId] = it.copy(cleanup = cleanup) }
      paused[jobId]?.let { paused[jobId] = it.copy(cleanup = cleanup) }
      true
    }
  }

  fun pause(jobId: String) {
    var pausedJob: Job? = null
    val generation = ownership.transfer(jobId) {
      val job = active.remove(jobId) ?: return@transfer false
      paused[jobId] = job
      pausedJob = job
      true
    } ?: return
    pausedJob?.let {
      try {
        it.kill()
      } catch (_: Exception) {
      }
    }
    // A retry may have installed a newer generation while the old process was
    // being killed; do not emit a stale pause action for it.
    if (ownership.isCurrent(jobId, generation)) postAction(jobId, "paused")
    refresh()
  }

  fun cancel(jobId: String) {
    var job: Job? = null
    val generation = ownership.claim(jobId) {
      job = active.remove(jobId) ?: paused.remove(jobId)
      paused.remove(jobId)
      progress.remove(jobId)
      stages.remove(jobId)
      indeterminate.remove(jobId)
      bytesDone.remove(jobId)
      bytesTotal.remove(jobId)
    } ?: return
    val claimed = job ?: return
    // A publication may have completed just before cancellation. Remove its
    // exact MediaStore row instead of leaving an orphan. The generation check
    // ensures this never touches a newer retry's journal.
    cleanupJournalPublication(jobId, generation)
    claimed.kill()
    // Cancel means "remove the partial too". Pause deliberately does not run
    // this: its `.part` is what the resume request continues from.
    try {
      claimed.cleanup()
    } catch (_: Exception) {
    }
    cancelNotification(progressNotifIds.remove(jobId))
    postAction(jobId, "cancelled")
    refresh()
  }

  /**
   * Stops a job and deletes its artifacts without emitting a user action.
   * Used for internal fallbacks (e.g. a rejected direct match) where the JS
   * orchestration must continue to the next tier instead of treating the job
   * as user-cancelled.
   */
  fun discard(jobId: String) {
    var job: Job? = null
    val generation = ownership.claim(jobId) {
      job = active.remove(jobId) ?: paused.remove(jobId)
      paused.remove(jobId)
      progress.remove(jobId)
      stages.remove(jobId)
      indeterminate.remove(jobId)
      bytesDone.remove(jobId)
      bytesTotal.remove(jobId)
    } ?: return
    cleanupJournalPublication(jobId, generation)
    job?.let {
      try {
        it.kill()
      } catch (_: Exception) {
      }
      try {
        it.cleanup()
      } catch (_: Exception) {
      }
    }
    // Deleting/abandoning a download cancels its live progress card. Finished
    // result cards are left alone: they are auto-dismissable and must survive
    // the cleanup that follows a notification Cancel.
    cancelNotification(progressNotifIds.remove(jobId))
    refresh()
  }

  /** The job stays paused until the app starts the transfer again with begin(). */
  fun resume(jobId: String) {
    if (!paused.containsKey(jobId) || !resuming.add(jobId)) return
    // Android allows this start only right after the button was pressed.
    ensureServiceRunning()
    postAction(jobId, "resume")
    refresh()
  }

  /**
   * Called when an attempt ends. That is not the end of the download: the app
   * may try again or wait for internet, so only the app announces results
   * (see [showResult]).
   */
  fun end(
    jobId: String,
    outcome: String = OUTCOME_COMPLETED,
    message: String? = null,
    generation: Long? = null,
  ): Boolean {
    // A superseded native attempt settles asynchronously after its retry has
    // already begun. Validation and removal share AttemptOwnership's lock, so
    // there is no check-then-remove window in which a new begin() can slip in.
    val claimed = ownership.end(jobId, generation) {
      active.remove(jobId)
      paused.remove(jobId)
      progress.remove(jobId)
      stages.remove(jobId)
      indeterminate.remove(jobId)
      bytesDone.remove(jobId)
      bytesTotal.remove(jobId)
    }
    if (!claimed) return false
    cancelNotification(progressNotifIds.remove(jobId))
    if (outcome == OUTCOME_FAILED) Log.w(LOG_TAG, "attempt failed jobId=$jobId: $message")
    refresh()
    return true
  }

  /**
   * A publication is not successful just because MediaStore accepted an
   * insert. The caller needs the exact URI/name to report completion and to
   * remove only this copy later.
   */
  data class PublishResult(
    val success: Boolean,
    val uri: Uri? = null,
    val displayName: String = "",
    val error: String? = null,
  )

  private const val JOURNAL_DIR = "sinc_download_journal"

  private fun journal(context: Context): RecoveryJournal =
    RecoveryJournal(File(context.filesDir, JOURNAL_DIR))

  /**
   * Records a successful publication before the native promise resolves. If
   * the process dies while JS is persisting the completed row, the next launch
   * can reconcile the artifact instead of downloading and publishing it again.
   * The write is atomic and carries the attempt generation.
   */
  private fun writeJournal(
    context: Context,
    jobId: String,
    generation: Long,
    source: File,
    publication: PublishResult,
    mimeType: String,
    relativeDir: String? = null,
  ) {
    if (jobId.isBlank()) return
    val entry = RecoveryEntry(
      jobId = jobId,
      generation = generation,
      localUri = source.absolutePath,
      publishedName = publication.displayName,
      publishedUri = publication.uri?.toString(),
      mimeType = mimeType,
      createdAt = System.currentTimeMillis(),
      published = true,
      relativeDir = SincStorageFolders.relativeDir(relativeDir),
    )
    if (!journal(context).write(entry)) {
      Log.w(LOG_TAG, "could not write download journal for $jobId")
    }
  }

  /**
   * Records the prepared file BEFORE attempting publication. If MediaStore then
   * rejects it (or the process dies), the audio is still recoverable: the next
   * republish retries the copy instead of downloading the song again.
   */
  fun writePendingJournal(
    context: Context,
    jobId: String,
    generation: Long,
    source: File,
    displayName: String,
    mimeType: String,
    relativeDir: String? = null,
  ) {
    if (jobId.isBlank()) return
    val entry = RecoveryEntry(
      jobId = jobId,
      generation = generation,
      localUri = source.absolutePath,
      publishedName = displayName,
      publishedUri = null,
      mimeType = mimeType,
      createdAt = System.currentTimeMillis(),
      published = false,
      relativeDir = SincStorageFolders.relativeDir(relativeDir),
    )
    if (!journal(context).write(entry)) {
      Log.w(LOG_TAG, "could not write pending download journal for $jobId")
    }
  }

  /**
   * Retries publication of a prepared file after a failure, without any
   * transfer. Returns the published row, or null when there is nothing
   * recoverable.
   */
  fun republishJob(jobId: String): WritableMap? {
    val ctx = react ?: return null
    val store = journal(ctx)
    val entry = store.read(jobId) ?: return null
    if (entry.published) return null
    // A previous attempt may have inserted the row and died before rewriting
    // the journal. Never insert a duplicate: adopt the exact existing row.
    val existing = confirmedCopy(ctx, entry)
    if (existing != null) {
      store.ack(jobId, entry.generation)
      return Arguments.createMap().apply {
        putString("localUri", "file://${File(entry.localUri).absolutePath}")
        putString("publishedName", entry.publishedName)
        putString("publishedUri", existing.toString())
        entry.mimeType?.let { putString("mimeType", it) }
        putDouble("sizeBytes", File(entry.localUri).length().toDouble())
        putString("verificationStatus", "unverified")
        putString("verificationReason", "recovered existing publication")
      }
    }
    val source = File(entry.localUri)
    if (!source.isFile || source.length() == 0L) {
      // Nothing left to publish and no public copy: the recoverable artifact
      // is gone, so do not keep pretending it can be retried.
      store.ack(jobId, entry.generation)
      return null
    }
    val displayName = entry.publishedName?.takeIf { it.isNotBlank() } ?: source.name
    val mime = entry.mimeType ?: SincAudioContainer.detectFormat(source).mimeType ?: return null
    val publication = publishAudioFile(
      ctx,
      ctx.contentResolver,
      jobId,
      entry.generation,
      source,
      displayName,
      null,
      null,
      null,
      mime,
      entry.relativeDir,
    )
    if (!publication.success) {
      Log.w(LOG_TAG, "republish failed for $jobId: ${publication.error}")
      return null
    }
    return Arguments.createMap().apply {
      putString("localUri", "file://${source.absolutePath}")
      putString("publishedName", publication.displayName)
      publication.uri?.let { putString("publishedUri", it.toString()) }
      putString("mimeType", mime)
      putDouble("sizeBytes", source.length().toDouble())
      putString("verificationStatus", "unverified")
      putString("verificationReason", "republished from the downloaded file")
    }
  }

  /**
   * Returns a reconciled completion for [jobId], or null when there is no
   * journal entry / its artifacts are gone. A corrupt journal is left alone:
   * failing to read recovery metadata must never delete a valid published file.
   * The caller persists the row and then calls [ackJob].
   */
  fun recoverJob(jobId: String): WritableMap? {
    val ctx = react ?: return null
    val stored = journal(ctx).read(jobId) ?: return null
    // A pending entry means publication was not confirmed when the journal was
    // written. The process may still have died right after the MediaStore
    // insert, so verify the actual public row instead of assuming either way:
    // found -> a real completion, absent -> only republishJob can help.
    val entry =
      if (stored.published) {
        stored
      } else {
        val existing = confirmedCopy(ctx, stored) ?: return null
        stored.copy(published = true, publishedUri = existing.toString())
      }
    val source = File(entry.localUri)
    val sourceExists = source.isFile && source.length() > 0
    val publishedUri = entry.publishedUri
    // null means "could not check": keep the journal and assume the public row
    // may exist rather than discarding recovery metadata for a valid file.
    val publishedExists: Boolean? =
      publishedUri?.let {
        try {
          ctx.contentResolver
            .query(Uri.parse(it), arrayOf(MediaStore.MediaColumns._ID), null, null, null)
            ?.use { cursor -> cursor.count > 0 } ?: false
        } catch (_: Exception) {
          null
        }
      } ?: false
    val artifactUri = entry.artifactUri(
      publishedExists = publishedExists == true || (publishedExists == null && publishedUri != null)
    )
    if (artifactUri == null) {
      journal(ctx).ack(jobId, entry.generation)
      return null
    }
    return Arguments.createMap().apply {
      putString("localUri", artifactUri)
      putString("publishedName", entry.publishedName)
      putString("publishedUri", publishedUri)
      putString("mimeType", entry.mimeType)
      putDouble("sizeBytes", if (sourceExists) source.length().toDouble() else 0.0)
      putString("verificationStatus", "unverified")
      putString("verificationReason", "recovered from a completed native publication")
    }
  }

  fun ackJob(jobId: String, generation: Long? = null) {
    val ctx = react ?: return
    try {
      journal(ctx).ack(jobId, generation)
    } catch (_: Exception) {
      // Stale journal entries are harmless: recovery only runs for in-flight rows.
    }
  }

  /**
   * Finds the exact MediaStore row for a published name in Music/Sinc.
   * Used only to verify a publication whose journal was not rewritten;
   * the caller must have a concrete name from a previous insert.
   */
  fun findPublishedUri(context: Context, displayName: String?): Uri? {
    if (displayName.isNullOrBlank()) return null
    return publishedRows(context.contentResolver, displayName).firstOrNull()
  }

  /** The public copy of a prepared file. Another song can have the same name. */
  private fun confirmedCopy(context: Context, entry: RecoveryEntry): Uri? =
    findPublishedUri(context, entry.publishedName)?.takeIf {
      SincStoredCopies.compare(context, "file://${entry.localUri}", it) ==
        SincStoredCopies.IDENTICAL
    }

  /** Only files in Sinc's own folders are ours to delete. */
  private fun isInSincFolder(resolver: ContentResolver, uri: Uri): Boolean {
    if (uri.authority != MediaStore.AUTHORITY) return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return true
    val columns = arrayOf(MediaStore.MediaColumns.RELATIVE_PATH)
    val folder = resolver.query(uri, columns, null, null, null)
      ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: return false
    return SincStorageFolders.ALLOWED.any {
      SincStorageFolders.storedPath(it).equals(folder, ignoreCase = true)
    }
  }

  /** The newest file of that name in each folder of Sinc. */
  private fun publishedRows(resolver: ContentResolver, displayName: String): Sequence<Uri> {
    val scoped = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
    val folders: List<String?> = if (scoped) SincStorageFolders.ALLOWED else listOf(null)
    return folders.asSequence().mapNotNull { folder ->
      val collection =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) SincStorageFolders.collection(folder)
        else MediaStore.Files.getContentUri("external")
      val selection = StringBuilder("${MediaStore.MediaColumns.DISPLAY_NAME}=?")
      val args = mutableListOf(displayName)
      if (folder != null) {
        selection.append(" AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?")
        args.add(SincStorageFolders.storedPath(folder))
      }
      try {
        resolver.query(
          collection,
          arrayOf(MediaStore.MediaColumns._ID),
          selection.toString(),
          args.toTypedArray(),
          "${MediaStore.MediaColumns.DATE_ADDED} DESC",
        )?.use { cursor ->
          if (cursor.moveToFirst()) ContentUris.withAppendedId(collection, cursor.getLong(0))
          else null
        }
      } catch (_: Exception) {
        // Try the next folder.
        null
      }
    }
  }

  /** Removes the public copy recorded for a cancelled/abandoned attempt. */
  private fun cleanupJournalPublication(jobId: String, generation: Long) {
    val ctx = react ?: return
    try {
      val store = journal(ctx)
      val entry = store.read(jobId) ?: return
      // A newer retry may already have published under the same stable id.
      if (entry.generation != generation) return
      // Only a real publication may be removed. A pending entry's name was
      // never inserted, and deleting by name could remove an unrelated song.
      if (entry.published && (entry.publishedUri != null || entry.publishedName != null)) {
        removePublished(entry.publishedName, entry.publishedUri)
      }
      store.ack(jobId, generation)
    } catch (_: Exception) {
      // Never turn cleanup failure into a crash; the exact URI is retried on
      // the next remove/ack path when it is still known.
    }
  }

  /**
   * Publishes a finished audio file into the phone's public Music/Sinc folder
   * via MediaStore, tagged with track metadata so it shows up complete
   * (title, artist, album, artwork when embedded) in other music players.
   *
   * Returns a [PublishResult] only after the bytes were copied and the row was
   * made visible. A null insert, null output stream, short copy, or failed
   * pending update removes the half-written row and reports failure; callers
   * must not mark the download completed in that case.
   */
  fun publishAudioFile(
    context: Context,
    resolver: ContentResolver,
    jobId: String,
    generation: Long,
    source: File,
    displayName: String,
    title: String?,
    artist: String?,
    album: String?,
    mimeType: String? = null,
    relativeDir: String? = null,
  ): PublishResult {
    val requestedName = File(displayName).name.takeIf { it.isNotBlank() } ?: "song.mp3"
    val folder = SincStorageFolders.relativeDir(relativeDir)
    if (!source.isFile || source.length() == 0L) {
      val message = "source missing or empty: ${source.path}"
      Log.w(LOG_TAG, "publish refused: $message")
      return PublishResult(false, displayName = requestedName, error = message)
    }
    // The bytes are authoritative. A provider URL/header/extension can claim
    // audio/webm while the file is Ogg (or the reverse), and MediaProvider
    // validates the MIME against the display-name extension. Never publish a
    // caller-supplied MIME that contradicts the detected container.
    val detected = SincAudioContainer.detectFormat(source)
    val mime = detected.mimeType
      ?: return PublishResult(
        false,
        displayName = requestedName,
        error = "Unrecognized audio container; refusing to publish it as music",
      )
    val declaredMime = mimeType?.substringBefore(';')?.trim()
    if (!declaredMime.isNullOrBlank() && declaredMime != mime) {
      Log.w(LOG_TAG, "publish MIME corrected '$mimeType' -> '$mime' from file bytes")
    }
    val extension = detected.extension
    val safeName = if (
      extension != null &&
      requestedName.substringAfterLast('.', "").lowercase(Locale.ROOT) != extension
    ) {
      "${requestedName.substringBeforeLast('.', requestedName)}.$extension"
    } else {
      requestedName
    }
    try {
      val collection: Uri =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          SincStorageFolders.collection(folder)
        } else {
          MediaStore.Files.getContentUri("external")
        }
      val uniqueName = uniqueDisplayName(resolver, safeName)
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, uniqueName)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.SIZE, source.length())
        // Other collections do not know these; there the file's own tags count.
        if (folder == SincStorageFolders.DEFAULT) {
          if (!title.isNullOrBlank()) put(MediaStore.Audio.Media.TITLE, title)
          if (!artist.isNullOrBlank()) put(MediaStore.Audio.Media.ARTIST, artist)
          if (!album.isNullOrBlank()) put(MediaStore.Audio.Media.ALBUM, album)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          put(MediaStore.MediaColumns.RELATIVE_PATH, SincStorageFolders.path(folder))
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
      }
      val uri = resolver.insert(collection, values)
        ?: return PublishResult(false, displayName = uniqueName, error = "MediaStore insert returned null")
      try {
        var copied = 0L
        resolver.openOutputStream(uri)?.use { out ->
          source.inputStream().use { input ->
            copied = input.copyTo(out)
          }
        } ?: throw IOException("MediaStore output stream unavailable")
        if (copied != source.length()) {
          throw IOException("published $copied of ${source.length()} bytes")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val updated = resolver.update(
            uri,
            ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
            null,
            null,
          )
          if (updated <= 0) throw IOException("could not finalize MediaStore row")
        }
        val storedPath = resolver.query(
          uri,
          arrayOf(MediaStore.MediaColumns.DATA),
          null,
          null,
          null,
        )?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
        if (!storedPath.isNullOrBlank()) {
          // Belt and braces: some players grep the media-scanner broadcast
          // rather than watching MediaStore; the insert already indexed the
          // row, this just guarantees the scan notification as well.
          MediaScannerConnection.scanFile(context, arrayOf(storedPath), arrayOf(mime), null)
        }
        // Android may add a number when the name is taken. A backup finds the
        // song by its name later, so remember the one the file really has.
        val storedName = storedPath?.let { File(it).name }?.takeIf { it.isNotBlank() } ?: uniqueName
        val publication = PublishResult(true, uri, storedName)
        writeJournal(context, jobId, generation, source, publication, mime, folder)
        Log.d(LOG_TAG, "published '$uniqueName' ($mime, ${source.length()}B) -> $storedPath")
        return publication
      } catch (e: Exception) {
        Log.w(LOG_TAG, "publish copy failed for '$uniqueName': ${e.message}")
        try {
          resolver.delete(uri, null, null)
        } catch (_: Exception) {
          // Best effort; the original failure is still reported.
        }
        return PublishResult(false, displayName = uniqueName, error = e.message)
      }
    } catch (e: IllegalArgumentException) {
      // MediaProvider rejects MIME types its MimeTypeMap cannot describe
      // ("Unsupported MIME type audio/webm"). The file stays in app storage;
      // the caller gets an actionable message instead of a bare exception.
      Log.w(
        LOG_TAG,
        "publish rejected for '$safeName' ($mime) exception=${e.javaClass.simpleName}: ${e.message}",
      )
      return PublishResult(
        false,
        displayName = safeName,
        error = "Android rejected this audio container (${e.message}). " +
          "The file was kept in app storage.",
      )
    } catch (e: Exception) {
      Log.w(LOG_TAG, "publish failed for '$safeName': ${e.javaClass.simpleName}: ${e.message}")
      return PublishResult(false, displayName = safeName, error = e.message)
    }
  }

  /**
   * Runs a publication as a generation-aware transaction. Returns null when
   * [generation] no longer owns the job (before or after the MediaStore work);
   * a publication that became stale is removed by its exact URI/name.
   *
   * begin() takes the same per-job lock, so a newer attempt cannot be
   * installed in the middle of this transaction. end()/cancel() do not take
   * it, which is why the generation is checked again after publishing.
   */
  fun publishIfCurrent(
    jobId: String,
    generation: Long,
    publish: () -> PublishResult,
  ): PublishResult? =
    synchronized(finalizationLock(jobId)) {
      if (!ownership.isCurrent(jobId, generation)) return null
      val result = publish()
      if (!ownership.isCurrent(jobId, generation)) {
        if (result.success) {
          removePublished(result.displayName, result.uri?.toString())
          ackJob(jobId, generation)
        }
        return null
      }
      result
    }

  /** Never overwrite (or later delete) another track that happens to share a title. */
  private fun uniqueDisplayName(
    resolver: ContentResolver,
    requested: String,
  ): String {
    val dot = requested.lastIndexOf('.')
    val base = if (dot > 0) requested.substring(0, dot) else requested
    val ext = if (dot > 0) requested.substring(dot) else ""
    var candidate = requested
    var suffix = 2
    while (publishedRows(resolver, candidate).any()) {
      candidate = "$base ($suffix)$ext"
      suffix += 1
      if (suffix > 100) return "$base (${System.currentTimeMillis()})$ext"
    }
    return candidate
  }

  /**
   * Deletes a previously published Music/Sinc (or legacy Downloads/Sinc)
   * MediaStore copy. When [publishedUri] is known it deletes exactly that row,
   * so two songs with the same title cannot remove each other. The name-based
   * fallback is only for legacy records that predate URI tracking.
   */
  fun removePublished(displayName: String?, publishedUri: String? = null) {
    val ctx = react ?: return
    val resolver = ctx.contentResolver
    if (!publishedUri.isNullOrBlank()) {
      try {
        val uri = Uri.parse(publishedUri)
        if (uri.scheme == ContentResolver.SCHEME_CONTENT) {
          if (isInSincFolder(resolver, uri)) resolver.delete(uri, null, null)
          return
        }
      } catch (_: Exception) {
        // A known file that cannot be deleted; a name could match another one.
        return
      }
    }
    if (displayName.isNullOrBlank()) return
    // Such a record has no URI. Delete at most ONE file, never every song of
    // that name.
    try {
      publishedRows(resolver, displayName).firstOrNull()?.let { resolver.delete(it, null, null) }
    } catch (_: Exception) {
      // Cleanup is best-effort.
    }
  }

  /** Last post-transfer stage reported for a job (diagnostics only). */
  fun stageOf(jobId: String): String? = stages[jobId]

  fun isPaused(jobId: String): Boolean = paused.containsKey(jobId)

  fun isActive(jobId: String): Boolean = active.containsKey(jobId) || paused.containsKey(jobId)

  /** A paused job needs no service: nothing happens until someone resumes it. */
  fun needsService(): Boolean =
    active.isNotEmpty() || resuming.isNotEmpty() || (queueLeft > 0 && !queueIsOffline())

  private fun postAction(jobId: String, action: String) {
    emit(
      "SincDownloadAction",
      Arguments.createMap().apply {
        putString("jobId", jobId)
        putString("action", action)
      },
    )
  }

  fun emitYtProgress(
    jobId: String,
    percent: Int?,
    speedText: String? = null,
    bytesDownloaded: Long? = null,
    bytesTotal: Long? = null,
    indeterminate: Boolean = percent == null,
  ) {
    emit(
      "SincYtProgress",
      Arguments.createMap().apply {
        putString("jobId", jobId)
        if (percent != null) putDouble("percent", percent.toDouble())
        putBoolean("indeterminate", indeterminate)
        if (!speedText.isNullOrBlank()) putString("speed", speedText)
        if (bytesDownloaded != null) putDouble("bytesDownloaded", bytesDownloaded.toDouble())
        if (bytesTotal != null && bytesTotal > 0L) putDouble("bytesTotal", bytesTotal.toDouble())
      },
    )
  }

  /** Signals the JS store that an engine transfer began, before the first %
   * line arrives, so the download row flips from "resolving" to a ticking
   * progress bar right at `download start` instead of after up to several
   * buffered seconds of stderr output. */
  fun postTransferStarted(jobId: String) {
    stages.remove(jobId)
    postAction(jobId, "transfer")
  }

  /**
   * Reports real post-transfer work so JS and the notification can say
   * "Processing audio…", "Writing tags…" or "Verifying audio…" instead of a
   * frozen / misleading 100% download bar.
   */
  fun postStage(jobId: String, stage: String) {
    if (!active.containsKey(jobId)) return
    if (stage !in setOf("processing", "tagging", "converting", "validating", "publishing")) return
    stages[jobId] = stage
    emit(
      "SincDownloadStage",
      Arguments.createMap().apply {
        putString("jobId", jobId)
        putString("stage", stage)
      },
    )
    refresh()
  }

  private val mainHandler = Handler(Looper.getMainLooper())

  private fun emit(name: String, payload: WritableMap) {
    // Callers include yt-dlp stderr-reader threads — the RN emitter must run
    // on the main thread. The emitter dies with the Catalyst instance during
    // teardown; RuntimeException there is "nothing to emit to", not a crash.
    val target = react ?: return
    val send = {
      try {
        target
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          ?.emit(name, payload)
      } catch (_: RuntimeException) {
        // Context already torn down.
      }
    }
    if (Looper.myLooper() == Looper.getMainLooper()) {
      send()
    } else {
      mainHandler.post { send() }
    }
  }

  private fun ensureServiceRunning() {
    val ctx = react ?: return
    val intent = Intent(ctx, SincDownloadService::class.java)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ctx.startForegroundService(intent)
      } else {
        ctx.startService(intent)
      }
      serviceRequested = true
    } catch (e: Exception) {
      // Android 12+ denies foreground-service starts while the app is in the
      // background (and Samsung battery management pauses them more eagerly).
      // That must NOT kill the transfer: yt-dlp keeps running while Sinc is
      // open; it simply isn't protected from process death until a later
      // service start succeeds.
      Log.w(
        "SincDownloads",
        "foreground service denied (${e.message}); download runs without background protection"
      )
    }
  }

  /**
   * What the app still has to do, told by its download list. [left] counts the
   * songs that are neither finished nor paused by the user; [state] says why
   * none may run, and [waiting] which of them wait for a connection.
   */
  @Synchronized
  fun setQueue(left: Int, state: String, waiting: Set<String>) {
    val stoodStill = queueLeft <= 0 || queueIsOffline()
    queueLeft = left
    queueState = state
    queueWaiting = waiting
    resuming.removeAll(waiting)
    // Finding a song takes a while too, and the app may be left meanwhile.
    if (stoodStill && left > 0 && !queueIsOffline()) ensureServiceRunning()
    refresh()
  }

  private fun queueIsOffline() = queueState == QUEUE_OFFLINE || queueState == QUEUE_WIFI

  private val giveUpWaiting = Runnable {
    if (active.isEmpty()) {
      stopService()
      // A paused card gets its Resume button back once the service is gone.
      if (resuming.isNotEmpty()) mainHandler.postDelayed(plannedRefresh, 1_000)
      resuming.clear()
    }
  }

  /** No transfer runs. The next one is protected only if the service is still there. */
  private fun settleService(ctx: Context) {
    mainHandler.removeCallbacks(giveUpWaiting)
    if (queueLeft == 0 && resuming.isEmpty()) {
      stopService()
      return
    }
    if (!SincDownloadService.isRunning()) {
      if (!serviceRequested) showWaiting(ctx)
      return
    }
    cancelNotification(WAITING_ID)
    postCard(ctx, NOTIF_ID, waitingText()) { buildWaiting(ctx, ongoing = true) }
    val patience = when {
      resuming.isNotEmpty() -> 30_000L
      queueLeft < 0 || queueIsOffline() -> 10_000L
      // The longest pause between two tries, and time to look a song up.
      else -> 200_000L
    }
    mainHandler.postDelayed(giveUpWaiting, patience)
  }

  fun serviceStarted() {
    serviceRequested = false
  }

  private fun stopService() {
    val ctx = react ?: return
    SincDownloadService.stop()
    cancelNotification(NOTIF_ID)
    showWaiting(ctx)
  }

  /** The songs that wait without a service, or no card when there are none. */
  private fun showWaiting(ctx: Context) {
    if (queueLeft > 0 && SincUpdateAlerts.downloadsWanted(ctx)) {
      val text = waitingText(stopped = true)
      postCard(ctx, WAITING_ID, text) { buildWaiting(ctx, ongoing = false, text = text) }
    } else {
      cancelNotification(WAITING_ID)
    }
  }

  // ---------------------------------------------------------------------
  // Notifications
  //
  // - NOTIF_ID, bound to SincDownloadService, is the card of the first running
  //   job, or says what the service waits for. Android requires this one.
  // - Other running jobs, and paused ones, have a card of their own (95000+).
  // - WAITING_ID counts the songs left when nothing runs and no service does.
  // - Results come from the app, one for each song or each batch of songs.
  // ---------------------------------------------------------------------

  private data class JobView(
    val jobId: String,
    val title: String,
    val artist: String?,
    val artworkUrl: String?,
    val order: Long,
    val pct: Int,
    val paused: Boolean,
    val indeterminate: Boolean,
    val stage: String?,
    val doneBytes: Long,
    val totalBytes: Long,
  )

  private fun orderedJobs(): List<JobView> =
    (active.keys + paused.keys).distinct().mapNotNull { id ->
      val job = active[id] ?: paused[id] ?: return@mapNotNull null
      JobView(
        jobId = id,
        title = job.title,
        artist = job.artist,
        artworkUrl = job.artworkUrl,
        order = job.order,
        pct = progress[id] ?: 0,
        paused = paused.containsKey(id),
        indeterminate = indeterminate.contains(id),
        stage = stages[id],
        doneBytes = bytesDone[id] ?: 0L,
        totalBytes = bytesTotal[id] ?: 0L,
      )
    }.sortedBy { it.order }

  fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.createNotificationChannel(
        NotificationChannel(
          CHANNEL_ID,
          "Downloads",
          NotificationManager.IMPORTANCE_LOW,
        ).apply { description = "Progress for active Sinc downloads" }
      )
      nm.createNotificationChannel(
        NotificationChannel(
          RESULTS_CHANNEL_ID,
          "Download results",
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = "Finished and failed Sinc downloads"
          setShowBadge(false)
        }
      )
    }
  }

  /** The foreground notification the service is bound to (works before RN is up). */
  fun buildNotification(context: Context): Notification =
    orderedJobs().firstOrNull { !it.paused }?.let { buildProgress(context, it) }
      ?: buildWaiting(context, ongoing = true)

  /** Android drops updates of an app that sends more than about five a second. */
  private fun refreshProgress() {
    val pause = maxOf(1_000L, active.size * 250L)
    val wait = refreshedAt + pause - SystemClock.elapsedRealtime()
    if (wait <= 0) refresh()
    else if (refreshPlanned.compareAndSet(false, true)) mainHandler.postDelayed(plannedRefresh, wait)
  }

  private val plannedRefresh = Runnable { refresh() }

  @Synchronized
  fun refresh() {
    val ctx = react ?: return
    refreshPlanned.set(false)
    mainHandler.removeCallbacks(plannedRefresh)
    refreshedAt = SystemClock.elapsedRealtime()
    val jobs = orderedJobs()
    val primaryId = jobs.firstOrNull { !it.paused }?.jobId
    val live = jobs.mapTo(HashSet()) { it.jobId }
    // Cancel cards whose job vanished without an end() (defensive; end/cancel
    // normally remove their own card).
    for ((jobId, id) in progressNotifIds.toMap()) {
      if (jobId !in live) {
        cancelNotification(id)
        progressNotifIds.remove(jobId)
      }
    }
    val showOthers = SincUpdateAlerts.downloadsWanted(ctx)
    jobs.forEach { job ->
      if (job.jobId == primaryId) {
        // The primary job owns the stable foreground id. If it was secondary
        // before (the previous primary ended), drop its second card first.
        cancelNotification(progressNotifIds.remove(job.jobId))
        postCard(ctx, NOTIF_ID, wording(job)) { buildProgress(ctx, job) }
      } else if (showOthers && !(job.paused && job.jobId in queueWaiting)) {
        val id =
          progressNotifIds.computeIfAbsent(job.jobId) { nextProgressNotifId.getAndIncrement() }
        postCard(ctx, id, wording(job)) { buildProgress(ctx, job) }
      } else {
        cancelNotification(progressNotifIds.remove(job.jobId))
      }
    }
    persistProgressIds()
    if (primaryId == null) {
      settleService(ctx)
    } else {
      mainHandler.removeCallbacks(giveUpWaiting)
      cancelNotification(WAITING_ID)
    }
  }

  private fun postCard(ctx: Context, id: Int, wording: String, build: () -> Notification) {
    if (shownCards.put(id, wording) == wording) return
    notifySafe(ctx, id, build())
  }

  /** Everything a card shows, to notice when it changed. */
  private fun wording(job: JobView): String =
    listOf(
      job.jobId,
      job.title,
      progressText(job),
      job.pct,
      job.paused,
      job.artworkUrl?.let { artworkCache.containsKey(it) },
    ).joinToString("|")

  private fun notifySafe(ctx: Context, id: Int, notification: Notification) {
    try {
      NotificationManagerCompat.from(ctx).notify(id, notification)
    } catch (_: SecurityException) {
      // POST_NOTIFICATIONS denied: the transfer still runs in the foreground.
    }
  }

  private fun cancelNotification(id: Int?) {
    val ctx = react ?: return
    if (id == null) return
    shownCards.remove(id)
    try {
      NotificationManagerCompat.from(ctx).cancel(id)
    } catch (_: SecurityException) {
    }
  }

  /**
   * How a download, or a batch of them, really ended. [key] is the job id of a
   * single song, so that another try takes this card away.
   */
  fun showResult(
    ctx: Context,
    key: String,
    title: String,
    text: String,
    artist: String?,
    artworkUrl: String?,
  ) {
    ensureChannel(ctx)
    val notification = NotificationCompat.Builder(ctx, RESULTS_CHANNEL_ID)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setSubText(artist)
      .setLargeIcon(artworkUrl?.let { artworkCache[it.trim()] })
      .setSmallIcon(R.drawable.ic_sinc_notification)
      .setContentIntent(openDownloadsIntent(ctx))
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()
    try {
      NotificationManagerCompat.from(ctx).notify(RESULT_TAG + key, RESULT_ID, notification)
    } catch (_: SecurityException) {
      // Notifications are off; the app shows the result as well.
    }
  }

  private fun cancelResult(jobId: String) {
    val ctx = react ?: return
    NotificationManagerCompat.from(ctx).cancel(RESULT_TAG + jobId, RESULT_ID)
  }

  private fun buildProgress(context: Context, job: JobView): Notification {
    ensureChannel(context)
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setContentTitle(job.title)
      .setContentText(progressText(job))
      .setSubText(job.artist)
      .setLargeIcon(job.artworkUrl?.let { artworkCache[it] })
      .setSmallIcon(R.drawable.ic_sinc_notification)
      .setContentIntent(openDownloadsIntent(context))
      .setOngoing(!job.paused)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setPriority(NotificationCompat.PRIORITY_LOW)
    if (!job.paused) {
      builder.setProgress(100, job.pct, job.indeterminate || job.stage != null)
    }
    addActions(builder, context, job)
    return builder.build()
  }

  /** No transfer runs right now: how many songs are left, and why they wait. */
  private fun buildWaiting(
    context: Context,
    ongoing: Boolean,
    text: String = waitingText(),
  ): Notification {
    ensureChannel(context)
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setContentTitle("Sinc downloads")
      .setContentText(text)
      .setSmallIcon(R.drawable.ic_sinc_notification)
      .setContentIntent(openDownloadsIntent(context))
      .setOngoing(ongoing)
      .setAutoCancel(!ongoing)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setPriority(NotificationCompat.PRIORITY_LOW)
    if (ongoing && !queueIsOffline()) builder.setProgress(0, 0, true)
    return builder.build()
  }

  private fun waitingText(stopped: Boolean = false): String =
    downloadsLeftText(queueLeft, queueState, stopped)

  /** A button was pressed on a card whose download ended together with the app. */
  fun askToOpen(context: Context, notificationId: Int) {
    if (react != null) {
      // Sinc is still there: the download just ended by itself.
      refresh()
      return
    }
    val manager = NotificationManagerCompat.from(context)
    manager.cancel(notificationId)
    try {
      manager.notify(
        WAITING_ID,
        buildWaiting(context, ongoing = false, text = "Open Sinc to continue this download"),
      )
    } catch (_: SecurityException) {
      // The card had vanished already.
    }
  }

  private fun progressText(job: JobView): String {
    val stageText = when (job.stage) {
      "processing" -> "Processing audio…"
      "tagging" -> "Writing tags…"
      "converting" -> "Converting audio…"
      "validating" -> "Verifying audio…"
      "publishing" -> "Saving to Music…"
      else -> null
    }
    val size = sizeText(job.doneBytes, job.totalBytes)
    return when {
      resuming.contains(job.jobId) -> "Starting again…"
      job.paused -> "Paused"
      stageText != null -> stageText
      job.indeterminate || (job.pct <= 0 && job.totalBytes <= 0L) ->
        if (job.doneBytes > 0) "Downloading · ${formatBytes(job.doneBytes)}" else "Downloading…"
      else -> buildString {
        append("Downloading · ${job.pct}%")
        if (size.isNotEmpty()) {
          append(" · ")
          append(size)
        }
      }
    }
  }

  private fun sizeText(done: Long, total: Long): String =
    if (done > 0 && total > 0) "${formatBytes(done)} of ${formatBytes(total)}"
    else if (done > 0) formatBytes(done)
    else ""

  private fun formatBytes(bytes: Long): String {
    if (bytes <= 0) return ""
    if (bytes < 1024) return "$bytes B"
    val kb = bytes / 1024.0
    if (kb < 1024) return String.format(Locale.US, "%.0f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024) return String.format(Locale.US, "%.1f MB", mb)
    return String.format(Locale.US, "%.2f GB", mb / 1024.0)
  }

  private fun addActions(builder: NotificationCompat.Builder, context: Context, job: JobView) {
    val jobId = job.jobId
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val action = { action: String, label: String ->
      NotificationCompat.Action.Builder(
        0,
        label,
        PendingIntent.getBroadcast(
          context,
          // The request code must be unique per (job, action): keying only on
          // the action overwrote Pause/Cancel across concurrent downloads, so
          // tapping a button could hit the wrong transfer.
          "$jobId:$action".hashCode(),
          Intent(context, DownloadActionReceiver::class.java)
            .setAction(action)
            .putExtra(EXTRA_JOB, jobId)
            .putExtra(EXTRA_NOTIFICATION, progressNotifIds[jobId] ?: NOTIF_ID),
          flags,
        ),
      ).build()
    }
    if (job.paused) {
      if (!resuming.contains(jobId)) builder.addAction(action(ACTION_RESUME, "Resume"))
    } else {
      builder.addAction(action(ACTION_PAUSE, "Pause"))
    }
    builder.addAction(action(ACTION_CANCEL, "Cancel"))
  }

  /** Opens the in-app Downloads screen (deep link mirrors the playback actions). */
  private fun openDownloadsIntent(ctx: Context): PendingIntent =
    PendingIntent.getActivity(
      ctx,
      5,
      Intent(ctx, MainActivity::class.java).apply {
        action = Intent.ACTION_VIEW
        data = Uri.parse("sinc://downloads")
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

  private fun loadArtwork(url: String?) {
    val clean = url?.trim()?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
      ?: return
    if (artworkCache.containsKey(clean) || artworkFailed.contains(clean)) return
    if (!artworkLoading.add(clean)) return
    artworkExecutor.execute {
      try {
        val bitmap = fetchArtwork(clean)
        if (bitmap != null) {
          if (artworkCache.size >= 64) artworkCache.clear()
          artworkCache[clean] = bitmap
          refresh()
        } else {
          artworkFailed.add(clean)
        }
      } catch (_: Exception) {
        artworkFailed.add(clean)
      } finally {
        artworkLoading.remove(clean)
      }
    }
  }

  private fun fetchArtwork(url: String): Bitmap? {
    val connection = (URL(url).openConnection() as? HttpURLConnection) ?: return null
    connection.connectTimeout = 8_000
    connection.readTimeout = 8_000
    connection.instanceFollowRedirects = true
    return try {
      if (connection.responseCode !in 200..299) return null
      val bytes = connection.inputStream.use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        var total = 0
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          total += read
          if (total > 6 * 1024 * 1024) return null
          out.write(buffer, 0, read)
        }
        out.toByteArray()
      }
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      var sample = 1
      while (bounds.outWidth / sample > 512 || bounds.outHeight / sample > 512) sample *= 2
      BitmapFactory.decodeByteArray(
        bytes,
        0,
        bytes.size,
        BitmapFactory.Options().apply { inSampleSize = sample },
      )
    } catch (_: Exception) {
      null
    } finally {
      connection.disconnect()
    }
  }

  const val ACTION_CANCEL = "com.sinc.app.DL_CANCEL"
  const val ACTION_PAUSE = "com.sinc.app.DL_PAUSE"
  const val ACTION_RESUME = "com.sinc.app.DL_RESUME"
  const val EXTRA_JOB = "extra_job"
  const val EXTRA_NOTIFICATION = "extra_notification"
}
