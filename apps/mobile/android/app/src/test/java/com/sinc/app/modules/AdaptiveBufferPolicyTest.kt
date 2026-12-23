package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AdaptiveBufferPolicyTest {

  private var nowMs = 1_000_000L

  private fun policy(lowRam: Boolean = false) = AdaptiveBufferPolicy(lowRam) { nowMs }

  @Test
  fun `starts optimistic on wifi`() {
    val profile = policy().profile()
    assertEquals(15_000L, profile.minBufferMs)
    assertEquals(50_000L, profile.maxBufferMs)
    assertEquals(500L, profile.bufferForPlaybackMs)
    assertEquals(1_500L, profile.bufferForPlaybackAfterRebufferMs)
  }

  @Test
  fun `metered networks start with a deeper buffer`() {
    val policy = policy()
    policy.setMetered(true)
    val profile = policy.profile()
    assertEquals(20_000L, profile.minBufferMs)
    assertEquals(60_000L, profile.maxBufferMs)
    assertEquals(750L, profile.bufferForPlaybackMs)
    assertEquals(2_500L, profile.bufferForPlaybackAfterRebufferMs)
  }

  @Test
  fun `rebuffers deepen the buffer and raise the resume threshold`() {
    val policy = policy()
    policy.onRebuffer()
    val profile = policy.profile()
    assertEquals(1, policy.currentPenaltyLevel())
    assertEquals(20_000L, profile.minBufferMs)
    assertEquals(60_000L, profile.maxBufferMs)
    assertEquals(1_250L, profile.bufferForPlaybackMs)
    assertEquals(2_500L, profile.bufferForPlaybackAfterRebufferMs)
  }

  @Test
  fun `penalty is capped`() {
    val policy = policy()
    repeat(10) { policy.onRebuffer() }
    assertEquals(AdaptiveBufferPolicy.MAX_PENALTY, policy.currentPenaltyLevel())
  }

  @Test
  fun `penalty decays after healthy playback`() {
    val policy = policy()
    policy.onRebuffer()
    policy.onRebuffer()
    assertEquals(2, policy.currentPenaltyLevel())

    nowMs += AdaptiveBufferPolicy.DECAY_INTERVAL_MS
    assertEquals(1, policy.currentPenaltyLevel())
    nowMs += AdaptiveBufferPolicy.DECAY_INTERVAL_MS
    assertEquals(0, policy.currentPenaltyLevel())
    // Never goes negative.
    nowMs += AdaptiveBufferPolicy.DECAY_INTERVAL_MS * 4
    assertEquals(0, policy.currentPenaltyLevel())
  }

  @Test
  fun `low ram caps forward buffer and allocator`() {
    val policy = policy(lowRam = true)
    repeat(4) { policy.onRebuffer() }
    val profile = policy.profile()
    assertTrue(profile.maxBufferMs <= 45_000L)
    assertEquals(8 * 1024 * 1024, profile.targetBufferBytes)
  }

  @Test
  fun `normal devices get the larger allocator cap`() {
    assertEquals(16 * 1024 * 1024, policy().profile().targetBufferBytes)
  }
}
