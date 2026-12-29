package com.sinc.app.modules

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray

/**
 * What the app says about notifications: the user's choices, and the news only
 * the app knows, such as a download that really ended or how many still wait.
 */
class SincNotificationsModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincNotifications"

  @ReactMethod
  fun configure(
    version: String,
    feed: String,
    updates: Boolean,
    downloads: Boolean,
    promise: Promise,
  ) = answer(promise) {
    SincUpdateAlerts.configure(reactApplicationContext, version, feed, updates, downloads)
    SincDownloads.refresh()
    null
  }

  /** Resolves false when notifications are off, so that it can be said later. */
  @ReactMethod
  fun showUpdateAvailable(versionName: String, promise: Promise) = answer(promise) {
    SincUpdateAlerts.announce(reactApplicationContext, versionName)
  }

  @ReactMethod
  fun showDownloadResult(
    key: String,
    title: String,
    text: String,
    artist: String?,
    artworkUrl: String?,
    promise: Promise,
  ) = answer(promise) {
    SincDownloads.showResult(reactApplicationContext, key, title, text, artist, artworkUrl)
    null
  }

  /** See [SincDownloads.setQueue]. */
  @ReactMethod
  fun setDownloadQueue(left: Double, state: String, waiting: ReadableArray, promise: Promise) =
    answer(promise) {
      val ids = (0 until waiting.size()).mapNotNull { waiting.getString(it) }
      SincDownloads.setQueue(left.toInt(), state, ids.toSet())
      null
    }

  /** False when the user, or Android, keeps Sinc from showing anything. */
  @ReactMethod
  fun enabled(promise: Promise) = answer(promise) {
    NotificationManagerCompat.from(reactApplicationContext).areNotificationsEnabled()
  }

  @ReactMethod
  fun openSettings(promise: Promise) = answer(promise) {
    val name = reactApplicationContext.packageName
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, name)
    } else {
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$name"))
    }
    reactApplicationContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    null
  }

  private fun answer(promise: Promise, work: () -> Any?) {
    try {
      promise.resolve(work())
    } catch (e: Exception) {
      promise.reject("NOTIFICATION_ERROR", e.message, e)
    }
  }
}
