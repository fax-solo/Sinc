package com.sinc.app.modules

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/**
 * Song information inside Ogg files (Opus and Vorbis), where other music
 * players look for it. Only the pages in front of the sound are written anew;
 * the sound itself is copied as it is.
 */
internal object SincOggTags {
  class Cover(val mimeType: String, val width: Int, val height: Int, val bytes: ByteArray)

  /** The name under which a cover is stored, by a convention all players share. */
  const val PICTURE = "METADATA_BLOCK_PICTURE"
  private const val VENDOR = "Sinc"
  private const val CONTINUED = 1
  private const val MAX_SEGMENTS = 255
  /** More than any cover needs; a broken file must not fill the memory. */
  private const val MAX_HEADER_BYTES = 32 * 1024 * 1024
  private val OPUS = "OpusTags".toByteArray()
  private val VORBIS = byteArrayOf(3) + "vorbis".toByteArray()

  private class Page(val header: ByteArray, val body: ByteArray) {
    val lacing get() = header.copyOfRange(27, header.size)
    val serial get() = header.copyOfRange(14, 18)

    fun write(output: OutputStream, sequence: Int) {
      putInt(header, 18, sequence)
      putInt(header, 22, 0)
      putInt(header, 22, crc(body, crc(header, 0)))
      output.write(header)
      output.write(body)
    }
  }

  private class Headers(val first: Page, val packets: List<ByteArray>, val prefix: ByteArray)

  /** What the file says about itself, names in capitals; null when it is no such file. */
  fun read(file: File): Map<String, String>? = try {
    file.inputStream().buffered().use { input -> commentsOf(headersOf(input)) }
  } catch (_: IOException) {
    null
  }

  /** Writes a copy of [source] with this information in place of what it had. */
  fun write(source: File, target: File, fields: Map<String, String>, cover: Cover?): Boolean = try {
    source.inputStream().buffered().use { input ->
      val headers = headersOf(input)
      target.outputStream().buffered().use { output ->
        headers.first.write(output, 0)
        val comments = commentPacket(headers.prefix, fields, cover)
        var sequence = 1
        for (page in pagesOf(listOf(comments) + headers.packets.drop(1), headers.first.serial)) {
          page.write(output, sequence++)
        }
        while (true) {
          val page = nextPage(input) ?: break
          if (!page.serial.contentEquals(headers.first.serial)) throw IOException("More than one stream")
          page.write(output, sequence++)
        }
      }
    }
    true
  } catch (_: IOException) {
    target.delete()
    false
  }

  private fun headersOf(input: BufferedInputStream): Headers {
    val first = nextPage(input) ?: throw EOFException()
    val vorbis = first.body.startsWith(byteArrayOf(1) + "vorbis".toByteArray())
    if (!vorbis && !first.body.startsWith("OpusHead".toByteArray())) throw IOException("Unknown sound")
    val prefix = if (vorbis) VORBIS else OPUS
    // Vorbis has its setup behind the information, often on the same page.
    val wanted = if (vorbis) 2 else 1
    val packets = mutableListOf<ByteArray>()
    var open = ByteArrayOutputStream()
    var total = 0
    while (packets.size < wanted) {
      val page = nextPage(input) ?: throw EOFException()
      total += page.body.size
      if (total > MAX_HEADER_BYTES) throw IOException("Too much in front of the sound")
      var offset = 0
      for (lace in page.lacing) {
        // Sound has to begin on a page of its own.
        if (packets.size == wanted) throw IOException("Sound among the information")
        val length = lace.toInt() and 0xFF
        open.write(page.body, offset, length)
        offset += length
        if (length < 255) {
          packets += open.toByteArray()
          open = ByteArrayOutputStream()
        }
      }
    }
    if (!packets[0].startsWith(prefix)) throw IOException("No information")
    return Headers(first, packets, prefix)
  }

  private fun nextPage(input: InputStream): Page? {
    val start = ByteArray(27)
    val read = fill(input, start)
    if (read == 0) return null
    if (read < start.size || !start.startsWith("OggS".toByteArray())) throw IOException("Not a page")
    val lacing = ByteArray(start[26].toInt() and 0xFF)
    if (fill(input, lacing) < lacing.size) throw EOFException()
    val body = ByteArray(lacing.sumOf { it.toInt() and 0xFF })
    if (fill(input, body) < body.size) throw EOFException()
    return Page(start + lacing, body)
  }

  private fun fill(input: InputStream, bytes: ByteArray): Int {
    var total = 0
    while (total < bytes.size) {
      val read = input.read(bytes, total, bytes.size - total)
      if (read < 0) break
      total += read
    }
    return total
  }

