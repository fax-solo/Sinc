package com.sinc.app.modules

import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.upstream.DefaultAllocator

/**
 * [LoadControl] backed by [AdaptiveBufferPolicy].
 *
 * The superclass still owns the sample allocator (and therefore the hard
 * memory cap) plus its lifecycle; the two decisions that shape listening are
 * computed directly from the policy so they do not depend on the superclass's
 * sticky loading state. Start/resume waits for the adaptive threshold, and
 * loading continues until the adaptive forward buffer or the allocator cap is
 * reached.
 */
@OptIn(UnstableApi::class)
class AdaptiveLoadControl(
  private val policy: AdaptiveBufferPolicy,
) : DefaultLoadControl(
  DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE),
  /* minBufferMs= */ 5_000,
  /* maxBufferMs= */ 90_000,
  /* bufferForPlaybackMs= */ 1,
  /* bufferForPlaybackAfterRebufferMs= */ 1,
  /* targetBufferBytes= */ policy.profile().targetBufferBytes,
  /* prioritizeTimeOverSizeThresholds= */ true,
  /* backBufferDurationMs= */ 0,
  /* retainBackBufferFromKeyframe= */ false,
) {

  override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean {
    val profile = policy.profile()
    if (parameters.bufferedDurationUs >= profile.maxBufferMs * 1_000L) return false
    // Respect the allocator cap set at construction (the memory guard).
    return allocator.totalBytesAllocated < profile.targetBufferBytes
  }

  override fun shouldStartPlayback(parameters: LoadControl.Parameters): Boolean {
    val profile = policy.profile()
    val requiredUs =
      (if (parameters.rebuffering) profile.bufferForPlaybackAfterRebufferMs
      else profile.bufferForPlaybackMs) * 1_000L
    if (parameters.bufferedDurationUs >= requiredUs) return true
    // Escape hatch: if the allocator is already at its cap no more data can be
    // loaded, so waiting for the adaptive threshold would stall forever.
    return allocator.totalBytesAllocated >= profile.targetBufferBytes
  }
}
