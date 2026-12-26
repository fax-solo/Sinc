package com.sinc.app.modules

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayLookupsTest {

  @Test
  fun cancellingInterruptsTheRunningLookup() {
    val lookups = PlayLookups()
    val lookup = lookups.register("Artist", "Song", 200_000.0)
    val started = CountDownLatch(1)
    val interrupted = CountDownLatch(1)
    Thread {
      assertTrue(lookup.begin())
      started.countDown()
      try {
        Thread.sleep(10_000)
      } catch (_: InterruptedException) {
        interrupted.countDown()
      } finally {
        lookup.end()
      }
    }.start()
    assertTrue(started.await(5, TimeUnit.SECONDS))
    assertTrue(lookups.cancel("Artist", "Song", 200_000.0))
    assertTrue(interrupted.await(5, TimeUnit.SECONDS))
  }

  @Test
  fun aLookupCancelledWhileQueuedNeverStarts() {
    val lookups = PlayLookups()
    val lookup = lookups.register("Artist", "Song", 0.0)
    assertTrue(lookups.cancel("Artist", "Song", 0.0))
    assertFalse(lookup.begin())
  }

  @Test
  fun cancellingTouchesOnlyThatSongAndNothingFinished() {
    val lookups = PlayLookups()
    val other = lookups.register("Artist", "Other", 0.0)
    assertFalse(lookups.cancel("Artist", "Song", 0.0))
    assertTrue(other.begin())
    other.end()
    assertFalse(lookups.cancel("Artist", "Other", 0.0))
    assertFalse(Thread.currentThread().isInterrupted)
  }

  @Test
  fun anOlderLookupEndingLeavesItsReplacementCancellable() {
    val lookups = PlayLookups()
    val older = lookups.register("Artist", "Song", 0.0)
    val newer = lookups.register("Artist", "Song", 0.0)
    assertTrue(older.begin())
    older.end()
    assertTrue(lookups.cancel("Artist", "Song", 0.0))
    assertFalse(newer.begin())
  }
}
