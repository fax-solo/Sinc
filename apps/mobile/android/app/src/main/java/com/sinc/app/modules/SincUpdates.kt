package com.sinc.app.modules

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.sinc.app.MainActivity
import com.sinc.app.R
import java.io.File
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

/**
 * The one running update download. It belongs to the process and not to a
 * screen, so moving through the app or closing it does not touch it;
 * [SincUpdateService] keeps the process alive meanwhile.
 */
internal object SincUpdates {
  const val NOTIFICATION_ID = 4012
  private const val READY_NOTIFICATION_ID = 4013
  private const val CHANNEL_ID = "sinc_update_download"
  private const val READY_CHANNEL_ID = "sinc_updates"
  private const val LOG_TAG = "SincUpdate"

  private class Job(val release: SincRelease) {
    lateinit var download: SincUpdateDownload
    lateinit var thread: Thread
    val callbacks = mutableListOf<(Result<File>) -> Unit>()
    @Volatile var phase = "downloading"
    @Volatile var bytes = 0L
    @Volatile var total = -1L
  }

  private var job: Job? = null
  private val main = Handler(Looper.getMainLooper())

  /** The React side that wants to hear about progress, if one is alive. */
  @Volatile var listener: ((phase: String, bytes: Long, total: Long) -> Unit)? = null

  private val client by lazy {
    OkHttpClient.Builder()
      .connectTimeout(20, TimeUnit.SECONDS)
      // A connection that died while the phone slept is noticed and replaced.
      .readTimeout(30, TimeUnit.SECONDS)
      .build()
  }

  fun dir(context: Context) = File(context.cacheDir, "updates").apply { mkdirs() }

  @Synchronized
  fun isRunning() = job != null

  /** Starts, continues or joins the download of [release]. */
  @Synchronized
  fun start(context: Context, release: SincRelease, callback: ((Result<File>) -> Unit)? = null) {
    val app = context.applicationContext
    val running = job
    if (running?.release?.sha256 == release.sha256) {
      callback?.let { running.callbacks.add(it) }
      listener?.invoke(running.phase, running.bytes, running.total)
      return
    }
    running?.download?.stop()

    val next = Job(release)
    callback?.let { next.callbacks.add(it) }
    val dir = dir(app)
    var toldAt = 0L
    var shownAt = 0L
    next.download = SincUpdateDownload(client, release, dir) { phase, bytes, total ->
      val changed = phase != next.phase
      next.phase = phase
      next.bytes = bytes
      if (total > 0) next.total = total
      val now = System.currentTimeMillis()
      if (changed || now - toldAt >= 200) {
        toldAt = now
        listener?.invoke(phase, bytes, next.total)
      }
      if (changed || now - shownAt >= 1_000) {
        shownAt = now
        synchronized(this) {
          if (job === next) show(app, NOTIFICATION_ID, progressNotification(app))
        }
      }
    }
    next.thread = Thread({
      running?.thread?.join()
      val result = runCatching {
        // Only one version is ever wanted: its files stay, all others go.
        val mine = setOf(
          SincUpdateDownload.apkFile(dir, release).name,
          SincUpdateDownload.partFile(dir, release).name,
        )
        dir.listFiles()?.filter { it.name !in mine }?.forEach { it.delete() }
        next.download.run()
      }
      finish(app, next, result)
    }, "sinc-update")
    job = next
    next.thread.start()
    SincUpdateService.start(app, release)
  }

  private fun finish(app: Context, finished: Job, result: Result<File>) {
    result.exceptionOrNull()?.let { Log.w(LOG_TAG, "Update download ended: ${it.message}") }
    val callbacks = synchronized(this) {
      // Replaced by a newer version: that one owns the service now.
      if (job === finished) {
        job = null
        main.post { if (!isRunning()) SincUpdateService.stop() }
      }
      finished.callbacks.toList()
    }
    result.getOrNull()?.let { file -> if (!isOnScreen()) showReady(app, finished.release, file) }
    callbacks.forEach { it(result) }
  }

  /** Stops the download for good and frees its storage. */
  fun cancel(context: Context) {
    val app = context.applicationContext
    val stopping = synchronized(this) { job } ?: return
    stopping.download.stop()
    Thread {
      stopping.thread.join()
      synchronized(this) {
        // Asked for again in the meantime: then its part is in use.
        if (job?.release?.sha256 != stopping.release.sha256) {
          SincUpdateDownload.partFile(dir(app), stopping.release).delete()
        }
      }
    }.start()
  }

  /** With the update service alive the process always counts as important; only 100 is visible. */
  fun isOnScreen(): Boolean {
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  fun installIntent(context: Context, apk: File): Intent {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
    return Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      clipData = ClipData.newRawUri("Sinc update", uri)
    }
  }

  fun hideReady(context: Context) =
    NotificationManagerCompat.from(context).cancel(READY_NOTIFICATION_ID)

  @Synchronized
  fun progressNotification(context: Context): Notification {
    channel(context, CHANNEL_ID, "Update download", NotificationManager.IMPORTANCE_LOW)
    val current = job
    val percent = current?.takeIf { it.total > 0 }?.let { (it.bytes * 100 / it.total).toInt() }
    val text = when (current?.phase) {
      "waiting" -> "Waiting for internet. What you have is saved."
      "verifying" -> "Checking the update…"
      else -> percent?.let { "$it%" } ?: "Starting…"
    }
    val open = PendingIntent.getActivity(
      context,
      4012,
      Intent(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val cancel = PendingIntent.getService(
      context,
      4012,
      Intent(context, SincUpdateService::class.java).setAction(SincUpdateService.ACTION_CANCEL),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_sinc_notification)
      .setContentTitle("Downloading Sinc ${current?.release?.version ?: "update"}")
      .setContentText(text)
      .setContentIntent(open)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setProgress(100, percent ?: 0, percent == null)
      .addAction(0, "Cancel", cancel)
      .build()
  }

  private fun showReady(context: Context, release: SincRelease, apk: File) {
    try {
      channel(context, READY_CHANNEL_ID, "Sinc updates", NotificationManager.IMPORTANCE_DEFAULT)
      val install = PendingIntent.getActivity(
        context,
        READY_NOTIFICATION_ID,
        installIntent(context, apk),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      show(
        context,
        READY_NOTIFICATION_ID,
        NotificationCompat.Builder(context, READY_CHANNEL_ID)
          .setSmallIcon(R.drawable.ic_sinc_notification)
          .setContentTitle("Sinc ${release.version} is ready")
          .setContentText("Tap to install. Your music stays.")
          .setContentIntent(install)
          .setAutoCancel(true)
          .build(),
      )
    } catch (e: Exception) {
      Log.w(LOG_TAG, "Could not announce the update: ${e.message}")
    }
  }

  private fun channel(context: Context, id: String, name: String, importance: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    context.getSystemService(NotificationManager::class.java)
      .createNotificationChannel(NotificationChannel(id, name, importance))
  }

  private fun show(context: Context, id: Int, notification: Notification) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) !=
      android.content.pm.PackageManager.PERMISSION_GRANTED
    ) return
    try {
      NotificationManagerCompat.from(context).notify(id, notification)
    } catch (_: SecurityException) {
      // Notifications were switched off a moment ago.
    }
  }
}
