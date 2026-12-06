package com.sinc.app.modules

import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttemptOwnershipTest {

  @Test
  fun staleEndCannotRemoveNewerAttempt() {
    val ownership = AttemptOwnership()
    val state = AtomicLong()
    val old = ownership.begin("job") { state.set(it) }
    val new = ownership.begin("job") { state.set(it) }

    var removed = false
    assertFalse(
      ownership.end("job", old) {
        removed = true
      }
    )
    assertFalse(removed)
    assertEquals(new, state.get())
    assertTrue(ownership.isCurrent("job", new))
  }

  @Test
  fun concurrentBeginAndStaleEndNeverRemoveTheNewerAttempt() {
    val executor = Executors.newFixedThreadPool(2)
    try {
      repeat(500) {
        val ownership = AttemptOwnership()
        val current = AtomicLong()
        val old = ownership.begin("job") { current.set(it) }
        val newGeneration = AtomicLong()
        val failure = AtomicReference<Throwable?>()
        val barrier = CyclicBarrier(2)

        val retry = executor.submit {
          try {
            barrier.await(5, TimeUnit.SECONDS)
            newGeneration.set(ownership.begin("job") { current.set(it) })
          } catch (t: Throwable) {
            failure.compareAndSet(null, t)
          }
        }
        val settleOld = executor.submit {
          try {
            barrier.await(5, TimeUnit.SECONDS)
            ownership.end("job", old) {
              // The callback runs inside the ownership lock. If begin() has
              // already installed the newer generation, removing here would
              // be exactly the stale-attempt bug.
              if (current.get() != old) {
                throw AssertionError("stale end removed generation ${current.get()} (old=$old)")
              }
            }
          } catch (t: Throwable) {
            failure.compareAndSet(null, t)
          }
        }
        retry.get(10, TimeUnit.SECONDS)
        settleOld.get(10, TimeUnit.SECONDS)
        failure.get()?.let { throw it }
        assertEquals(newGeneration.get(), current.get())
        assertTrue(ownership.isCurrent("job", newGeneration.get()))
      }
    } finally {
      executor.shutdownNow()
    }
  }

  @Test
  fun concurrentDuplicateEndsHaveExactlyOneWinner() {
    val ownership = AttemptOwnership()
    val generation = ownership.begin("job") {}
    val removals = AtomicInteger(0)
    val start = CountDownLatch(1)
    val done = CountDownLatch(8)
    val executor = Executors.newFixedThreadPool(8)
    try {
      repeat(8) {
        executor.execute {
          start.await()
          ownership.end("job", generation) { removals.incrementAndGet() }
          done.countDown()
        }
      }
      start.countDown()
      assertTrue(done.await(10, TimeUnit.SECONDS))
      assertEquals(1, removals.get())
      assertNull(ownership.current("job"))
    } finally {
      executor.shutdownNow()
    }
  }

  @Test
  fun claimAndStaleEndCompeteForOneOwnership() {
    val executor = Executors.newFixedThreadPool(2)
    try {
      repeat(500) {
        val ownership = AttemptOwnership()
        val generation = ownership.begin("job") {}
        val removals = AtomicInteger(0)
        val barrier = CyclicBarrier(2)
        val failure = AtomicReference<Throwable?>()

        val claim = executor.submit {
          try {
            barrier.await(5, TimeUnit.SECONDS)
            ownership.claim("job") { removals.incrementAndGet() }
          } catch (t: Throwable) {
            failure.compareAndSet(null, t)
          }
        }
        val staleEnd = executor.submit {
          try {
            barrier.await(5, TimeUnit.SECONDS)
            ownership.end("job", generation) { removals.incrementAndGet() }
          } catch (t: Throwable) {
            failure.compareAndSet(null, t)
          }
        }
        claim.get(10, TimeUnit.SECONDS)
        staleEnd.get(10, TimeUnit.SECONDS)
        failure.get()?.let { throw it }
        // Either claim or end owns the removal, never both.
        assertEquals(1, removals.get())
        assertNull(ownership.current("job"))
      }
    } finally {
      executor.shutdownNow()
    }
  }

  @Test
  fun transferKeepsTheGenerationAndEndStillOwnsIt() {
    val ownership = AttemptOwnership()
    var location = "active"
    val generation = ownership.begin("job") {}
    assertEquals(
      generation,
      ownership.transfer("job") {
        location = "paused"
        true
      }
    )
    assertEquals("paused", location)
    assertTrue(ownership.isCurrent("job", generation))

    var removed = false
    assertTrue(ownership.end("job", generation) { removed = true })
    assertTrue(removed)
    assertFalse(ownership.isCurrent("job", generation))
  }
}
