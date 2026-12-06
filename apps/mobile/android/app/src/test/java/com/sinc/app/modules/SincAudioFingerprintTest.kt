package com.sinc.app.modules

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SincAudioFingerprintTest {

  private fun withBytes(bytes: ByteArray, block: (File) -> Unit) {
    val file = File.createTempFile("sinc-preview", ".audio")
    try {
      file.writeBytes(bytes)
      block(file)
    } finally {
      file.delete()
    }
  }

  private fun padding(size: Int): ByteArray = ByteArray(size) { 0x20 }

  private fun tempAudio(prefix: String = "sinc-audio"): File =
    File.createTempFile(prefix, ".audio").apply { writeBytes("ID3".toByteArray() + padding(32)) }

  private val referenceSamples = shortArrayOf(1, 2, 3, 4)
  private val fullSamples = shortArrayOf(5, 6, 7, 8)
  private val referenceHashes =
    List(SincFingerprint.MIN_REFERENCE_HASHES + 10) { SincFingerprint.Hash(it.toLong(), it) }
  private val fullHashes = List(20) { SincFingerprint.Hash(1000L + it, it) }

  private fun engine(
    fetch: (String, File) -> PreviewFetch,
    decode: (File, Int) -> ShortArray?,
    isAudio: (File) -> Boolean = { true },
    accepted: Boolean = true,
  ): VerificationEngine =
    VerificationEngine(
      fetchPreview = fetch,
      decodeSamples = decode,
      isAudioFile = isAudio,
      fingerprint = { samples ->
        if (samples === referenceSamples) referenceHashes else fullHashes
      },
      match = { reference, full ->
        SincFingerprint.Match(
          matches = 20,
          referenceHashes = reference.size.coerceAtLeast(full.size),
          offsetFrames = 0,
        )
      },
      isMatch = { accepted },
    )

  @Test
  fun acceptsKnownAudioContainerMagic() {
    withBytes("ID3".toByteArray() + padding(32)) {
      assertTrue(SincAudioFingerprint.looksLikeAudio(it))
    }
    withBytes(byteArrayOf(0xFF.toByte(), 0xFB.toByte(), 0x90.toByte(), 0x64.toByte()) + padding(32)) {
      assertTrue(SincAudioFingerprint.looksLikeAudio(it))
    }
    withBytes("OggS".toByteArray() + padding(32)) {
      assertTrue(SincAudioFingerprint.looksLikeAudio(it))
    }
    withBytes("fLaC".toByteArray() + padding(32)) {
      assertTrue(SincAudioFingerprint.looksLikeAudio(it))
    }
    withBytes(
      byteArrayOf(0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4D, 0x34, 0x41, 0x20) + padding(32)
    ) {
      assertTrue(SincAudioFingerprint.looksLikeAudio(it))
    }
  }

  @Test
  fun rejectsHtmlAndJsonErrorBodiesCachedAsAudio() {
    withBytes("<!DOCTYPE html><html><body>CDN error</body></html>".toByteArray()) {
      assertFalse(SincAudioFingerprint.looksLikeAudio(it))
    }
    withBytes("{\"error\":\"preview unavailable\"}".toByteArray()) {
      assertFalse(SincAudioFingerprint.looksLikeAudio(it))
    }
    withBytes(ByteArray(4)) {
      assertFalse(SincAudioFingerprint.looksLikeAudio(it))
    }
  }

  @Test
  fun previewHttpFailureIsReportedAsFetchFailure() {
    val download = tempAudio("download")
    try {
      val verification = engine(
        fetch = { _, _ -> PreviewFetch(null, "HTTP 503") },
        decode = { _, _ -> error("decode must not run without a preview") },
      ).verify(download, "https://preview.test/x.mp3", File("/tmp"))
      assertEquals(SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED, verification.status)
    } finally {
      download.delete()
    }
  }

  @Test
  fun expiredOrUndecodableCachedPreviewIsRefreshed() {
    val download = tempAudio("download")
    val cached = tempAudio("cached-preview")
    val fresh = tempAudio("fresh-preview")
    val fetches = AtomicInteger()
    var previewDecodes = 0
    try {
      val verification = engine(
        fetch = { _, _ ->
          if (fetches.getAndIncrement() == 0) PreviewFetch(cached, null)
          else PreviewFetch(fresh, null)
        },
        decode = { file, _ ->
          when {
            file === download -> fullSamples
            else -> {
              previewDecodes += 1
              if (previewDecodes == 1) null else referenceSamples
            }
          }
        },
      ).verify(download, "https://preview.test/expired.mp3", File("/tmp"))

      assertEquals(SincAudioFingerprint.Status.AUDIO_MATCHED, verification.status)
      assertEquals(2, fetches.get())
      assertFalse(cached.exists())
    } finally {
      download.delete()
      cached.delete()
      fresh.delete()
    }
  }

  @Test
  fun invalidHtmlOrJsonPreviewIsRejectedBeforeDecoding() {
    for (body in listOf("<!DOCTYPE html><html>error</html>", "{\"error\":\"nope\"}")) {
      val download = tempAudio("download")
      val bogus = File.createTempFile("bogus-preview", ".audio").apply { writeText(body) }
      val decodeCalls = AtomicInteger()
      try {
        val verification = engine(
          fetch = { _, _ -> PreviewFetch(bogus, null) },
          decode = { _, _ ->
            decodeCalls.incrementAndGet()
            referenceSamples
          },
          isAudio = { SincAudioFingerprint.looksLikeAudio(it) },
        ).verify(download, "https://preview.test/bogus.mp3", File("/tmp"))
        assertEquals(SincAudioFingerprint.Status.PREVIEW_FETCH_FAILED, verification.status)
        assertEquals(0, decodeCalls.get())
      } finally {
        download.delete()
        bogus.delete()
      }
    }
  }

  @Test
  fun previewDecoderFailureIsNotAMismatch() {
    val download = tempAudio("download")
    try {
      val verification = engine(
        fetch = { _, _ -> PreviewFetch(tempAudio("preview"), null) },
        decode = { _, _ -> null },
      ).verify(download, "https://preview.test/undecodable.mp3", File("/tmp"))
      assertEquals(SincAudioFingerprint.Status.PREVIEW_DECODE_FAILED, verification.status)
    } finally {
      download.delete()
    }
  }

  @Test
  fun fullDownloadDecoderFailureIsNotAMismatch() {
    val download = tempAudio("download")
    try {
      val verification = engine(
        fetch = { _, _ -> PreviewFetch(tempAudio("preview"), null) },
        decode = { file, _ ->
          if (file === download) null else referenceSamples
        },
      ).verify(download, "https://preview.test/full-decode.mp3", File("/tmp"))
      assertEquals(
        SincAudioFingerprint.Status.DOWNLOAD_AUDIO_DECODE_FAILED,
        verification.status,
      )
    } finally {
      download.delete()
    }
  }

  @Test
  fun successfulDecodeReportsAudioMatch() {
    val download = tempAudio("download")
    try {
      val verification = engine(
        fetch = { _, _ -> PreviewFetch(tempAudio("preview"), null) },
        decode = { file, _ -> if (file === download) fullSamples else referenceSamples },
      ).verify(download, "https://preview.test/match.mp3", File("/tmp"))
      assertEquals(SincAudioFingerprint.Status.AUDIO_MATCHED, verification.status)
      assertEquals(20, verification.matches)
    } finally {
      download.delete()
    }
  }

  @Test
  fun audioMismatchIsDistinctFromDecoderFailure() {
    val download = tempAudio("download")
    try {
      val verification = engine(
        fetch = { _, _ -> PreviewFetch(tempAudio("preview"), null) },
        decode = { file, _ -> if (file === download) fullSamples else referenceSamples },
        accepted = false,
      ).verify(download, "https://preview.test/mismatch.mp3", File("/tmp"))
      assertEquals(SincAudioFingerprint.Status.AUDIO_MISMATCH, verification.status)
    } finally {
      download.delete()
    }
  }

  @Test
  fun concurrentVerificationsDoNotSharePerAttemptState() {
    val shared = engine(
      fetch = { _, _ -> PreviewFetch(tempAudio("preview"), null) },
      decode = { file, _ ->
        if (file.name.startsWith("preview") || file.name.contains("preview")) {
          referenceSamples
        } else {
          fullSamples
        }
      },
    )
    val pool = Executors.newFixedThreadPool(8)
    val start = CountDownLatch(1)
    val downloads = (1..16).map { tempAudio("download") }
    try {
      val futures = downloads.map { download ->
        pool.submit<SincAudioFingerprint.Status> {
          start.await()
          shared.verify(download, "https://preview.test/concurrent.mp3", File("/tmp")).status
        }
      }
      start.countDown()
      futures.forEach { future ->
        assertEquals(SincAudioFingerprint.Status.AUDIO_MATCHED, future.get(10, TimeUnit.SECONDS))
      }
    } finally {
      pool.shutdownNow()
      downloads.forEach { it.delete() }
    }
  }
}
