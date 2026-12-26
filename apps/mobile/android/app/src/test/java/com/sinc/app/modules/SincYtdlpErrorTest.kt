package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SincYtdlpErrorTest {

  @Test
  fun `keeps the error line when stderr ends with blank lines`() {
    val stderr = "WARNING: falling back to another client\n" +
      "ERROR: [youtube] abc123: Video unavailable\n\n"
    assertEquals(
      "yt-dlp exit 1: ERROR: [youtube] abc123: Video unavailable",
      SincYtdlpError.describe(stderr, 1)
    )
  }

  @Test
  fun `prefers the last ERROR line over trailing non-error noise`() {
    val stderr = "ERROR: Sign in to confirm you're not a bot\n" +
      "Waiting 30 seconds before retrying\n"
    assertEquals(
      "yt-dlp exit 1: ERROR: Sign in to confirm you're not a bot",
      SincYtdlpError.describe(stderr, 1)
    )
  }

  @Test
  fun `falls back to the last non-blank line`() {
    assertEquals(
      "yt-dlp exit 2: some warning",
      SincYtdlpError.describe("some warning\n", 2)
    )
  }

  @Test
  fun `keeps the exit code when stderr is empty`() {
    assertEquals("yt-dlp exit 3 (no error output)", SincYtdlpError.describe("\n \n", 3))
  }

  @Test
  fun `keeps the reason when the audio address is very long`() {
    val stderr = "ERROR: [generic] videoplayback?expire=1&sig=${"x".repeat(1100)}: " +
      "Unable to download webpage: HTTP Error 403: Forbidden"
    val message = SincYtdlpError.describe(stderr, 1)
    assertEquals(
      "yt-dlp exit 1: ERROR: [generic] videoplayback: " +
        "Unable to download webpage: HTTP Error 403: Forbidden",
      message
    )
    assertTrue(SincYtdlpError.isRefused(message))
  }

  @Test
  fun `only a refusal counts as refused`() {
    assertFalse(SincYtdlpError.isRefused(null))
    assertFalse(SincYtdlpError.isRefused("yt-dlp exit 1: ERROR: HTTP Error 404: Not Found"))
    assertFalse(SincYtdlpError.isRefused("yt-dlp timed out"))
  }

  @Test
  fun `truncates very long error lines`() {
    val message = SincYtdlpError.describe("ERROR: " + "x".repeat(500), 1)
    assertTrue(message.length <= "yt-dlp exit 1: ".length + 300)
    assertTrue(message.startsWith("yt-dlp exit 1: ERROR: "))
  }
}
