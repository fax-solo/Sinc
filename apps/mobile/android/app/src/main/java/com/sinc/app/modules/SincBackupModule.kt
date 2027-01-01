package com.sinc.app.modules

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import android.provider.Settings
import android.util.Base64
import android.util.Log
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID

/**
 * Native bridge for persistent profile, library, and downloaded songs backup.
 * Files are stored in public external storage (Music/Sinc) so they survive
 * app uninstallation, reinstallation, and updates.
 *
 * Android 11+ requires "All files access" (MANAGE_EXTERNAL_STORAGE) to write
 * and scan Music/Sinc directly. Older releases use the legacy READ/WRITE
 * runtime permissions. When the user denies access, the JS layer falls back to
 * Android's Storage Access Framework document picker so backups can still be
 * exported and restored manually.
 */
class SincBackupModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

  override fun getName(): String = "SincBackup"

  companion object {
    private const val LOG_TAG = "SincBackup"
    private const val BACKUP_FILE_NAME = ".sinc_backup.json"
    private const val PUBLIC_BACKUP_NAME = "sinc_backup.json"
    private const val PICK_IMAGE_REQUEST = 42091
    private const val PICK_BACKUP_REQUEST = 42092
    private const val CREATE_BACKUP_REQUEST = 42093
    private const val MANAGE_STORAGE_REQUEST = 42094
    private const val STORAGE_PERMISSION_REQUEST = 42095
    private const val MAX_AVATAR_BYTES = 10 * 1024 * 1024
    private const val MAX_PICKED_PHOTO_BYTES = 60L * 1024 * 1024
    private const val PROFILE_PHOTO_SIZE = 1024
    /** A backup holds every cover, so they stay small. */
    private const val PLAYLIST_COVER_SIZE = 640
    private val COVER_NAME = Regex("cover-[0-9a-f-]{36}\\.jpg")
    private val AUDIO_EXTENSIONS =
      setOf("mp3", "m4a", "webm", "opus", "flac", "aac", "wav", "ogg")
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var pendingImagePromise: Promise? = null
  private var pickingCover = false
  private var pendingPickBackupPromise: Promise? = null
  private var pendingCreateBackupPromise: Promise? = null
  private var pendingCreateBackupJson: String? = null
  private var pendingStoragePermissionPromise: Promise? = null

  init {
    reactContext.addActivityEventListener(object : BaseActivityEventListener() {
      override fun onActivityResult(
        activity: Activity,
        requestCode: Int,
        resultCode: Int,
        data: Intent?,
      ) {
        when (requestCode) {
          PICK_IMAGE_REQUEST -> handlePickImageResult(resultCode, data)
          PICK_BACKUP_REQUEST -> handlePickBackupResult(resultCode, data)
          CREATE_BACKUP_REQUEST -> handleCreateBackupResult(resultCode, data)
          MANAGE_STORAGE_REQUEST -> resolveStoragePermissionPromise()
        }
      }
    })
    reactContext.addLifecycleEventListener(this)
  }

  override fun onHostResume() {
    // Some OEM settings screens resolve without an activity result; the
    // foreground transition is the reliable signal that the user came back.
    resolveStoragePermissionPromise()
  }

  override fun onHostPause() {}

  override fun onHostDestroy() {}

  // ---- Storage permission handling -----------------------------------------

  private fun hasBackupStorageAccess(): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      Environment.isExternalStorageManager()
    } else {
      ContextCompat.checkSelfPermission(
        reactApplicationContext,
        Manifest.permission.READ_EXTERNAL_STORAGE
      ) == PackageManager.PERMISSION_GRANTED &&
        ContextCompat.checkSelfPermission(
          reactApplicationContext,
          Manifest.permission.WRITE_EXTERNAL_STORAGE
        ) == PackageManager.PERMISSION_GRANTED
    }
  }

  private fun permissionResult(granted: Boolean): WritableMap {
    return Arguments.createMap().apply {
      putBoolean("granted", granted)
      putString(
        "scope",
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) "all-files" else "legacy"
      )
      putInt("apiLevel", Build.VERSION.SDK_INT)
    }
  }

  private fun resolveStoragePermissionPromise() {
    val promise = pendingStoragePermissionPromise ?: return
    pendingStoragePermissionPromise = null
    promise.resolve(permissionResult(hasBackupStorageAccess()))
  }

  @ReactMethod
  fun getStoragePermissionStatus(promise: Promise) {
    promise.resolve(permissionResult(hasBackupStorageAccess()))
  }

  @ReactMethod
  fun requestStoragePermission(promise: Promise) {
    mainHandler.post {
      if (hasBackupStorageAccess()) {
        promise.resolve(permissionResult(true))
        return@post
      }
      val activity = currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "No active screen to request storage access")
        return@post
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        pendingStoragePermissionPromise?.resolve(permissionResult(hasBackupStorageAccess()))
        pendingStoragePermissionPromise = promise
        try {
          val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
            data = Uri.parse("package:${reactApplicationContext.packageName}")
          }
          activity.startActivityForResult(intent, MANAGE_STORAGE_REQUEST)
        } catch (e: Exception) {
          try {
            val fallback = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
            activity.startActivityForResult(fallback, MANAGE_STORAGE_REQUEST)
          } catch (fallbackError: Exception) {
            pendingStoragePermissionPromise = null
            promise.reject(
              "PERMISSION_ERROR",
              fallbackError.message ?: "Could not open All files access settings",
              fallbackError
            )
          }
        }
        return@post
      }

      val needed = arrayOf(
        Manifest.permission.READ_EXTERNAL_STORAGE,
        Manifest.permission.WRITE_EXTERNAL_STORAGE
      )
      val missing = needed.filter {
        ContextCompat.checkSelfPermission(reactApplicationContext, it) !=
          PackageManager.PERMISSION_GRANTED
      }
      if (missing.isEmpty()) {
        promise.resolve(permissionResult(true))
        return@post
      }
      val permissionAware = activity as? PermissionAwareActivity
      if (permissionAware == null) {
        promise.reject("PERMISSION_ERROR", "Activity cannot request storage permissions")
        return@post
      }
      pendingStoragePermissionPromise?.resolve(permissionResult(hasBackupStorageAccess()))
      pendingStoragePermissionPromise = promise
      try {
        permissionAware.requestPermissions(
          missing.toTypedArray(),
          STORAGE_PERMISSION_REQUEST,
          PermissionListener { requestCode, _, _ ->
            if (requestCode == STORAGE_PERMISSION_REQUEST) {
              resolveStoragePermissionPromise()
              true
            } else {
              false
            }
          }
        )
      } catch (e: Exception) {
        pendingStoragePermissionPromise = null
        promise.reject("PERMISSION_ERROR", e.message ?: "Could not request storage access", e)
      }
    }
  }

  // ---- Image picker ---------------------------------------------------------

  private fun handlePickImageResult(resultCode: Int, data: Intent?) {
    val promise = pendingImagePromise ?: return
    pendingImagePromise = null
    if (resultCode != Activity.RESULT_OK || data?.data == null) {
      promise.resolve(null)
      return
    }
    val uri = data.data!!
    val forPlaylist = pickingCover
    Thread {
      try {
        val picked = File(reactApplicationContext.cacheDir, "picked-photo.tmp")
        val photo = try {
          reactApplicationContext.contentResolver.openInputStream(uri)?.use { input ->
            FileOutputStream(picked).use { output -> copyPhoto(input, output) }
          } ?: throw IOException("Could not open selected image")
          shrinkPhoto(picked, if (forPlaylist) PLAYLIST_COVER_SIZE else PROFILE_PHOTO_SIZE)
            ?: throw IOException("Could not read this image")
        } finally {
          picked.delete()
        }
        promise.resolve(if (forPlaylist) storeCover(photo) else storeAvatar(profileDir(), photo))
      } catch (e: Exception) {
        promise.reject("PICK_IMAGE_ERROR", e.message ?: "Failed to load image", e)
      }
    }.start()
  }

  @ReactMethod
  fun pickImage(promise: Promise) = openImagePicker(promise, "Select profile photo", false)

  @ReactMethod
  fun pickPlaylistCover(promise: Promise) = openImagePicker(promise, "Select playlist picture", true)

  private fun openImagePicker(promise: Promise, title: String, forPlaylist: Boolean) {
    val activity = currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "No active screen to open the image picker")
      return
    }
    pendingImagePromise?.resolve(null)
    pendingImagePromise = promise
    pickingCover = forPlaylist
    try {
      val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
        type = "image/*"
        addCategory(Intent.CATEGORY_OPENABLE)
      }
      activity.startActivityForResult(
        Intent.createChooser(intent, title),
        PICK_IMAGE_REQUEST,
      )
    } catch (e: Exception) {
      pendingImagePromise = null
      promise.reject("PICK_IMAGE_ERROR", e.message ?: "Could not open image picker", e)
    }
  }

  // ---- Playlist pictures ----------------------------------------------------

  private fun profileDir() =
    File(reactApplicationContext.filesDir, "sinc_profile").apply { mkdirs() }

  private fun coversDir() =
    File(reactApplicationContext.filesDir, "sinc_covers").apply { mkdirs() }

  private fun storeCover(bytes: ByteArray): String {
    val dest = File(coversDir(), "cover-${UUID.randomUUID()}.jpg")
    FileOutputStream(dest).use { output -> output.write(bytes) }
    return "file://${dest.absolutePath}"
  }

  /** Only pictures stored here, whatever the address says. */
  private fun coverAt(address: String): File? =
    address.substringAfterLast('/')
      .takeIf { COVER_NAME.matches(it) }
      ?.let { File(coversDir(), it) }
      ?.takeIf { it.isFile }

  /** The picture as base64, or null when it is gone. */
  @ReactMethod
  fun readPlaylistCover(address: String, promise: Promise) {
    Thread {
      try {
        promise.resolve(
          coverAt(address)?.let { Base64.encodeToString(it.readBytes(), Base64.NO_WRAP) }
        )
      } catch (e: Exception) {
        Log.w(LOG_TAG, "Could not read a playlist picture: ${e.message}")
        promise.resolve(null)
      }
    }.start()
  }

  /** Stores a picture from a backup. Null when it is none. */
  @ReactMethod
  fun restorePlaylistCover(base64: String, promise: Promise) {
    Thread {
      val temporary = File(reactApplicationContext.cacheDir, "restored-cover-${UUID.randomUUID()}.tmp")
      try {
        if (base64.length > MAX_AVATAR_BYTES) throw IOException("This picture is too large")
        temporary.writeBytes(Base64.decode(base64, Base64.DEFAULT))
        promise.resolve(shrinkPhoto(temporary, PLAYLIST_COVER_SIZE)?.let { storeCover(it) })
      } catch (e: Exception) {
        Log.w(LOG_TAG, "Could not restore a playlist picture: ${e.message}")
        promise.resolve(null)
      } finally {
        temporary.delete()
      }
    }.start()
  }

  /** Deletes the pictures no playlist shows any more. */
  @ReactMethod
  fun keepPlaylistCovers(addresses: ReadableArray, promise: Promise) {
    val kept = (0 until addresses.size()).map { addresses.getString(it).substringAfterLast('/') }.toSet()
    Thread {
      coversDir().listFiles()
        ?.filter { COVER_NAME.matches(it.name) && it.name !in kept }
        ?.forEach { it.delete() }
      promise.resolve(null)
    }.start()
  }

  // ---- Custom avatar bytes --------------------------------------------------

  private fun copyPhoto(input: InputStream, output: OutputStream) {
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
      val read = input.read(buffer)
      if (read == -1) return
      total += read
      if (total > MAX_PICKED_PHOTO_BYTES) throw IOException("This image is too large")
      output.write(buffer, 0, read)
    }
  }

  /** The previous photo goes only once the new one is stored. */
  private fun storeAvatar(dir: File, bytes: ByteArray): String {
    val dest = File(dir, "avatar-${System.currentTimeMillis()}.jpg")
    FileOutputStream(dest).use { output -> output.write(bytes) }
    dir.listFiles()
      ?.filter { it.name.startsWith("avatar-") && it != dest }
      ?.forEach { it.delete() }
    return "file://${dest.absolutePath}"
  }

  /** A small upright JPEG without the details a camera adds, such as the place. */
  private fun shrinkPhoto(file: File, maxSize: Int): ByteArray? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    val longest = maxOf(bounds.outWidth, bounds.outHeight)
    var sample = 1
    while (longest / (sample * 2) >= maxSize) sample *= 2
    val decoded = BitmapFactory.decodeFile(
      file.path,
      BitmapFactory.Options().apply { inSampleSize = sample }
    ) ?: return null
    val degrees = when (
      ExifInterface(file.path)
        .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    ) {
      ExifInterface.ORIENTATION_ROTATE_90 -> 90f
      ExifInterface.ORIENTATION_ROTATE_180 -> 180f
      ExifInterface.ORIENTATION_ROTATE_270 -> 270f
      else -> 0f
    }
    val scale = minOf(1f, maxSize.toFloat() / maxOf(decoded.width, decoded.height))
    val matrix = Matrix().apply {
      postScale(scale, scale)
      postRotate(degrees)
    }
    val small = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
    return ByteArrayOutputStream()
      .also { small.compress(Bitmap.CompressFormat.JPEG, 85, it) }
      .toByteArray()
  }

  /** The photo at a size that is quick to send; the original can be several MB. */
  @ReactMethod
  fun readAvatarThumbnail(maxSize: Int, promise: Promise) {
    Thread {
      try {
        val avatar = File(reactApplicationContext.filesDir, "sinc_profile").listFiles()
          ?.filter { it.isFile && it.name.startsWith("avatar-") && it.length() > 0 }
          ?.maxByOrNull { it.lastModified() }
        if (avatar == null) {
          promise.resolve(null)
          return@Thread
        }
        val small = shrinkPhoto(avatar, maxSize)
        promise.resolve(small?.let { Base64.encodeToString(it, Base64.NO_WRAP) })
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to shrink the profile photo: ${e.message}", e)
        promise.resolve(null)
      }
    }.start()
  }

  @ReactMethod
  fun restoreCustomAvatar(base64: String, promise: Promise) {
    Thread {
      try {
        val cleaned = base64.substringAfter(',', base64).trim()
        if (cleaned.isEmpty()) {
          promise.resolve(null)
          return@Thread
        }
        // Reject oversized input before decoding: a crafted backup must not
        // allocate hundreds of megabytes only to fail the post-decode check.
        val maxEncodedLength = ((MAX_AVATAR_BYTES + 2) / 3) * 4
        if (cleaned.length > maxEncodedLength) {
          promise.reject("AVATAR_RESTORE_ERROR", "Backed-up profile photo is too large")
          return@Thread
        }
        val bytes = Base64.decode(cleaned, Base64.DEFAULT)
        if (bytes.isEmpty()) {
          promise.reject("AVATAR_RESTORE_ERROR", "Backed-up profile photo is empty")
          return@Thread
        }
        if (bytes.size > MAX_AVATAR_BYTES) {
          promise.reject("AVATAR_RESTORE_ERROR", "Backed-up profile photo is too large")
          return@Thread
        }
        promise.resolve(storeAvatar(profileDir(), bytes))
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to restore custom avatar: ${e.message}", e)
        promise.reject(
          "AVATAR_RESTORE_ERROR",
          e.message ?: "Could not restore profile photo",
          e
        )
      }
    }.start()
  }

  // ---- Music/Sinc storage ---------------------------------------------------

  private fun getMusicSincDir(): File {
    val musicDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
    val sincDir = File(musicDir, "Sinc")
    if (!sincDir.exists()) {
      sincDir.mkdirs()
    }
    return sincDir
  }

  /** Every public folder a download may live in after the folder setting changed. */
  private fun sincAudioDirs(): List<File> = SincStorageFolders.ALLOWED.map {
    SincStorageFolders.publicDir(it).also { dir ->
      if (!dir.exists()) dir.mkdirs()
    }
  }

  private fun getDocumentsSincDir(): File? {
    return try {
      val docsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
      val sincDir = File(docsDir, "Sinc")
      if (!sincDir.exists()) {
        sincDir.mkdirs()
      }
      sincDir
    } catch (_: Exception) {
      null
    }
  }

  /** Written by versions up to 0.6.0; it never outlived the app. */
  private fun internalCopy() = File(reactApplicationContext.filesDir, BACKUP_FILE_NAME)

  /** The newest first. The second one is there for people to find. */
  private fun backupCopies(): List<File> = listOfNotNull(
    File(getMusicSincDir(), BACKUP_FILE_NAME),
    File(getMusicSincDir(), PUBLIC_BACKUP_NAME),
    getDocumentsSincDir()?.let { File(it, BACKUP_FILE_NAME) },
  )

  /** Saving it would replace a good backup with one that cannot be read again. */
  private fun rejectTooLarge(bytes: Int, promise: Promise): Boolean {
    if (bytes <= SincBackupFiles.MAX_BYTES) return false
    promise.reject("BACKUP_TOO_LARGE", "The backup is too large to restore again")
    return true
  }

  @ReactMethod
  fun saveBackup(jsonString: String, everyCopy: Boolean, promise: Promise) {
    Thread {
      try {
        if (!hasBackupStorageAccess()) {
          promise.reject(
            "STORAGE_PERMISSION_REQUIRED",
            "Storage access is needed to save backups in Music/Sinc."
          )
          return@Thread
        }
        val bytes = jsonString.toByteArray(Charsets.UTF_8)
        if (rejectTooLarge(bytes.size, promise)) return@Thread
        val copies = backupCopies()
        val targetFile = copies.first()
        SincBackupFiles.save(copies, bytes, everyCopy)
        internalCopy().delete()

        // Trigger MediaScanner so files are registered with the OS
        try {
          MediaScannerConnection.scanFile(
            reactApplicationContext,
            copies.take(2).map { it.absolutePath }.toTypedArray(),
            arrayOf("application/json", "application/json"),
            null
          )
        } catch (_: Exception) {}

        Log.i(
          LOG_TAG,
          "Backup saved successfully to ${targetFile.absolutePath} (${targetFile.length()} bytes)"
        )

        val result = Arguments.createMap().apply {
          putBoolean("success", true)
          putString("path", targetFile.absolutePath)
          putDouble("timestamp", targetFile.lastModified().toDouble())
          putDouble("sizeBytes", targetFile.length().toDouble())
        }
        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to save backup: ${e.message}", e)
        promise.reject("BACKUP_SAVE_ERROR", e.message ?: "Failed to save backup", e)
      }
    }.start()
  }

  @ReactMethod
  fun readBackup(copy: Int, promise: Promise) {
    Thread {
      try {
        if (!hasBackupStorageAccess()) {
          promise.reject(
            "STORAGE_PERMISSION_REQUIRED",
            "Storage access is needed to read backups from Music/Sinc."
          )
          return@Thread
        }
        val foundFile = SincBackupFiles.existing(backupCopies() + internalCopy()).getOrNull(copy)
        if (foundFile == null) {
          promise.resolve(Arguments.createMap().apply { putBoolean("exists", false) })
          return@Thread
        }
        if (foundFile.length() > SincBackupFiles.MAX_BYTES) {
          Log.w(LOG_TAG, "Backup is too large to read: ${foundFile.absolutePath}")
          promise.resolve(Arguments.createMap().apply { putBoolean("exists", true) })
          return@Thread
        }

        val json = foundFile.readText(Charsets.UTF_8)
        Log.i(LOG_TAG, "Read backup from ${foundFile.absolutePath} (${foundFile.length()} bytes)")

        val result = Arguments.createMap().apply {
          putBoolean("exists", true)
          putString("data", json)
          putString("path", foundFile.absolutePath)
          putDouble("timestamp", foundFile.lastModified().toDouble())
          putDouble("sizeBytes", foundFile.length().toDouble())
        }
        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to read backup: ${e.message}", e)
        promise.reject("BACKUP_READ_ERROR", e.message ?: "Failed to read backup", e)
      }
    }.start()
  }

  // ---- SAF fallback (manual backup/restore without All files access) --------

  @ReactMethod
  fun pickBackupFile(promise: Promise) {
    mainHandler.post {
      val activity = currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "No active screen to pick a backup file")
        return@post
      }
      pendingPickBackupPromise?.resolve(pickResult(false, null, null, 0))
      pendingPickBackupPromise = promise
      try {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
        }
        activity.startActivityForResult(intent, PICK_BACKUP_REQUEST)
      } catch (e: Exception) {
        pendingPickBackupPromise = null
        promise.reject("BACKUP_PICK_ERROR", e.message ?: "Could not open file picker", e)
      }
    }
  }

  private fun pickResult(
    selected: Boolean,
    data: String?,
    path: String?,
    sizeBytes: Int,
  ): WritableMap {
    return Arguments.createMap().apply {
      putBoolean("selected", selected)
      if (selected && data != null) {
        putString("data", data)
        if (path != null) putString("path", path)
        putDouble("sizeBytes", sizeBytes.toDouble())
      }
    }
  }

  private fun handlePickBackupResult(resultCode: Int, data: Intent?) {
    val promise = pendingPickBackupPromise ?: return
    pendingPickBackupPromise = null
    val uri = data?.data
    if (resultCode != Activity.RESULT_OK || uri == null) {
      promise.resolve(pickResult(false, null, null, 0))
      return
    }
    Thread {
      try {
        val bytes = reactApplicationContext.contentResolver.openInputStream(uri)?.use { input ->
          val out = ByteArrayOutputStream()
          val buffer = ByteArray(16 * 1024)
          var total = 0
          while (true) {
            val read = input.read(buffer)
            if (read == -1) break
            total += read
            if (total > SincBackupFiles.MAX_BYTES) {
              throw IOException("Selected backup file is too large")
            }
            out.write(buffer, 0, read)
          }
          out.toByteArray()
        } ?: throw IOException("Could not open selected backup file")
        if (bytes.isEmpty()) {
          throw IOException("Selected backup file is empty")
        }
        val json = String(bytes, Charsets.UTF_8)
        promise.resolve(pickResult(true, json, uri.toString(), bytes.size))
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to read picked backup: ${e.message}", e)
        promise.reject(
          "BACKUP_PICK_ERROR",
          e.message ?: "Could not read selected backup file",
          e
        )
      }
    }.start()
  }

  private fun savePickerResult(
    success: Boolean,
    cancelled: Boolean,
    path: String,
    sizeBytes: Int,
  ): WritableMap {
    return Arguments.createMap().apply {
      putBoolean("success", success)
      putBoolean("cancelled", cancelled)
      putString("path", path)
      putDouble("timestamp", System.currentTimeMillis().toDouble())
      putDouble("sizeBytes", sizeBytes.toDouble())
    }
  }

  @ReactMethod
  fun saveBackupWithPicker(jsonString: String, promise: Promise) {
    if (rejectTooLarge(jsonString.toByteArray(Charsets.UTF_8).size, promise)) return
    mainHandler.post {
      val activity = currentActivity
      if (activity == null) {
        promise.reject("NO_ACTIVITY", "No active screen to save a backup file")
        return@post
      }
      pendingCreateBackupPromise?.resolve(savePickerResult(false, true, "", 0))
      pendingCreateBackupPromise = promise
      pendingCreateBackupJson = jsonString
      try {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "application/json"
          putExtra(Intent.EXTRA_TITLE, PUBLIC_BACKUP_NAME)
        }
        activity.startActivityForResult(intent, CREATE_BACKUP_REQUEST)
      } catch (e: Exception) {
        pendingCreateBackupPromise = null
        pendingCreateBackupJson = null
        promise.reject("BACKUP_SAVE_ERROR", e.message ?: "Could not open file picker", e)
      }
    }
  }

  private fun handleCreateBackupResult(resultCode: Int, data: Intent?) {
    val promise = pendingCreateBackupPromise ?: return
    val json = pendingCreateBackupJson
    pendingCreateBackupPromise = null
    pendingCreateBackupJson = null
    val uri = data?.data
    if (resultCode != Activity.RESULT_OK || uri == null || json == null) {
      promise.resolve(savePickerResult(false, true, "", 0))
      return
    }
    Thread {
      try {
        val bytes = json.toByteArray(Charsets.UTF_8)
        reactApplicationContext.contentResolver.openOutputStream(uri, "wt")?.use { output ->
          output.write(bytes)
          output.flush()
        } ?: throw IOException("Could not open destination file")
        promise.resolve(savePickerResult(true, false, uri.toString(), bytes.size))
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to save backup via picker: ${e.message}", e)
        promise.reject("BACKUP_SAVE_ERROR", e.message ?: "Could not save backup file", e)
      }
    }.start()
  }

  // ---- Scanning & stats -----------------------------------------------------

  @ReactMethod
  fun scanDownloadedFiles(promise: Promise) {
    Thread {
      try {
        if (!hasBackupStorageAccess()) {
          promise.reject(
            "STORAGE_PERMISSION_REQUIRED",
            "Storage access is needed to scan your download folders."
          )
          return@Thread
        }
        val filesArray = Arguments.createArray()

        for (sincDir in sincAudioDirs()) {
          if (!sincDir.exists() || !sincDir.isDirectory) continue
          val files = sincDir.listFiles() ?: emptyArray()
          for (file in files) {
            if (file.isFile && file.length() > 0) {
              val ext = file.extension.lowercase()
              if (AUDIO_EXTENSIONS.contains(ext)) {
                val item = Arguments.createMap().apply {
                  putString("fileName", file.name)
                  putString("uri", "file://${file.absolutePath}")
                  putDouble("sizeBytes", file.length().toDouble())
                  putDouble("lastModified", file.lastModified().toDouble())
                }
                filesArray.pushMap(item)
              }
            }
          }
        }

        promise.resolve(filesArray)
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to scan downloaded files: ${e.message}", e)
        promise.reject("SCAN_ERROR", e.message ?: "Failed to scan files", e)
      }
    }.start()
  }

  @ReactMethod
  fun getStorageStats(promise: Promise) {
    Thread {
      try {
        var sincBytes = 0L
        var songCount = 0

        if (hasBackupStorageAccess()) {
          for (sincDir in sincAudioDirs()) {
            if (!sincDir.exists() || !sincDir.isDirectory) continue
            sincDir.listFiles()?.forEach { file ->
              if (file.isFile) {
                sincBytes += file.length()
                if (AUDIO_EXTENSIONS.contains(file.extension.lowercase())) {
                  songCount++
                }
              }
            }
          }
        }

        val stat = StatFs(Environment.getExternalStorageDirectory().path)
        val totalBytes = stat.blockCountLong * stat.blockSizeLong
        val freeBytes = stat.availableBlocksLong * stat.blockSizeLong

        val result = Arguments.createMap().apply {
          putDouble("totalBytes", totalBytes.toDouble())
          putDouble("freeBytes", freeBytes.toDouble())
          putDouble("usedBytes", (totalBytes - freeBytes).toDouble())
          putDouble("sincBytes", sincBytes.toDouble())
          putInt("songCount", songCount)
          val temporaryBytes = temporaryFiles().sumOf { it.length() }
          putDouble(
            "temporaryBytes",
            (temporaryBytes + StreamCache.size(reactApplicationContext)).toDouble()
          )
        }
        promise.resolve(result)
      } catch (e: Exception) {
        Log.e(LOG_TAG, "Failed to get storage stats: ${e.message}", e)
        promise.reject("STORAGE_STATS_ERROR", e.message ?: "Failed to get stats", e)
      }
    }.start()
  }

  private fun temporaryFiles(): List<File> =
    SincTemporaryFiles.list(reactApplicationContext.filesDir, reactApplicationContext.cacheDir)

  @ReactMethod
  fun clearDownloadCache(promise: Promise) {
    Thread {
      try {
        val stream = StreamCache.clear(reactApplicationContext)
        val freedBytes = stream + temporaryFiles().sumOf { file ->
          val size = file.length()
          if (file.delete()) size else 0L
        }

        val result = Arguments.createMap().apply {
          putBoolean("success", true)
          putDouble("freedBytes", freedBytes.toDouble())
        }
        promise.resolve(result)
      } catch (e: Exception) {
        promise.reject("CACHE_CLEAR_ERROR", e.message ?: "Failed to clear cache", e)
      }
    }.start()
  }
}
