package com.sinc.app.modules

import java.util.concurrent.ConcurrentHashMap

/**
 * Play lookups that are waiting or running, so skipping a song can stop its
 * lookup instead of leaving yt-dlp processes busy for a song nobody will hear.
 *
 * Pure Kotlin so the lifecycle rules are unit-tested without Android.
 */
internal class PlayLookups {

  inner class Lookup internal constructor(private val key: String) {
    private var thread: Thread? = null
    private var cancelled = false

    /** Claims the current thread; false when it was cancelled while queued. */
    @Synchronized
    fun begin(): Boolean {
      if (cancelled) return false
      thread = Thread.currentThread()
      return true
    }

    /** Must follow every successful [begin]. A late interrupt goes no further. */
    fun end() {
      synchronized(this) {
        thread = null
        if (cancelled) Thread.interrupted()
      }
      running.remove(key, this)
    }

    @Synchronized
    internal fun cancel() {
      cancelled = true
      thread?.interrupt()
    }
  }

  private val running = ConcurrentHashMap<String, Lookup>()

  fun register(artist: String, title: String, durationMs: Double): Lookup {
    val key = keyOf(artist, title, durationMs)
    return Lookup(key).also { running[key] = it }
  }

  /** @return true when a lookup for this song was still pending. */
  fun cancel(artist: String, title: String, durationMs: Double): Boolean {
    val lookup = running.remove(keyOf(artist, title, durationMs)) ?: return false
    lookup.cancel()
    return true
  }

  private fun keyOf(artist: String, title: String, durationMs: Double): String =
    "$artist\u001f$title\u001f${durationMs.toLong()}"
}
