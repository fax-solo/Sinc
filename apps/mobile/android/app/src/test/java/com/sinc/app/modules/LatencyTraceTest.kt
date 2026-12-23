package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LatencyTraceTest {

  @Test
  fun `records deltas from the load request`() {
    val trace = LatencyTrace()
    trace.begin("t1", 1_000, preloaded = false, preloadStartedAtMs = -1)
    trace.markPrepared(1_300)
    trace.markFirstPlay(1_400)
    trace.markFirstAudible(1_500)

    val snapshot = trace.snapshot(1_600)!!
    assertEquals("t1", snapshot.trackId)
    assertEquals(300L, snapshot.prepareMs)
    assertEquals(400L, snapshot.playMs)
    assertEquals(500L, snapshot.audibleMs)
    assertNull(snapshot.preloadLeadMs)
    assertEquals(0, snapshot.rebufferCount)
    assertEquals(0L, snapshot.rebufferMs)
  }

  @Test
  fun `reports how long the next item was prepared before it was needed`() {
    val trace = LatencyTrace()
    trace.begin("t2", 5_000, preloaded = true, preloadStartedAtMs = 2_000)

    val snapshot = trace.snapshot(5_000)!!
    assertTrue(snapshot.preloaded)
    assertEquals(3_000L, snapshot.preloadLeadMs)
  }

  @Test
  fun `ignores duplicate and out-of-order marks`() {
    val trace = LatencyTrace()
    trace.begin("t3", 1_000, preloaded = false, preloadStartedAtMs = -1)
    trace.markPrepared(1_500)
    trace.markPrepared(900)
    trace.markFirstAudible(1_700)
    trace.markFirstAudible(1_200)

    val snapshot = trace.snapshot(2_000)!!
    assertEquals(500L, snapshot.prepareMs)
    assertEquals(700L, snapshot.audibleMs)
  }

  @Test
  fun `counts rebuffers only after audio was audible`() {
    val trace = LatencyTrace()
    trace.begin("t4", 1_000, preloaded = false, preloadStartedAtMs = -1)
    assertFalse(trace.markBuffering(1_100))
    trace.markFirstAudible(1_200)
    assertTrue(trace.markBuffering(1_500))
    // A second BUFFERING event during the same stall is not a new rebuffer.
    assertFalse(trace.markBuffering(1_600))
    trace.markBufferingEnd(2_000)

    val snapshot = trace.snapshot(2_500)!!
    assertEquals(1, snapshot.rebufferCount)
    assertEquals(500L, snapshot.rebufferMs)
  }

  @Test
  fun `an open rebuffer is included in the snapshot`() {
    val trace = LatencyTrace()
    trace.begin("t5", 1_000, preloaded = false, preloadStartedAtMs = -1)
    trace.markFirstAudible(1_100)
    trace.markBuffering(1_500)

    val snapshot = trace.snapshot(2_000)!!
    assertEquals(1, snapshot.rebufferCount)
    assertEquals(500L, snapshot.rebufferMs)
  }

  @Test
  fun `marks before begin are ignored`() {
    val trace = LatencyTrace()
    trace.markPrepared(5)
    trace.markFirstPlay(6)
    assertNull(trace.snapshot(10))

    trace.begin("t6", 100, preloaded = false, preloadStartedAtMs = -1)
    val snapshot = trace.snapshot(200)!!
    assertNull(snapshot.prepareMs)
    assertNull(snapshot.playMs)
  }

  @Test
  fun `play does not imply audible`() {
    val trace = LatencyTrace()
    trace.begin("t7", 1_000, preloaded = false, preloadStartedAtMs = -1)

    assertTrue(trace.markFirstPlay(1_200))

    val snapshot = trace.snapshot(1_300)!!
    assertEquals(200L, snapshot.playMs)
    // Only the audio output advancing may report audibility.
    assertNull(snapshot.audibleMs)
  }

  @Test
  fun `marks are recorded once and report whether they changed the trace`() {
    val trace = LatencyTrace()
    trace.begin("t8", 1_000, preloaded = false, preloadStartedAtMs = -1)

    assertTrue(trace.markPrepared(1_100))
    assertFalse(trace.markPrepared(1_200))
    assertTrue(trace.markFirstAudible(1_300))
    assertFalse(trace.markFirstAudible(1_400))

    val snapshot = trace.snapshot(2_000)!!
    assertEquals(100L, snapshot.prepareMs)
    assertEquals(300L, snapshot.audibleMs)
  }

  @Test
  fun `closing a rebuffer reports its final duration exactly once`() {
    val trace = LatencyTrace()
    trace.begin("t9", 1_000, preloaded = false, preloadStartedAtMs = -1)
    trace.markFirstAudible(1_100)
    assertTrue(trace.markBuffering(1_500))

    assertTrue(trace.markBufferingEnd(2_300))
    assertEquals(800L, trace.snapshot(2_300)!!.rebufferMs)
    // A second end event (READY + isPlaying both firing) must not double-count.
    assertFalse(trace.markBufferingEnd(2_500))
    assertEquals(800L, trace.snapshot(2_500)!!.rebufferMs)
  }
}
