package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class SincPieceDownloadTest {
  private val address =
    "https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1&itag=140&mime=audio%2Fmp4" +
      "&clen=2621440&dur=161.9&lmt=17"

  @Test
  fun readsWhatIsNeededFromTheAddress() {
    val source = SincPieceDownload.sourceOf(address)!!
    assertEquals(2_621_440L, source.length)
    assertEquals("m4a", source.extension)
    // A new address of the same file continues the old download.
    val renewed = SincPieceDownload.sourceOf(address.replace("expire=1", "expire=2"))!!
    assertEquals(source.key, renewed.key)
  }

  @Test
  fun leavesOtherAddressesToTheTool() {
    assertNull(SincPieceDownload.sourceOf(address.replace("audio%2Fmp4", "video%2Fmp4")))
    assertNull(SincPieceDownload.sourceOf(address.replace("clen=2621440&", "")))
    assertNull(SincPieceDownload.sourceOf(address.replace("googlevideo.com", "example.com")))
    assertNull(SincPieceDownload.sourceOf("https://youtu.be/abcdefghijk"))
  }

  @Test
  fun coversTheWholeFileOnce() {
    val mebibyte = SincPieceDownload.PIECE_BYTES
    assertEquals(
      listOf(0L..mebibyte - 1, mebibyte..2 * mebibyte - 1, 2 * mebibyte..2_621_439L),
      SincPieceDownload.pieces(2_621_440L),
    )
    assertEquals(listOf(0L..mebibyte - 1), SincPieceDownload.pieces(mebibyte))
  }

  @Test
  fun sharesAFewConnectionsBetweenAllSongs() {
    val running = AtomicInteger()
    val most = AtomicInteger()
    val workers = List(30) {
      thread {
        SincPieceDownload.withConnection({ false }) {
          most.accumulateAndGet(running.incrementAndGet(), ::maxOf)
          Thread.sleep(10)
          running.decrementAndGet()
        }
      }
    }
    workers.forEach { it.join() }
    assertTrue("${most.get()} at once", most.get() in 2..12)
  }

  @Test
  fun continuesOnlyTheSameFile() {
    assertEquals(setOf(0, 2), SincPieceDownload.finished("a\n0\n2\n9\nx", "a", 3))
    assertEquals(emptySet<Int>(), SincPieceDownload.finished("a\n0", "b", 3))
    assertEquals(emptySet<Int>(), SincPieceDownload.finished(null, "a", 3))
  }
}
