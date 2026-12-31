package com.sinc.app.modules

import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SincOggTagsTest {
  @get:Rule
  val folder = TemporaryFolder()

  private val fields = mapOf("TITLE" to "تملي معاك", "ARTIST" to "Amr Diab", "ALBUM" to "A = B")

  /** Bit by bit, as the Ogg document describes it. */
  private fun checksum(bytes: ByteArray): Int {
    var value = 0
    for (byte in bytes) {
      for (bit in 7 downTo 0) {
        val out = (value ushr 31) xor ((byte.toInt() ushr bit) and 1)
        value = (value shl 1) xor (if (out == 1) 0x04C11DB7 else 0)
      }
    }
    return value
  }

  private fun int(value: Int) = ByteArray(4) { (value ushr (8 * it)).toByte() }

  private fun page(sequence: Int, body: ByteArray, laces: List<Int>, type: Int = 0, position: Long = 0): ByteArray {
    val page = "OggS".toByteArray() + byteArrayOf(0, type.toByte()) +
      ByteArray(8) { (position ushr (8 * it)).toByte() } + int(77) + int(sequence) + int(0) +
      byteArrayOf(laces.size.toByte()) + ByteArray(laces.size) { laces[it].toByte() } + body
    int(checksum(page)).copyInto(page, 22)
    return page
  }

  private fun laces(size: Int) = List(size / 255) { 255 } + size % 255
  private fun comments(prefix: ByteArray) =
    prefix + int(4) + "Lavf".toByteArray() + int(1) + int(9) + "TITLE=old".toByteArray()

  private val sound = List(300) { index -> ByteArray(700) { (it * index).toByte() } }

  private fun opus(): File = folder.newFile().apply {
    val head = "OpusHead".toByteArray() + ByteArray(11) { 1 }
    val tags = comments("OpusTags".toByteArray())
    writeBytes(
      page(0, head, laces(head.size), type = 2) + page(1, tags, laces(tags.size)) +
        sound.mapIndexed { index, body ->
          page(index + 2, body, laces(body.size), if (index == 299) 4 else 0, 960L * index)
        }.reduce(ByteArray::plus),
    )
  }

  private class Read(val type: Int, val position: Long, val laces: List<Int>, val body: ByteArray)

  /** Reads the pages and checks everything a strict player checks. */
  private fun pagesOf(file: File): List<Read> {
    val bytes = file.readBytes()
    val pages = mutableListOf<Read>()
    var offset = 0
    while (offset < bytes.size) {
      assertEquals("OggS", String(bytes, offset, 4))
      val count = bytes[offset + 26].toInt() and 0xFF
      val laces = List(count) { bytes[offset + 27 + it].toInt() and 0xFF }
      val end = offset + 27 + count + laces.sum()
      val page = bytes.copyOfRange(offset, end)
      val stated = page.copyOfRange(22, 26)
      ByteArray(4).copyInto(page, 22)
      assertArrayEquals(int(checksum(page)), stated)
      assertArrayEquals(int(77), page.copyOfRange(14, 18))
      assertArrayEquals(int(pages.size), page.copyOfRange(18, 22))
      val position = (0..7).sumOf { (page[6 + it].toLong() and 0xFF) shl (8 * it) }
      pages += Read(page[5].toInt(), position, laces, page.copyOfRange(27 + count, page.size))
      offset = end
    }
    return pages
  }

  @Test
  fun `writes names and a large cover without touching the sound`() {
    val source = opus()
    val target = folder.newFile()
    val picture = ByteArray(300_001) { (it * 7).toByte() }
    assertTrue(SincOggTags.write(source, target, fields, SincOggTags.Cover("image/jpeg", 1000, 900, picture)))

    val tags = SincOggTags.read(target)!!
    assertEquals(fields, tags - SincOggTags.PICTURE)
    val block = Base64.getDecoder().decode(tags[SincOggTags.PICTURE])
    val front = byteArrayOf(0, 0, 0, 3, 0, 0, 0, 10) + "image/jpeg".toByteArray()
    assertArrayEquals(front, block.copyOf(front.size))
    assertArrayEquals(picture, block.copyOfRange(block.size - picture.size, block.size))

    val pages = pagesOf(target)
    assertEquals(2, pages[0].type)
    val music = pages.takeLast(300)
    music.forEachIndexed { index, page ->
      assertArrayEquals(sound[index], page.body)
      assertEquals(960L * index, page.position)
    }
    assertEquals(4, music.last().type)
    val front2 = pages.drop(1).dropLast(300)
    assertTrue(front2.size > 5)
    front2.forEachIndexed { index, page ->
      assertEquals(if (index == 0) 0 else 1, page.type)
      assertEquals(if (index == front2.lastIndex) 0L else -1L, page.position)
    }
    assertTrue(front2.last().laces.last() < 255)
  }

  @Test
  fun `can be written again and ends well at every length`() {
    var file = opus()
    for (length in 0..520) {
      val next = folder.newFile()
      val title = "x".repeat(length)
      assertTrue(SincOggTags.write(file, next, mapOf("TITLE" to title), null))
      assertEquals(mapOf("TITLE" to title), SincOggTags.read(next))
      if (length % 40 == 0) assertEquals(302, pagesOf(next).size)
      file = next
    }
  }

  @Test
  fun `keeps the setup of a Vorbis file`() {
    val head = byteArrayOf(1) + "vorbis".toByteArray() + ByteArray(23)
    val tags = comments(byteArrayOf(3) + "vorbis".toByteArray()) + byteArrayOf(1)
    val setup = byteArrayOf(5) + "vorbis".toByteArray() + ByteArray(4000) { it.toByte() }
    val source = folder.newFile()
    source.writeBytes(
      page(0, head, laces(head.size), type = 2) +
        page(1, tags + setup, laces(tags.size) + laces(setup.size)) +
        page(2, sound[1], laces(700), type = 4),
    )
    val target = folder.newFile()
    assertTrue(SincOggTags.write(source, target, fields, null))
    assertEquals(fields, SincOggTags.read(target))
    val body = ByteArrayOutputStream().apply { pagesOf(target).drop(1).dropLast(1).forEach { write(it.body) } }
    assertArrayEquals(setup, body.toByteArray().takeLast(setup.size).toByteArray())
  }

  @Test
  fun `leaves other and broken files alone`() {
    val broken = folder.newFile().apply { writeBytes(opus().readBytes().copyOf(5000)) }
    val target = folder.newFile()
    assertFalse(SincOggTags.write(broken, target, fields, null))
    assertFalse(target.exists())
    assertNull(SincOggTags.read(folder.newFile().apply { writeText("ID3 something else entirely") }))
    assertNull(SincOggTags.read(folder.newFile()))
  }
}
