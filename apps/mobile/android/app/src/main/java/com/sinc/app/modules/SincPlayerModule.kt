package com.sinc.app.modules

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Bridge between React Native and the playback service. Playback state lives in
 * [PlaybackService] so it survives JS reloads and keeps running in the
 * background; this module only forwards commands and routes events.
 */
class SincPlayerModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincPlayer"

  companion object {
    /** Id of the track the process-wide player is (or was last) loaded with. */
    @Volatile var sharedTrackId: String? = null
  }

  private val mainHandler = Handler(Looper.getMainLooper())

  /** Android 13+ only asks the user once; avoid re-prompting on every load. */
  private var notificationPermissionAsked = false

  init {
    // A fresh module means the React context was rebuilt (JS reload / unmount).
    // The service owns the single player, so we only re-point event routing at
    // this instance — the audio keeps playing uninterrupted.
    PlaybackService.activeModule = this
  }

  private val progressRunnable = object : Runnable {
    override fun run() {
      if (this@SincPlayerModule !== PlaybackService.activeModule) return
      val p = PlaybackService.playerOrNull()
      val playing = p?.isPlaying == true
      if (sharedTrackId != null && p != null) {
        emit(
          "SincPlayerProgress",
          Arguments.createMap().apply {
            // After an automatic advance the player is already on the next item
            // while sharedTrackId still names the previous one.
            putString("trackId", p.currentMediaItem?.mediaId ?: sharedTrackId)
            putDouble("positionMs", p.currentPosition.toDouble())
            putDouble("durationMs", if (p.duration >= 0) p.duration.toDouble() else 0.0)
            putBoolean("isPlaying", p.isPlaying)
          },
        )
      }
      // While paused the position only changes on an explicit seek, so poll at
      // 1 Hz instead of 2 Hz - half the wakeups with no visible difference.
      mainHandler.postDelayed(this, if (playing) 500 else 1000)
    }
  }

  @ReactMethod
  fun load(
    trackId: String,
    uri: String,
    mimeType: String?,
    headers: ReadableMap?,
    metadata: ReadableMap?,
    promise: Promise,
  ) {
    // Exactly one progress loop: a previous load's runnable keeps re-posting
    // itself, so it must be removed before starting a new one.
    mainHandler.removeCallbacks(progressRunnable)
    mainHandler.post {
      try {
        sharedTrackId = trackId
        PlaybackService.setFavoriteState(metadata?.getBoolean("favorite") ?: false)
        PlaybackService.start(reactApplicationContext)
        Log.i(
          "SincPlayer",
          "load track=$trackId mime=$mimeType uri=${uri.take(120)}",
        )
        val outcome =
          SincPlaybackEngine.load(
            reactApplicationContext,
            trackId,
            uri,
            mimeType,
            metadata,
          )
        mainHandler.post(progressRunnable)
        Log.i(
          "SincPlayer",
          "load ok reused=${outcome.reused} preloaded=${outcome.preloaded}",
        )
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("PLAYER_LOAD_ERROR", e.message)
      }
    }
  }

  /**
   * Queues the next track after the current one so Media3 prepares and
   * pre-buffers it (actual audio bytes, shared cache). Resolves false when the
   * player is not ready or the item is already current.
   */
  @ReactMethod
  fun prepareNext(
    trackId: String,
    uri: String,
    mimeType: String?,
    metadata: ReadableMap?,
    promise: Promise,
  ) {
    mainHandler.post {
      try {
        promise.resolve(
          SincPlaybackEngine.prepareNext(
            reactApplicationContext,
            trackId,
            uri,
            mimeType,
            metadata,
          )
        )
      } catch (e: Exception) {
        promise.reject("PLAYER_PREPARE_NEXT_ERROR", e.message)
      }
    }
  }

  /** Drops the prepared next item after a queue change. */
  @ReactMethod
  fun clearNext(promise: Promise) {
    mainHandler.post {
      try {
        SincPlaybackEngine.clearNext()
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("PLAYER_CLEAR_NEXT_ERROR", e.message)
      }
    }
  }

  /** How one song leads into the next. JS owns and stores these settings. */
  @ReactMethod
  fun setCrossfade(settings: ReadableMap, promise: Promise) {
    mainHandler.post {
      try {
        SincCrossfade.configure(
          reactApplicationContext,
          enabled = settings.getBoolean("enabled"),
          durationMs = settings.getDouble("durationMs").toLong(),
          style = CrossfadeRules.Style.of(settings.getString("style")),
          keepAlbums = settings.getBoolean("keepAlbums"),
        )
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("PLAYER_CROSSFADE_ERROR", e.message)
      }
    }
  }

  /**
   * Warms the first bytes of a resolved remote stream into the shared disk
   * cache (byte preloading, not a URL hint). Resolves whether a warm started.
   */
  @ReactMethod
  fun preloadStream(uri: String, mimeType: String?, maxBytes: Double, promise: Promise) {
    mainHandler.post {
      try {
        val budget =
          if (maxBytes > 0) {
            maxBytes.toLong()
          } else {
            DeviceMemoryProfile.preloadByteBudget(reactApplicationContext)
          }
        promise.resolve(
          SincPlaybackEngine.preload(
            reactApplicationContext,
            uri,
            mimeType,
            budget,
          )
        )
      } catch (e: Exception) {
        promise.reject("PLAYER_PRELOAD_ERROR", e.message)
      }
    }
  }

  /** Cancels the background warm for one stream URI (queue moved on). */
  @ReactMethod
  fun cancelPreload(uri: String, promise: Promise) {
    mainHandler.post {
      StreamPreloader.cancel(uri)
      promise.resolve(null)
    }
  }

  /** Cancels every background warm (stop, cleared queue, released player). */
  @ReactMethod
  fun cancelPreloads(promise: Promise) {
    mainHandler.post {
      StreamPreloader.cancelAll()
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  @ReactMethod
  fun play(promise: Promise) {
    mainHandler.post {
      PlaybackService.playerOrNull()?.playWhenReady = true
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun pause(promise: Promise) {
    mainHandler.post {
      PlaybackService.playerOrNull()?.playWhenReady = false
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun seekTo(positionMs: Double, promise: Promise) {
    mainHandler.post {
      PlaybackService.playerOrNull()?.seekTo(positionMs.toLong())
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    // Stop the progress loop too — otherwise it wakes every 500ms forever.
    mainHandler.removeCallbacks(progressRunnable)
    mainHandler.post {
      sharedTrackId = null
      PlaybackService.stop()
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun requestNotificationPermission(promise: Promise) {
    mainHandler.post {
      try {
        val activity = currentActivity
        if (activity != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          val granted =
            ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) ==
              PackageManager.PERMISSION_GRANTED
          if (!granted && !notificationPermissionAsked) {
            notificationPermissionAsked = true
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
          }
        }
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("PERMISSION_ERROR", e.message)
      }
    }
  }

  /**
   * Reconciles the JS player store with the service after app start or a JS
   * reload. The service keeps playing while React rebuilds; without this the
   * UI would show idle/paused while audio is running.
   */
  @ReactMethod
  fun getState(promise: Promise) {
    mainHandler.post {
      val snapshot = PlaybackService.snapshot()
      promise.resolve(
        Arguments.createMap().apply {
          putString("trackId", snapshot.trackId)
          putBoolean("isPlaying", snapshot.isPlaying)
          putString("playbackState", snapshot.playbackState)
          putDouble("positionMs", snapshot.positionMs.toDouble())
          putDouble("durationMs", snapshot.durationMs.toDouble())
          putDouble("bufferedPositionMs", snapshot.bufferedPositionMs.toDouble())
          putBoolean("favorite", snapshot.favorite)
          putBoolean("shuffle", snapshot.shuffle)
          putString("repeat", snapshot.repeat)
        },
      )
    }
  }

  /** JS remains authoritative for favorites; native only mirrors the icon. */
  @ReactMethod
  fun setFavorite(favorite: Boolean, promise: Promise) {
    mainHandler.post {
      PlaybackService.setFavoriteState(favorite)
      promise.resolve(null)
    }
  }

  /** Current lyric line for the playback notification; null clears it. */
  @ReactMethod
  fun setLyricLine(line: String?, promise: Promise) {
    SincNotificationProvider.setLyricLine(reactApplicationContext, line)
    promise.resolve(null)
  }

  /** Called from [PlaybackService] when lock-screen/notification controls are used. */
  fun emitCommand(command: String, trackId: String?) {
    mainHandler.post {
      emit(
        "SincPlayerCommand",
        Arguments.createMap().apply {
          putString("command", command)
          trackId?.let { putString("trackId", it) }
        },
      )
    }
  }

  /** Emits a full transport snapshot after native-side state changes. */
  fun emitState(snapshot: PlaybackSnapshot) {
    mainHandler.post {
      emit(
        "SincPlayerState",
        Arguments.createMap().apply {
          putString("trackId", snapshot.trackId)
          putBoolean("isPlaying", snapshot.isPlaying)
          putString("playbackState", snapshot.playbackState)
          putDouble("positionMs", snapshot.positionMs.toDouble())
          putDouble("durationMs", snapshot.durationMs.toDouble())
          putDouble("bufferedPositionMs", snapshot.bufferedPositionMs.toDouble())
          putBoolean("favorite", snapshot.favorite)
          putBoolean("shuffle", snapshot.shuffle)
          putString("repeat", snapshot.repeat)
        },
      )
    }
  }

  /** Called from [PlaybackService] when the current track finishes. */
  fun emitCompletion(trackId: String?) {
    mainHandler.post {
      emit("SincPlayerCompletion", Arguments.createMap().apply { putString("trackId", trackId) })
    }
  }

  /** Time-to-first-audible-audio and rebuffer metrics for the current load. */
  fun emitMetrics(metrics: Map<String, Any>) {
    mainHandler.post { emit("SincPlayerMetrics", metricsToMap(metrics)) }
  }

  /** Latest metrics snapshot, for JS after a reload or for diagnostics. */
  @ReactMethod
  fun getMetrics(promise: Promise) {
    mainHandler.post {
      val metrics = PlaybackMetrics.latestMetrics()
      promise.resolve(metrics?.let { metricsToMap(it) })
    }
  }

  private fun metricsToMap(metrics: Map<String, Any>): WritableMap =
    Arguments.createMap().apply {
      for ((key, value) in metrics) {
        when (value) {
          is String -> putString(key, value)
          is Boolean -> putBoolean(key, value)
          is Int -> putInt(key, value)
          is Long -> putDouble(key, value.toDouble())
          is Double -> putDouble(key, value)
          else -> putString(key, value.toString())
        }
      }
    }

  /** Called from [PlaybackService] when the player hits an error. */
  fun emitError(message: String?, trackId: String?) {
    mainHandler.post {
      emit(
        "SincPlayerError",
        Arguments.createMap().apply {
          putString("message", message)
          if (trackId != null) putString("trackId", trackId)
        },
      )
    }
  }

  override fun onCatalystInstanceDestroy() {
    // Do not stop the audio — playback belongs to the service and continues in
    // the background. Just detach event routing from this dying context.
    if (PlaybackService.activeModule === this) {
      PlaybackService.activeModule = null
    }
    Log.i("SincPlayer", "onCatalystInstanceDestroy detached module (playback continues)")
    super.onCatalystInstanceDestroy()
  }

  private fun emit(event: String, data: WritableMap) {
    try {
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        ?.emit(event, data)
    } catch (_: RuntimeException) {
      // Context may already be torn down; nothing to emit to.
    }
  }
}