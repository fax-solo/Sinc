package com.sinc.app.modules

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * In-app APK updater (`NativeModules.SincUpdate`).
 *
 * Downloads the latest release APK into app-private cache storage, verifies
 * its SHA-256 against the checksum published with the GitHub release, and
 * hands the verified file to Android's package installer. The system installer
 * performs an in-place update when the new APK is signed with the same release
 * key and has a higher versionCode, preserving all app data.
 */
class SincUpdateModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincUpdate"

  companion object {
    private const val LOG_TAG = "SincUpdate"
    private const val UPDATE_DIR_NAME = "updates"
    private const val UPDATE_EVENT = "SincUpdateProgress"
    private val SHA256_PATTERN = Regex("^[0-9a-f]{64}$")
  }

  @Volatile
  private var lastApkFile: File? = null

  private val httpClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
      .connectTimeout(30, TimeUnit.SECONDS)
      .readTimeout(90, TimeUnit.SECONDS)
      .writeTimeout(30, TimeUnit.SECONDS)
      .followRedirects(true)
      .followSslRedirects(true)
      .build()
  }

  init {
    Thread { removeInstalledUpdates() }.start()
  }

  /** About 70 MB that nobody needs once this version runs. */
  private fun removeInstalledUpdates() {
    val files = File(reactApplicationContext.cacheDir, UPDATE_DIR_NAME).listFiles() ?: return
    try {
      val packages = reactApplicationContext.packageManager
      val mine = packages.getPackageInfo(reactApplicationContext.packageName, 0)
      for (file in files.filter { it.name.endsWith(".apk") }) {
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

  private fun updateDir(): File {
    val dir = File(reactApplicationContext.cacheDir, UPDATE_DIR_NAME)
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  private fun emitProgress(phase: String, downloaded: Long, total: Long, percent: Double) {
    try {
      val payload = Arguments.createMap().apply {
        putString("phase", phase)
        putDouble("bytesDownloaded", downloaded.toDouble())
        putDouble("bytesTotal", if (total > 0) total.toDouble() else 0.0)
        putDouble("percent", percent)
      }
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        ?.emit(UPDATE_EVENT, payload)
    } catch (_: RuntimeException) {
      // The React context can be torn down while a download is in flight.
    }
  }

  private fun resolveVerifiedFile(promise: Promise, file: File, sha256: String, sizeBytes: Long) {
    lastApkFile = file
    emitProgress("ready", sizeBytes, sizeBytes, 100.0)
    val result = Arguments.createMap().apply {
      putBoolean("success", true)
      putString("path", file.absolutePath)
      putDouble("sizeBytes", sizeBytes.toDouble())
      putString("sha256", sha256)
    }
    promise.resolve(result)
  }

  /**
   * Downloads [url] to cache, validates the bytes against [expectedSha256] and
   * resolves `{ success, path, sizeBytes, sha256 }`. Any network, empty-file or
   * checksum failure rejects without leaving a usable update behind.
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

    Thread {
      val dir = updateDir()
      dir.listFiles()?.forEach { file ->
        if (file.isFile) file.delete()
      }
      val tempFile = File(dir, "download.part")
      val safeVersion = versionName.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "update" }
      val targetFile = File(dir, "sinc-$safeVersion.apk")
      var settled = false

      try {
        emitProgress("downloading", 0, 0, -1.0)
        val request = Request.Builder()
          .url(url)
          .header("User-Agent", "Sinc-Android-Updater")
          .header("Accept", "application/octet-stream")
          .build()

        httpClient.newCall(request).execute().use { response ->
          if (!response.isSuccessful) {
            throw IOException("Update server returned HTTP ${response.code}")
          }
          val body = response.body ?: throw IOException("Update server returned an empty response")
          val total = body.contentLength()
          val digest = MessageDigest.getInstance("SHA-256")
          var downloaded = 0L
          var lastEmitAt = 0L

          body.byteStream().use { input ->
            FileOutputStream(tempFile).use { output ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                val read = input.read(buffer)
                if (read == -1) break
                output.write(buffer, 0, read)
                digest.update(buffer, 0, read)
                downloaded += read
                val now = System.currentTimeMillis()
                if (now - lastEmitAt >= 150L) {
                  lastEmitAt = now
                  val percent =
                    if (total > 0) (downloaded.toDouble() / total.toDouble() * 100.0)
                      .coerceIn(0.0, 100.0)
                    else -1.0
                  emitProgress("downloading", downloaded, total, percent)
                }
              }
              output.flush()
            }
          }

          if (downloaded <= 0L) {
            throw IOException("Downloaded update file is empty")
          }
          emitProgress(
            "downloading",
            downloaded,
            total,
            if (total > 0) 100.0 else -1.0
          )
          emitProgress("verifying", downloaded, total, 100.0)

          val actual = digest.digest().joinToString("") { byte -> "%02x".format(byte) }
          if (actual != expected) {
            tempFile.delete()
            settled = true
            promise.reject(
              "CHECKSUM_MISMATCH",
              "The update failed SHA-256 verification and was not installed."
            )
          } else {
            if (targetFile.exists()) targetFile.delete()
            val renamed = tempFile.renameTo(targetFile)
            if (!renamed) {
              tempFile.copyTo(targetFile, overwrite = true)
              tempFile.delete()
            }
            val sizeBytes = targetFile.length()
            if (sizeBytes <= 0L) {
              targetFile.delete()
              throw IOException("Verified update file is empty")
            }
            settled = true
            resolveVerifiedFile(promise, targetFile, actual, sizeBytes)
          }
        }
      } catch (e: Exception) {
        tempFile.delete()
        Log.e(LOG_TAG, "Update download failed: ${e.message}", e)
        if (!settled) {
          settled = true
          promise.reject(
            "UPDATE_DOWNLOAD_FAILED",
            e.message ?: "Could not download the update.",
            e
          )
        }
      }
    }.start()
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
        ?: updateDir().listFiles()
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

      val apkUri = FileProvider.getUriForFile(
        reactApplicationContext,
        "${reactApplicationContext.packageName}.fileprovider",
        apk
      )
      val installIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(apkUri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        clipData = ClipData.newRawUri("Sinc update", apkUri)
      }
      activity.startActivity(installIntent)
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
