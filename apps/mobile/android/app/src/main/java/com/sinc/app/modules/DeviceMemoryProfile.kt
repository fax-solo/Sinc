package com.sinc.app.modules

import android.app.ActivityManager
import android.content.Context
import android.net.ConnectivityManager

/**
 * Cheap device/network classification used to pick playback buffer budgets.
 *
 * Memory matters here: a second ExoPlayer instance (or a large sample
 * allocator) can push low-end devices into the LMK while music plays in the
 * background. Everything below only reads platform flags on the main thread
 * once per player creation, never per buffer decision.
 */
object DeviceMemoryProfile {

  /** Android's own low-RAM flag, or a heap class small enough to behave like one. */
  fun isLowRam(context: Context): Boolean =
    classify(isLowRamDevice(context), memoryClassMb(context))

  /** Pure rule so the classification is unit-testable off-device. */
  internal fun classify(lowRamDevice: Boolean, memoryClassMb: Int): Boolean =
    lowRamDevice || memoryClassMb in 1..LOW_MEMORY_CLASS_MAX_MB

  /**
   * How much of the next track Media3 may pre-buffer. The samples are
   * compressed audio, so even 30 s is well under a megabyte; low-RAM devices
   * still get a smaller target to keep two MediaPeriods cheap.
   */
  fun preloadDurationUs(context: Context): Long =
    if (isLowRam(context)) 15_000_000L else 30_000_000L

  /** Byte budget for warming tracks the native preload pool does not hold. */
  fun preloadByteBudget(context: Context): Long =
    if (isLowRam(context)) 1L * 1024 * 1024 else 2L * 1024 * 1024

  fun isMeteredNetwork(context: Context): Boolean =
    (context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager)
      ?.isActiveNetworkMetered
      ?: false

  private fun isLowRamDevice(context: Context): Boolean =
    (context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.isLowRamDevice
      ?: false

  private fun memoryClassMb(context: Context): Int =
    (context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.memoryClass ?: 256

  internal const val LOW_MEMORY_CLASS_MAX_MB = 128
}
