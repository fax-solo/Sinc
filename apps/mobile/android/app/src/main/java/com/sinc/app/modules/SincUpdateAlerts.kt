package com.sinc.app.modules

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.sinc.app.MainActivity
import com.sinc.app.R
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * Says once per release that a new Sinc is out. The app itself looks when it is
 * open; [SincUpdateCheckService] looks about once a day when it is not. Both
 * end up here, so nobody hears about the same version twice.
 */
internal object SincUpdateAlerts {
  private const val LOG_TAG = "SincUpdateAlerts"
  private const val CHANNEL_ID = "sinc_updates"
  private const val NOTIFICATION_ID = 4011
  private const val JOB_ID = 4011
  private const val PREFS = "sinc_notifications"
  private const val KEY_VERSION = "version"
  private const val KEY_FEED = "feed"
  private const val KEY_UPDATES = "updates"
  private const val KEY_DOWNLOADS = "downloads"
  private const val KEY_ANNOUNCED = "announced"
  private val CHECK_EVERY_MS = TimeUnit.DAYS.toMillis(1)
  private val APK_NAME = Regex("""^sinc-(\d+\.\d+\.\d+)-\d+\.apk$""", RegexOption.IGNORE_CASE)

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** What the user chose in the app, kept for when the app is not running. */
  @Synchronized
  fun configure(
    context: Context,
    version: String,
    feed: String,
    updates: Boolean,
    downloads: Boolean,
  ) {
    prefs(context).edit()
      .putString(KEY_VERSION, version)
      .putString(KEY_FEED, feed)
      .putBoolean(KEY_UPDATES, updates)
      .putBoolean(KEY_DOWNLOADS, downloads)
      .apply()
    val announced = prefs(context).getString(KEY_ANNOUNCED, null)
    // Installed in the meantime, or no longer wanted.
    if (!updates || announced == null || !isOlder(version, announced)) {
      NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
    }
    schedule(context, updates)
  }

  fun downloadsWanted(context: Context) = prefs(context).getBoolean(KEY_DOWNLOADS, true)

  private fun schedule(context: Context, wanted: Boolean) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    if (!wanted) {
      scheduler.cancel(JOB_ID)
      return
    }
    // Scheduling it again would start the day over each time Sinc is opened.
    if (scheduler.allPendingJobs.any { it.id == JOB_ID }) return
    try {
      scheduler.schedule(
        JobInfo.Builder(JOB_ID, ComponentName(context, SincUpdateCheckService::class.java))
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .setPeriodic(CHECK_EVERY_MS)
          .setPersisted(true)
          .build()
      )
    } catch (e: Exception) {
      Log.w(LOG_TAG, "No daily update check: ${e.message}")
    }
  }

  /** Asks GitHub for the newest release. Blocking; offline simply waits for tomorrow. */
  fun check(context: Context) {
    val saved = prefs(context)
    if (!saved.getBoolean(KEY_UPDATES, true)) return
    val feed = saved.getString(KEY_FEED, null) ?: return
    val newest = try {
      newestVersion(download(feed))
    } catch (e: Exception) {
      Log.i(LOG_TAG, "Update check failed: ${e.message}")
      null
    } ?: return
    if (isOlder(installedVersion(context), newest)) announce(context, newest)
  }

  /** The app may have been updated and not opened since. */
  private fun installedVersion(context: Context): String {
    val known = prefs(context).getString(KEY_VERSION, null) ?: "0"
    val installed = try {
      context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0"
    } catch (_: Exception) {
      "0"
    }
    return if (isOlder(known, installed)) installed else known
  }

  private fun download(address: String): String {
    val connection = (URL(address).openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 15_000
      setRequestProperty("Accept", "application/vnd.github+json")
      setRequestProperty("User-Agent", "Sinc")
    }
    return try {
      if (connection.responseCode != 200) error("HTTP ${connection.responseCode}")
      connection.inputStream.bufferedReader().use { it.readText() }
    } finally {
      connection.disconnect()
    }
  }

  /** True when the user has been told, now or before. */
  @Synchronized
  fun announce(context: Context, version: String): Boolean {
    if (prefs(context).getString(KEY_ANNOUNCED, null) == version) return true
    val manager = NotificationManagerCompat.from(context)
    // Not counted as told: once notifications are on, the next check says it.
    if (!manager.areNotificationsEnabled()) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL_ID, "Sinc updates", NotificationManager.IMPORTANCE_DEFAULT)
      )
    }
    val open = PendingIntent.getActivity(
      context,
      NOTIFICATION_ID,
      Intent(context, MainActivity::class.java).apply {
        action = Intent.ACTION_VIEW
        data = Uri.parse("sinc://updates")
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    try {
      manager.notify(
        NOTIFICATION_ID,
        NotificationCompat.Builder(context, CHANNEL_ID)
          .setSmallIcon(R.drawable.ic_sinc_notification)
          .setContentTitle("Sinc $version is available")
          .setContentText("Tap to see what is new and update.")
          .setContentIntent(open)
          .setAutoCancel(true)
          .build(),
      )
    } catch (_: SecurityException) {
      return false
    }
    prefs(context).edit().putString(KEY_ANNOUNCED, version).apply()
    return true
  }

  /** The version of the APK in GitHub's answer; the same rule as appUpdates.ts. */
  fun newestVersion(release: String): String? {
    val assets = JSONObject(release).optJSONArray("assets") ?: return null
    return (0 until assets.length()).firstNotNullOfOrNull { index ->
      APK_NAME.find(assets.getJSONObject(index).optString("name"))?.groupValues?.get(1)
    }
  }

  fun isOlder(version: String, than: String): Boolean {
    val mine = version.split('.').map { it.toIntOrNull() ?: 0 }
    val other = than.split('.').map { it.toIntOrNull() ?: 0 }
    for (index in 0 until maxOf(mine.size, other.size)) {
      val difference = mine.getOrElse(index) { 0 } - other.getOrElse(index) { 0 }
      if (difference != 0) return difference < 0
    }
    return false
  }
}
