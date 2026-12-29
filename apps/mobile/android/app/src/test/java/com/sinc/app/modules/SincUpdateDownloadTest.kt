package com.sinc.app.modules

import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlin.random.Random
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class SincUpdateDownloadTest {
  private val apk = Random(7).nextBytes(500_000)
  private val sha = MessageDigest.getInstance("SHA-256").digest(apk).joinToString("") { "%02x".format(it) }
  private lateinit var dir: File
  private lateinit var server: ServerSocket
  private lateinit var release: SincRelease

  /** The Range header of every request, in order. */
  private val ranges = CopyOnWriteArrayList<String?>()
  /** How many bytes each answer sends before the connection dies; missing means all. */
  private val cutAfter = CopyOnWriteArrayList<Int>()
  private var supportsRanges = true
  private var status = 200

  @Before
  fun setUp() {
    dir = Files.createTempDirectory("sinc-update-test").toFile()
    server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    release = SincRelease("http://127.0.0.1:${server.localPort}/sinc.apk", sha, "9.1.0")
    thread(isDaemon = true) {
      while (!server.isClosed) runCatching { answer() }
    }
  }

  @After
  fun tearDown() {
    server.close()
    dir.deleteRecursively()
  }

  private fun answer() = server.accept().use { socket ->
    val lines = generateSequence(socket.getInputStream().bufferedReader()::readLine)
      .takeWhile { it.isNotEmpty() }.toList()
    val range = lines.firstOrNull { it.startsWith("Range:") }?.substringAfter(": ")
    val request = ranges.size
    ranges.add(range)
    val from = if (supportsRanges) range?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0 else 0
    val out = socket.getOutputStream()
    val head = when {
      status != 200 -> "HTTP/1.1 $status No\r\nContent-Length: 0"
      from >= apk.size -> "HTTP/1.1 416 No\r\nContent-Range: bytes */${apk.size}\r\nContent-Length: 0"
      from > 0 ->
        "HTTP/1.1 206 Partial\r\nContent-Range: bytes $from-${apk.size - 1}/${apk.size}\r\n" +
          "Content-Length: ${apk.size - from}"
      else -> "HTTP/1.1 200 OK\r\nContent-Length: ${apk.size}"
    }
    out.write("$head\r\nConnection: close\r\n\r\n".toByteArray())
    if (status == 200 && from < apk.size) {
      val count = minOf(cutAfter.getOrNull(request) ?: apk.size, apk.size - from)
      out.write(apk, from, count)
    }
    out.flush()
  }

  private fun download(
    retries: Int = 3,
    onProgress: (String, Long, Long) -> Unit = { _, _, _ -> },
  ) = SincUpdateDownload(OkHttpClient(), release, dir, LongArray(retries) { 10 }, onProgress)

  private val part get() = SincUpdateDownload.partFile(dir, release)

  @Test
  fun aLostConnectionContinuesWhereItStopped() {
    cutAfter.add(200_000)
    val phases = CopyOnWriteArrayList<String>()
    val file = download { phase, _, _ -> phases.add(phase) }.run()
    assertArrayEquals(apk, file.readBytes())
    assertEquals(listOf(null, "bytes=200000-"), ranges.toList())
    assertTrue("waiting" in phases)
    assertFalse(part.exists())
  }

  @Test
  fun aClosedAppContinuesOnTheNextStart() {
    cutAfter.add(150_000)
    assertThrows(java.io.IOException::class.java) { download(retries = 0).run() }
    assertEquals(150_000L, part.length())
    assertArrayEquals(apk, download().run().readBytes())
    assertEquals("bytes=150000-", ranges.last())
  }

  @Test
  fun cancelStopsAndKeepsThePartForTheCaller() {
    lateinit var running: SincUpdateDownload
    running = download { _, bytes, _ -> if (bytes > 100_000) running.stop() }
    assertThrows(SincUpdateDownload.Cancelled::class.java) { running.run() }
    assertTrue(part.length() in 1 until apk.size)
  }

  @Test
  fun aFullPartIsOnlyChecked() {
    part.writeBytes(apk)
    assertArrayEquals(apk, download().run().readBytes())
  }

  @Test
  fun aDamagedPartIsFetchedAgain() {
    part.writeBytes(ByteArray(1_000))
    assertArrayEquals(apk, download().run().readBytes())
    assertEquals(listOf("bytes=1000-", null), ranges.toList())
  }

  @Test
  fun aServerWithoutRangesStartsOver() {
    supportsRanges = false
    part.writeBytes(apk.copyOf(1_000))
    assertArrayEquals(apk, download().run().readBytes())
  }

  @Test
  fun aWrongFileIsNeverOffered() {
    release = release.copy(sha256 = "0".repeat(64))
    assertThrows(SincUpdateDownload.WrongChecksum::class.java) { download().run() }
    assertEquals(0, dir.listFiles()!!.size)
  }

  @Test
  fun aRefusalIsNotRepeatedAndKeepsThePart() {
    status = 404
    part.writeBytes(apk.copyOf(1_000))
    assertThrows(java.io.IOException::class.java) { download().run() }
    assertEquals(1, ranges.size)
    assertEquals(1_000L, part.length())
  }

  @Test
  fun aFinishedFileNeedsNoServer() {
    val file = SincUpdateDownload.apkFile(dir, release).apply { writeBytes(apk) }
    assertEquals(file, download().run())
    assertEquals(0, ranges.size)
  }

  @Test
  fun onlyNewerVersionsAreKept() {
    val names = listOf(
      "sinc-0.7.0-0123456789abcdef.apk.part",
      "sinc-0.10.0-0123456789abcdef.apk",
      "sinc-0.6.1-0123456789abcdef.apk.part",
      "sinc-0.6.0-0123456789abcdef.apk",
      "download.part",
    )
    val old = SincUpdateDownload.outdated(names.map { File(dir, it) }, "0.6.1").map { it.name }
    assertEquals(names.drop(2), old)
  }
}
