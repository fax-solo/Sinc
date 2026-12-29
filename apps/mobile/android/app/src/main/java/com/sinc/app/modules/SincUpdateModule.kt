package com.sinc.app.modules

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File

/**
 * In-app APK updater (`NativeModules.SincUpdate`).
 *
 * [SincUpdates] downloads the release APK and checks its SHA-256 against the
 * checksum published with the GitHub release; this module starts it, reports
 * its progress and hands the verified file to Android's package installer. The
 * installer performs an in-place update when the new APK is signed with the
 * same release key and has a higher versionCode, preserving all app data.
 */
class SincUpdateModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincUpdate"

  companion object {
    private const val LOG_TAG = "SincUpdate"
    private const val UPDATE_EVENT = "SincUpdateProgress"
    private val SHA256_PATTERN = Regex("^[0-9a-f]{64}$")
  }

  @Volatile
  private var lastApkFile: File? = null

  private val progress = ::emitProgress

  init {
    SincUpdates.listener = progress
    Thread { removeInstalledUpdates() }.start()
  }

  override fun invalidate() {
    // The download goes on without this screen.
    if (SincUpdates.listener === progress) SincUpdates.listener = null
    super.invalidate()
  }

  /** About 70 MB that nobody needs once this version runs. */
  private fun removeInstalledUpdates() {
    try {
      val files = SincUpdates.dir(reactApplicationContext).listFiles()?.toList() ?: return
      val packages = reactApplicationContext.packageManager
      val mine = packages.getPackageInfo(reactApplicationContext.packageName, 0)
      SincUpdateDownload.outdated(files, mine.versionName ?: return).forEach { it.delete() }
      for (file in files.filter { it.isFile && it.name.endsWith(".apk") }) {
        val update = packages.getPackageArchiveInfo(file.path, 0)
        if (update == null ||
          PackageInfoCompat.getLongVersionCode(update) <= PackageInfoCompat.getLongVersionCode(mine)
        ) {
          file.delete()
        }
      }
    } catch (e: Exception) {
      Log.w(LOG_TAG, "Could not look at old updates: ${e.message}")
    }
  }

  private fun emitProgress(phase: String, downloaded: Long, total: Long) {
    try {
      val payload = Arguments.createMap().apply {
        putString("phase", phase)
        putDouble("bytesDownloaded", downloaded.toDouble())
        putDouble("bytesTotal", if (total > 0) total.toDouble() else 0.0)
        putDouble("percent", if (total > 0) downloaded * 100.0 / total else -1.0)
      }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        ?.emit(UPDATE_EVENT, payload)
    } catch (_: RuntimeException) {
      // The React context can be torn down while a download is in flight.
    }
  }

  /** What is already on the phone of this release: `none`, `partial` or `ready`. */
  @ReactMethod
  fun getSavedDownload(expectedSha256: String, versionName: String, promise: Promise) {
    try {
      val release = SincRelease("", expectedSha256.trim().lowercase(), versionName)
      val dir = SincUpdates.dir(reactApplicationContext)
      val ready = SincUpdateDownload.apkFile(dir, release)
      val part = SincUpdateDownload.partFile(dir, release)
      promise.resolve(
        Arguments.createMap().apply {
          putString(
            "state",
            if (ready.isFile) "ready" else if (part.length() > 0) "partial" else "none"
          )
          putDouble("bytes", (if (ready.isFile) ready else part).length().toDouble())
        }
      )
    } catch (e: Exception) {
      promise.reject("UPDATE_STATE_ERROR", e.message, e)
    }
  }

  /**
   * Starts, continues or joins the download of a release and resolves once the
   * verified file is there. `onScreen` tells whether the user is looking at
   * Sinc, because Android only opens the installer then.
   */
  @ReactMethod
  fun downloadApk(url: String, expectedSha256: String, versionName: String, promise: Promise) {
    val expected = expectedSha256.trim().lowercase()
    if (!SHA256_PATTERN.matches(expected)) {
      promise.reject("CHECKSUM_INVALID", "The release checksum is missing or malformed.")
      return
    }
    if (url.isBlank()) {
      promise.reject("UPDATE_URL_INVALID", "The update download URL is missing.")
      return
    }
    SincUpdates.start(reactApplicationContext, SincRelease(url, expected, versionName)) { result ->
      result.onSuccess { file ->
        lastApkFile = file
        promise.resolve(
          Arguments.createMap().apply {
            putBoolean("success", true)
            putString("path", file.absolutePath)
            putDouble("sizeBytes", file.length().toDouble())
            putString("sha256", expected)
            putBoolean("onScreen", SincUpdates.isOnScreen())
          }
        )
      }.onFailure { error ->
        val code = when (error) {
          is SincUpdateDownload.Cancelled -> "UPDATE_CANCELLED"
          is SincUpdateDownload.WrongChecksum -> "CHECKSUM_MISMATCH"
          else -> "UPDATE_DOWNLOAD_FAILED"
        }
        promise.reject(code, error.message ?: "Could not download the update.", error)
      }
    }
  }

  /**
   * Opens Android's package installer for the verified update APK. When
   * "Install unknown apps" is not yet granted, opens the per-app settings page
   * and resolves `{ started: false, needsPermission: true }` so the UI can ask
   * the user to return and tap again.
   */
  @ReactMethod
  fun installApk(promise: Promise) {
    try {
      val activity = currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "No active screen to open the installer.")
        return
      }
      val apk = lastApkFile?.takeIf { it.isFile && it.length() > 0 }
        ?: SincUpdates.dir(reactApplicationContext).listFiles()
          ?.filter { it.isFile && it.name.endsWith(".apk") && it.length() > 0 }
          ?.maxByOrNull { it.lastModified() }
      if (apk == null) {
        promise.reject(
          "NO_UPDATE_FILE",
          "No downloaded update is ready. Download the update again."
        )
        return
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        !reactApplicationContext.packageManager.canRequestPackageInstalls()
      ) {
        try {
          val settingsIntent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${reactApplicationContext.packageName}")
          ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
          activity.startActivity(settingsIntent)
          val result = Arguments.createMap().apply {
            putBoolean("started", false)
            putBoolean("needsPermission", true)
          }
          promise.resolve(result)
        } catch (e: Exception) {
          promise.reject(
            "INSTALL_PERMISSION_ERROR",
            e.message ?: "Could not open install permission settings.",
            e
          )
        }
        return
      }

      activity.startActivity(SincUpdates.installIntent(reactApplicationContext, apk))
      SincUpdates.hideReady(reactApplicationContext)
      lastApkFile = apk
      val result = Arguments.createMap().apply {
        putBoolean("started", true)
        putBoolean("needsPermission", false)
      }
      promise.resolve(result)
    } catch (e: Exception) {
      Log.e(LOG_TAG, "Could not launch installer: ${e.message}", e)
      promise.reject("INSTALL_ERROR", e.message ?: "Could not open the package installer.", e)
    }
  }
}
