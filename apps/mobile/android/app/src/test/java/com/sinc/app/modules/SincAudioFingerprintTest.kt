package com.sinc.app.modules

import java.io.File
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
}
