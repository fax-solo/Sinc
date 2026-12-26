package com.sinc.app.modules

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.view.Display
import android.view.WindowManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File

/**
 * Display capabilities and opt-in refresh-rate requests (`NativeModules.SincDisplay`).
 *
 * Android already runs the app at the panel's refresh rate unless something
 * caps it, so Sinc requests a mode only when the user explicitly picks one in
 * Appearance. The request is rejected here unless the mode exists on the
 * current display AND keeps the current resolution: switching resolution would
 * relayout the whole UI. Passing a negative id restores the system default.
 *
 * The module also reports power-saver and low-RAM state so JS can shed
 * decorative work (blur, glow, half-rate karaoke updates) on constrained
 * devices. Those flags never change playback or lyric timing.
 */
class SincDisplayModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SincDisplay"

  private val mainHandler = Handler(Looper.getMainLooper())

  @Suppress("DEPRECATION")
  private fun displayOf(activity: android.app.Activity?): Display? {
    return if (activity != null) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        activity.display
      } else {
        activity.windowManager.defaultDisplay
      }
    } else {
      val windowManager =
        reactApplicationContext.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
      windowManager?.defaultDisplay
    }
  }

  /** Top speed of the fastest core; 0 when the kernel does not let apps read it. */
  private val maxCpuMhz: Int by lazy {
    (0 until Runtime.getRuntime().availableProcessors()).maxOfOrNull { core ->
      try {
        val file = File("/sys/devices/system/cpu/cpu$core/cpufreq/cpuinfo_max_freq")
        file.readText().trim().toInt() / 1000
      } catch (e: Exception) {
        0
      }
    } ?: 0
  }

  private fun totalMemoryMb(manager: ActivityManager?): Int {
    if (manager == null) return 0
    val info = ActivityManager.MemoryInfo().also { manager.getMemoryInfo(it) }
    return (info.totalMem / (1024 * 1024)).toInt()
  }

  @ReactMethod
  fun getInfo(promise: Promise) {
    mainHandler.post {
      try {
        val display = displayOf(currentActivity)
        val modes = Arguments.createArray()
        var currentModeId = 0
        var refreshRate = 0.0
        if (display != null) {
          currentModeId = display.mode.modeId
          refreshRate = display.refreshRate.toDouble()
          for (mode in display.supportedModes) {
            modes.pushMap(
              Arguments.createMap().apply {
                putInt("id", mode.modeId)
                putInt("width", mode.physicalWidth)
                putInt("height", mode.physicalHeight)
                putDouble("refreshRate", mode.refreshRate.toDouble())
              },
            )
          }
        }
        val powerManager =
          reactApplicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val activityManager =
          reactApplicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        // Thermal status is API 29+; 0 (none) on older devices. Values follow
        // PowerManager.THERMAL_STATUS_* (0 none .. 6 shutdown).
        val thermalStatus =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            powerManager?.currentThermalStatus ?: 0
          } else {
            0
          }
        promise.resolve(
          Arguments.createMap().apply {
            putInt("currentModeId", currentModeId)
            putDouble("refreshRate", refreshRate)
            putArray("modes", modes)
            putBoolean("powerSaveMode", powerManager?.isPowerSaveMode ?: false)
            putBoolean("lowRamDevice", activityManager?.isLowRamDevice ?: false)
            putInt("totalMemoryMb", totalMemoryMb(activityManager))
            putInt("maxCpuMhz", maxCpuMhz)
            putInt("thermalStatus", thermalStatus)
          },
        )
      } catch (e: Exception) {
        promise.reject("DISPLAY_INFO_ERROR", e.message)
      }
    }
  }

  @ReactMethod
  fun setPreferredModeId(modeId: Int, promise: Promise) {
    val activity = currentActivity
    if (activity == null) {
      promise.resolve(false)
      return
    }
    activity.runOnUiThread {
      try {
        val attrs = activity.window.attributes
        if (modeId < 0) {
          attrs.preferredDisplayModeId = 0
          activity.window.attributes = attrs
          promise.resolve(true)
          return@runOnUiThread
        }
        val display = displayOf(activity)
        val current = display?.mode
        val target = display?.supportedModes?.firstOrNull { it.modeId == modeId }
        if (
          current == null ||
          target == null ||
          target.physicalWidth != current.physicalWidth ||
          target.physicalHeight != current.physicalHeight
        ) {
          promise.resolve(false)
          return@runOnUiThread
        }
        attrs.preferredDisplayModeId = target.modeId
        activity.window.attributes = attrs
        promise.resolve(true)
      } catch (e: Exception) {
        promise.reject("DISPLAY_MODE_ERROR", e.message)
      }
    }
  }
}
