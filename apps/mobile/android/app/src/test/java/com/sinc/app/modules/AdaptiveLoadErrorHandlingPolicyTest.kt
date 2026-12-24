package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AdaptiveLoadErrorHandlingPolicyTest {

  @Test
  fun `retries are short so a transient dip recovers quickly`() {
    assertEquals(500L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(1))
    assertEquals(1_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(2))
    assertEquals(1_000L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(9))
  }

  @Test
  fun `zero or negative error count still waits half a second`() {
    assertEquals(500L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(0))
    assertEquals(500L, AdaptiveLoadErrorHandlingPolicy.retryDelayMsFor(-3))
  }

  @Test
  fun `expired stream responses are treated as terminal`() {
    for (code in listOf(403, 404, 410, 416)) {
      assertTrue(AdaptiveLoadErrorHandlingPolicy.isTerminalResponse(code))
    }
    for (code in listOf(200, 206, 429, 500, 502, 503)) {
      assertFalse(AdaptiveLoadErrorHandlingPolicy.isTerminalResponse(code))
    }
  }

  @Test
  fun `hls detection covers extension and mime type`() {
    assertTrue(StreamPreloader.isHls("https://x/y.m3u8", null))
    assertFalse(StreamPreloader.isHls("https://x/y.m4a", null))
    assertTrue(StreamPreloader.isHls("https://x/y", "application/vnd.apple.mpegurl"))
  }
}
