package com.sinc.app.modules

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.IBinder
import android.os.PowerManager

/**
 * Foreground service that keeps download transfers alive while the app is
 * backgrounded. It owns no work of its own: [SincDownloads] starts it on the
 * first job, feeds it progress, and stops it once every job has finished.
 *
 * Besides the FGS priority, a partial wake lock is held for the service's
 * lifetime: the data-sync FGS keeps the process alive, but without a CPU lock
 * the device can still deep-sleep in the middle of a long yt-dlp/ffmpeg run.
 */
class SincDownloadService : Service() {

  private var wakeLock: PowerManager.WakeLock? = null
  private var newestStart = 0

  override fun onBind(intent: Intent?): IBinder? = null

  @SuppressLint("WakelockTimeout")
  override fun onCreate() {
    super.onCreate()
    instance = this
    val ctx = applicationContext
    SincDownloads.ensureChannel(ctx)
    acquireWakeLock(ctx)
    startForeground(SincDownloads.NOTIF_ID, SincDownloads.buildNotification(ctx))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    newestStart = startId
    SincDownloads.serviceStarted()
    val ctx = applicationContext
    SincDownloads.ensureChannel(ctx)
    startForeground(SincDownloads.NOTIF_ID, SincDownloads.buildNotification(ctx))
    if (!SincDownloads.needsService()) {
      // Not when another start is on its way: that one must be answered too.
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    SincDownloads.refresh()
    return START_STICKY
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    releaseWakeLock()
    try {
      getSystemService(NotificationManager::class.java).cancel(SincDownloads.NOTIF_ID)
    } catch (_: Exception) {
      // Notification already gone.
    }
    super.onDestroy()
  }

  private fun acquireWakeLock(ctx: android.content.Context) {
    if (wakeLock?.isHeld == true) return
    try {
      val power = ctx.getSystemService(POWER_SERVICE) as PowerManager
      wakeLock = power
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sinc:downloads")
        .apply {
          setReferenceCounted(false)
          acquire()
        }
    } catch (_: Exception) {
      // Denied/absent PowerManager must not take the transfer down.
    }
  }

  private fun releaseWakeLock() {
    try {
      wakeLock?.let { if (it.isHeld) it.release() }
    } catch (_: Exception) {
    }
    wakeLock = null
  }

  companion object {
    @Volatile private var instance: SincDownloadService? = null

    fun isRunning() = instance != null

    /**
     * Only up to the newest start Android delivered: ending a service that was
     * just asked to start would crash the app. That start sees for itself
     * whether anything is left to do.
     */
    fun stop() {
      instance?.let { it.stopSelfResult(it.newestStart) }
    }
  }
}
