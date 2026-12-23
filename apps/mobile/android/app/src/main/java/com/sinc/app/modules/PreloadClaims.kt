package com.sinc.app.modules

/**
 * Ownership tokens for background preloads.
 *
 * A task may only touch the network/cache while it still owns its URI. A
 * cancellation (queue change, next-track change, stop, release) removes the
 * claim, so a task that was still queued can never start, and a running task
 * can notice between cache blocks that it lost ownership. Re-requesting the
 * same URI gets a fresh token; the old task stays invalid even though the URI
 * is pending again.
 *
 * Pure Kotlin so the lifecycle rules are unit-tested without Android.
 */
internal class PreloadClaims {

  private val pending = LinkedHashMap<String, Long>()
  private var nextToken = 0L

  /** @return the ownership token, or null when the URI is already claimed. */
  @Synchronized
  fun claim(uri: String): Long? {
    if (pending.containsKey(uri)) return null
    val token = ++nextToken
    pending[uri] = token
    return token
  }

  /** True while [token] is still the current owner of [uri]. */
  @Synchronized
  fun isCurrent(uri: String, token: Long): Boolean = pending[uri] == token

  /** Releases ownership if this task still owns the URI. */
  @Synchronized
  fun release(uri: String, token: Long) {
    if (pending[uri] == token) pending.remove(uri)
  }

  /** @return true when a claim existed and was dropped. */
  @Synchronized
  fun cancel(uri: String): Boolean = pending.remove(uri) != null

  /** Drops every claim; returns the cancelled URIs. */
  @Synchronized
  fun cancelAll(): List<String> {
    val uris = pending.keys.toList()
    pending.clear()
    return uris
  }

  @Synchronized
  fun pendingCount(): Int = pending.size
}