  private fun pagesOf(packets: List<ByteArray>, serial: ByteArray): List<Page> {
    val body = ByteArrayOutputStream()
    val lacing = mutableListOf<Int>()
    for (packet in packets) {
      body.write(packet)
      repeat(packet.size / 255) { lacing += 255 }
      lacing += packet.size % 255
    }
    val bytes = body.toByteArray()
    var offset = 0
    var continued = false
    return lacing.chunked(MAX_SEGMENTS).map { laces ->
      val header = ByteArray(27 + laces.size)
      "OggS".toByteArray().copyInto(header)
      if (continued) header[5] = CONTINUED.toByte()
      // A page on which nothing ends says so with a position of -1.
      if (laces.all { it == 255 }) header.fill(-1, 6, 14)
      serial.copyInto(header, 14)
      header[26] = laces.size.toByte()
      laces.forEachIndexed { index, lace -> header[27 + index] = lace.toByte() }
      continued = laces.last() == 255
      val length = laces.sum()
      Page(header, bytes.copyOfRange(offset, offset + length)).also { offset += length }
    }
  }

  private fun commentPacket(prefix: ByteArray, fields: Map<String, String>, cover: Cover?): ByteArray {
    val entries = fields.map { (name, value) -> "$name=$value" } +
      listOfNotNull(cover?.let { "$PICTURE=${base64(pictureBlock(it))}" })
    return ByteArrayOutputStream().apply {
      write(prefix)
      writeText(VENDOR)
      write(littleEndian(entries.size))
      entries.forEach { writeText(it) }
      if (prefix === VORBIS) write(1)
    }.toByteArray()
  }

  private fun ByteArrayOutputStream.writeText(text: String) {
    val bytes = text.toByteArray()
    write(littleEndian(bytes.size))
    write(bytes)
  }

  private fun commentsOf(headers: Headers): Map<String, String> {
    val packet = headers.packets[0]
    var offset = headers.prefix.size
    fun number(): Int {
      if (offset + 4 > packet.size) throw EOFException()
      return (0..3).sumOf { (packet[offset++].toInt() and 0xFF) shl (8 * it) }
    }
    fun text(): String {
      val length = number()
      if (length < 0 || length > packet.size - offset) throw EOFException()
      return String(packet, offset, length).also { offset += length }
    }
    text()
    return List(number().coerceIn(0, 10_000)) { text() }
      .filter { '=' in it }
      .associate { it.substringBefore('=').uppercase() to it.substringAfter('=') }
  }

  /** A cover the way FLAC files keep it, numbers with the high byte first. */
  private fun pictureBlock(cover: Cover): ByteArray {
    val mimeType = cover.mimeType.toByteArray()
    return ByteArrayOutputStream().apply {
      fun number(value: Int) = write(littleEndian(value).reversedArray())
      number(3) // The front cover.
      number(mimeType.size)
      write(mimeType)
      number(0)
      number(cover.width)
      number(cover.height)
      number(24)
      number(0)
      number(cover.bytes.size)
      write(cover.bytes)
    }.toByteArray()
  }

  /** The encoder of Java needs Android 8. */
  private fun base64(bytes: ByteArray): String {
    val letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    val text = StringBuilder((bytes.size + 2) / 3 * 4)
    for (start in bytes.indices step 3) {
      val left = bytes.size - start
      fun at(index: Int) = if (index < left) bytes[start + index].toInt() and 0xFF else 0
      val group = (at(0) shl 16) or (at(1) shl 8) or at(2)
      for (part in 0..3) {
        text.append(if (part <= left) letters[(group shr (18 - 6 * part)) and 63] else '=')
      }
    }
    return text.toString()
  }

  private fun ByteArray.startsWith(other: ByteArray): Boolean =
    size >= other.size && other.indices.all { this[it] == other[it] }

  private fun littleEndian(value: Int) = ByteArray(4).also { putInt(it, 0, value) }

  private fun putInt(bytes: ByteArray, offset: Int, value: Int) {
    for (part in 0..3) bytes[offset + part] = (value ushr (8 * part)).toByte()
  }

  private val crcTable = IntArray(256) { index ->
    var value = index shl 24
    repeat(8) { value = if (value < 0) (value shl 1) xor 0x04C11DB7 else value shl 1 }
    value
  }

  private fun crc(bytes: ByteArray, start: Int): Int {
    var value = start
    for (byte in bytes) value = (value shl 8) xor crcTable[(value ushr 24) xor (byte.toInt() and 0xFF)]
    return value
  }
}
