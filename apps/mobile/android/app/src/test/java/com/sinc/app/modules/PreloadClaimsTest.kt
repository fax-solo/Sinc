package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PreloadClaimsTest {

  @Test
  fun `only one claim per uri`() {
    val claims = PreloadClaims()
    assertNotNull(claims.claim("https://a"))
    assertNull(claims.claim("https://a"))
    assertEquals(1, claims.pendingCount())
  }

  @Test
  fun `cancel invalidates the old token`() {
    val claims = PreloadClaims()
    val token = claims.claim("https://a")!!
    assertTrue(claims.isCurrent("https://a", token))

    assertTrue(claims.cancel("https://a"))

    assertFalse(claims.isCurrent("https://a", token))
    assertEquals(0, claims.pendingCount())
  }

  @Test
  fun `re-claiming after cancel gives a new token and the old task stays stale`() {
    val claims = PreloadClaims()
    val first = claims.claim("https://a")!!
    claims.cancel("https://a")
    val second = claims.claim("https://a")!!

    assertNotEquals(first, second)
    assertFalse(claims.isCurrent("https://a", first))
    assertTrue(claims.isCurrent("https://a", second))
  }

  @Test
  fun `release only clears the owning token`() {
    val claims = PreloadClaims()
    val first = claims.claim("https://a")!!
    claims.cancel("https://a")
    val second = claims.claim("https://a")!!

    // The old task finishing late must not release the new claim.
    claims.release("https://a", first)
    assertTrue(claims.isCurrent("https://a", second))

    claims.release("https://a", second)
    assertEquals(0, claims.pendingCount())
  }

  @Test
  fun `cancelAll drops every claim`() {
    val claims = PreloadClaims()
    val a = claims.claim("https://a")!!
    val b = claims.claim("https://b")!!

    assertEquals(setOf("https://a", "https://b"), claims.cancelAll().toSet())
    assertFalse(claims.isCurrent("https://a", a))
    assertFalse(claims.isCurrent("https://b", b))
    assertEquals(0, claims.pendingCount())
  }
}
