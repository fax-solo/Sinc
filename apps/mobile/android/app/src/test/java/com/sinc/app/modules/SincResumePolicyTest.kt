package com.sinc.app.modules

import com.sinc.app.modules.SincResumePolicy.PartIdentity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SincResumePolicyTest {

  private fun identity(
    url: String = "https://cdn.test/song.mp3",
    etag: String? = "\"abc\"",
    lastModified: String? = null,
    total: Long = 3_000L,
  ) = PartIdentity(url, etag, lastModified, total)

  @Test
  fun `resumes with a matching URL and ETag`() {
    val decision = SincResumePolicy.canResume(1_000L, identity(), "https://cdn.test/song.mp3")
    assertTrue(decision.allowed)
  }

  @Test
  fun `resumes with only a last-modified validator or a known length`() {
    assertTrue(
      SincResumePolicy.canResume(
        1_000L,
        identity(etag = null, lastModified = "Wed, 21 Oct 2026 07:28:00 GMT"),
        "https://cdn.test/song.mp3",
      ).allowed
    )
    assertTrue(
      SincResumePolicy.canResume(
        1_000L,
        identity(etag = null, total = 3_000L),
        "https://cdn.test/song.mp3",
      ).allowed
    )
  }

  @Test
  fun `never resumes a different URL`() {
    val decision = SincResumePolicy.canResume(1_000L, identity(), "https://cdn.test/other.mp3")
    assertFalse(decision.allowed)
    assertEquals("source URL changed", decision.reason)
  }

  @Test
  fun `never resumes without identity or with an empty part`() {
    assertFalse(SincResumePolicy.canResume(1_000L, null, "https://cdn.test/song.mp3").allowed)
    assertFalse(SincResumePolicy.canResume(0L, identity(), "https://cdn.test/song.mp3").allowed)
    assertFalse(
      SincResumePolicy.canResume(
        1_000L,
        identity(etag = null, total = 0L),
        "https://cdn.test/song.mp3",
      ).allowed
    )
  }

  @Test
  fun `rejects a 206 that starts at the wrong offset`() {
    val decision = SincResumePolicy.validatePartialResponse(1_000L, 900L, 3_000L, identity())
    assertFalse(decision.allowed)
  }

  @Test
  fun `rejects a 206 without a usable range`() {
    assertFalse(SincResumePolicy.validatePartialResponse(1_000L, null, 3_000L, identity()).allowed)
  }

  @Test
  fun `rejects a resume when the remote length changed`() {
    val decision = SincResumePolicy.validatePartialResponse(1_000L, 1_000L, 5_000L, identity())
    assertFalse(decision.allowed)
  }

  @Test
  fun `accepts a matching 206`() {
    assertTrue(
      SincResumePolicy.validatePartialResponse(1_000L, 1_000L, 3_000L, identity()).allowed
    )
  }

  @Test
  fun `zero-byte and truncated bodies are failures`() {
    assertFalse(SincResumePolicy.validateCompletedBody(0L, 0L, 3_000L).allowed)
    assertFalse(SincResumePolicy.validateCompletedBody(2_000L, 2_000L, 3_000L).allowed)
    assertTrue(SincResumePolicy.validateCompletedBody(3_000L, 3_000L, 3_000L).allowed)
    // Unknown total: a non-empty body is the best available evidence.
    assertTrue(SincResumePolicy.validateCompletedBody(1_234L, 1_234L, -1L).allowed)
  }
}
