package com.sinc.app.modules

import androidx.media3.common.Player
import com.sinc.app.modules.PlaybackDecisions.LoadAction
import com.sinc.app.modules.PlaybackDecisions.NextAction
import com.sinc.app.modules.PlaybackDecisions.StreamKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackDecisionsTest {

  // ---- load planning -------------------------------------------------------

  @Test
  fun `automatic next-track transition reuses the current item`() {
    // Media3 already advanced A -> B; JS asks for B.
    assertEquals(
      LoadAction.REUSE_CURRENT,
      PlaybackDecisions.planLoad(currentId = "B", nextId = "C", trackId = "B", currentHasError = false),
    )
  }

  @Test
  fun `manual next promotes the prepared item`() {
    assertEquals(
      LoadAction.PROMOTE_NEXT,
      PlaybackDecisions.planLoad(currentId = "A", nextId = "B", trackId = "B", currentHasError = false),
    )
  }

  @Test
  fun `manual previous rebuilds when the target is behind`() {
    assertEquals(
      LoadAction.REBUILD,
      PlaybackDecisions.planLoad(currentId = "B", nextId = "C", trackId = "A", currentHasError = false),
    )
  }

  @Test
  fun `repeat one keeps the current source`() {
    assertEquals(
      LoadAction.REUSE_CURRENT,
      PlaybackDecisions.planLoad(currentId = "A", nextId = null, trackId = "A", currentHasError = false),
    )
  }

  @Test
  fun `an errored current item is rebuilt instead of reused`() {
    // Expired stream URL: same id, but the current source must be replaced.
    assertEquals(
      LoadAction.REBUILD,
      PlaybackDecisions.planLoad(currentId = "A", nextId = "B", trackId = "A", currentHasError = true),
    )
  }

  // ---- next preparation ----------------------------------------------------

  @Test
  fun `prepared next is kept when id and uri match`() {
    assertEquals(
      NextAction.KEEP,
      PlaybackDecisions.planNext("A", "B", "https://b", "B", "https://b"),
    )
  }

  @Test
  fun `changed url replaces instead of stacking a duplicate`() {
    assertEquals(
      NextAction.REPLACE,
      PlaybackDecisions.planNext("A", "B", "https://b-old", "B", "https://b-new"),
    )
  }

  @Test
  fun `reordered next is replaced`() {
    assertEquals(
      NextAction.REPLACE,
      PlaybackDecisions.planNext("A", "C", "https://c", "B", "https://b"),
    )
  }

  @Test
  fun `removed next leaves an empty slot to append`() {
    assertEquals(
      NextAction.APPEND,
      PlaybackDecisions.planNext("A", null, null, "B", "https://b"),
    )
  }

  @Test
  fun `never queues a duplicate of the current item`() {
    assertEquals(
      NextAction.IGNORE,
      PlaybackDecisions.planNext("A", "B", "https://b", "A", "https://a"),
    )
  }

  @Test
  fun `no current item ignores preparation`() {
    assertEquals(
      NextAction.IGNORE,
      PlaybackDecisions.planNext(null, null, null, "B", "https://b"),
    )
  }

  // ---- completion events ---------------------------------------------------

  @Test
  fun `auto transition reports the finished track`() {
    assertTrue(
      PlaybackDecisions.shouldReportCompletion(
        Player.MEDIA_ITEM_TRANSITION_REASON_AUTO,
        "A",
        "B",
      )
    )
  }

  @Test
  fun `manual transition does not report a completion`() {
    assertFalse(
      PlaybackDecisions.shouldReportCompletion(
        Player.MEDIA_ITEM_TRANSITION_REASON_SEEK,
        "A",
        "B",
      )
    )
  }

  @Test
  fun `playlist change does not report a completion`() {
    assertFalse(
      PlaybackDecisions.shouldReportCompletion(
        Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED,
        "A",
        "B",
      )
    )
  }

  @Test
  fun `same id transition does not report twice`() {
    assertFalse(
      PlaybackDecisions.shouldReportCompletion(
        Player.MEDIA_ITEM_TRANSITION_REASON_AUTO,
        "A",
        "A",
      )
    )
  }

  // ---- stream kinds --------------------------------------------------------

  @Test
  fun `hls detected by extension and mime type`() {
    assertEquals(StreamKind.HLS, PlaybackDecisions.streamKind("https://x/y.m3u8", null))
    assertEquals(
      StreamKind.HLS,
      PlaybackDecisions.streamKind("https://x/y", "application/vnd.apple.mpegurl"),
    )
  }

  @Test
  fun `progressive is the default`() {
    assertEquals(StreamKind.PROGRESSIVE, PlaybackDecisions.streamKind("https://x/y", "audio/mp4"))
    assertEquals(StreamKind.PROGRESSIVE, PlaybackDecisions.streamKind("https://x/y", null))
  }
}
