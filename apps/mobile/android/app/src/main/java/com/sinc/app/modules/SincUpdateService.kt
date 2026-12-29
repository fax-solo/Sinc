package com.sinc.app.modules

import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Keeps the process and the processor awake while [SincUpdates] downloads.
 * When Android ends the process anyway, it starts this service again with the
 * same release, and the download goes on from its saved part.
 */
class SincUpdateService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  @SuppressLint("WakelockTimeout")
  override fun onCreate() {
    super.onCreate()
    instance = this
    try {
      wakeLock = (getSystemService(POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Sinc:update")
        .apply {
          setReferenceCounted(false)
          acquire()
        }
    } catch (e: Exception) {
      Log.w(LOG_TAG, "No wake lock for the update: ${e.message}")
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_CANCEL) {
      SincUpdates.cancel(this)
      if (!SincUpdates.isRunning()) stopSelf()
      return START_NOT_STICKY
    }
    try {
      startForeground(SincUpdates.NOTIFICATION_ID, SincUpdates.progressNotification(this))
    } catch (e: Exception) {
      // Newer Android versions may refuse this after a restart in the
      // background. The saved part waits for the next time Sinc is opened.
      Log.w(LOG_TAG, "Update service was not allowed: ${e.message}")
      stopSelf()
      return START_NOT_STICKY
    }
    if (flags and START_FLAG_REDELIVERY != 0) {
      releaseOf(intent)?.let { SincUpdates.start(this, it) }
    }
    if (!SincUpdates.isRunning()) stopSelf()
    return START_REDELIVER_INTENT
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    wakeLock?.let { if (it.isHeld) it.release() }
    NotificationManagerCompat.from(this).cancel(SincUpdates.NOTIFICATION_ID)
    super.onDestroy()
  }

  companion object {
    const val ACTION_CANCEL = "com.sinc.app.UPDATE_CANCEL"
    private const val LOG_TAG = "SincUpdate"
    private var instance: SincUpdateService? = null

    internal fun start(context: Context, release: SincRelease) {
      // Also when it already runs: a restart must know the newest release.
      val intent = Intent(context, SincUpdateService::class.java)
        .putExtra("url", release.url)
        .putExtra("sha256", release.sha256)
        .putExtra("version", release.version)
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Exception) {
        // Refused in the background: the download still runs while it can.
        Log.w(LOG_TAG, "Update runs without protection: ${e.message}")
      }
    }

    /** Main thread. A service still on its way up sees by itself that nothing runs. */
    fun stop() {
      instance?.stopSelf()
    }

    private fun releaseOf(intent: Intent?): SincRelease? {
      return SincRelease(
        intent?.getStringExtra("url") ?: return null,
        intent.getStringExtra("sha256") ?: return null,
        intent.getStringExtra("version") ?: return null,
      )
    }
  }
}
