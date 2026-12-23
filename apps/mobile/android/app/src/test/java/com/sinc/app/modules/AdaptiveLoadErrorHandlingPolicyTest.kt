package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AdaptiveLoadErrorHandlingPolicyTest {

  @Test
  fun `backoff doubles then caps at eight seconds`() {
    assertEquals(1_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(1))
    assertEquals(2_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(2))
    assertEquals(4_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(3))
    assertEquals(8_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(4))
    assertEquals(8_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(9))
  }

  @Test
  fun `zero or negative error count still waits a second`() {
    assertEquals(1_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(0))
    assertEquals(1_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(-3))
  }

  @Test
  fun `hls detection covers extension and mime type`() {
    assertTrue(StreamPreloader.isHls("https://x/y.m3u8", null))
    assertTrue(StreamPreloader.isHls("https://x/y", "application/vnd.apple.mpegurl"))
    assertFalse(StreamPreloader.isHls("https://x/y", "audio/mp4"))
  }
}
