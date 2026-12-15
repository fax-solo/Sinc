package com.sinc.app.modules

import java.io.File

/**
 * The containers Sinc can actually identify from file bytes.
 *
 * This is the single source of truth for container -> extension/MIME mapping.
 * Nothing else in the app may guess a MIME type from a URL, an HTTP header or
 * a file extension: providers and CDNs lie, and an unknown file must stay
 * unknown instead of being silently labelled MP3.
 */
enum class AudioContainer(val extension: String?, val mimeType: String?) {
  MP3("mp3", "audio/mpeg"),
  M4A("m4a", "audio/mp4"),
  OGG("ogg", "audio/ogg"),
  WEBM("webm", "audio/webm"),
  FLAC("flac", "audio/flac"),
  WAV("wav", "audio/wav"),
  AAC("aac", "audio/aac"),
  UNKNOWN(null, null),
}

/**
 * What a file actually is: container from magic bytes, codec from the audio
 * probe when one ran. `extension`/`mimeType` are null for UNKNOWN.
 */
data class AudioFormat(
  val container: AudioContainer,
  val codec: String? = null,
) {
  val extension: String? get() = container.extension
  val mimeType: String? get() = container.mimeType
  val known: Boolean get() = container != AudioContainer.UNKNOWN

  /** Sinc's player (ExoPlayer/media3) handles every container we identify. */
  val playableBySinc: Boolean get() = known

  fun withCodec(value: String?): AudioFormat =
    if (value.isNullOrBlank()) this else copy(codec = value.lowercase().trim())

  fun describe(): String = buildString {
    append(container.name.lowercase())
    codec?.let { append('/').append(it) }
  }
}

/**
 * The platform MIME surface. Production uses Android's [android.webkit.MimeTypeMap];
 * tests inject the behaviour of a specific device.
 */
interface MimeLookup {
  fun extensionForMime(mime: String): String?
  fun mimeForExtension(extension: String): String?
}

object SincAudioContainer {
  private const val HEADER_BYTES = 16

  fun detectFormat(file: File): AudioFormat {
    if (!file.isFile || file.length() <= 0L) return AudioFormat(AudioContainer.UNKNOWN)
    val head = ByteArray(HEADER_BYTES)
    val read = try {
      file.inputStream().use { it.read(head) }
    } catch (_: Exception) {
      return AudioFormat(AudioContainer.UNKNOWN)
    }
    if (read <= 0) return AudioFormat(AudioContainer.UNKNOWN)
    return detectFormat(head.copyOf(read))
  }

  /**
   * Sniffs the container from magic bytes only. ISO-BMFF and EBML can carry
   * video as well as audio, so callers must still confirm an audio stream with
   * the probe before treating them as audio.
   */
  fun detectFormat(head: ByteArray): AudioFormat {
    if (head.size < 4) return AudioFormat(AudioContainer.UNKNOWN)
    fun byteAt(index: Int): Int = head[index].toInt() and 0xFF

    // ISO-BMFF: bytes 4..7 are "ftyp" (m4a/mp4/m4b).
    if (head.size >= 8 &&
      byteAt(4) == 'f'.code && byteAt(5) == 't'.code &&
      byteAt(6) == 'y'.code && byteAt(7) == 'p'.code
    ) {
      return AudioFormat(AudioContainer.M4A)
    }
    // Ogg: one container for Opus, Vorbis and Ogg-FLAC.
    if (byteAt(0) == 'O'.code && byteAt(1) == 'g'.code &&
      byteAt(2) == 'g'.code && byteAt(3) == 'S'.code
    ) {
      return AudioFormat(AudioContainer.OGG)
    }
    if (byteAt(0) == 'f'.code && byteAt(1) == 'L'.code &&
      byteAt(2) == 'a'.code && byteAt(3) == 'C'.code
    ) {
      return AudioFormat(AudioContainer.FLAC)
    }
    // RIFF/WAVE: the WAVE tag at bytes 8..11 distinguishes it from AVI/WebP.
    if (head.size >= 12 &&
      byteAt(0) == 'R'.code && byteAt(1) == 'I'.code &&
      byteAt(2) == 'F'.code && byteAt(3) == 'F'.code &&
      byteAt(8) == 'W'.code && byteAt(9) == 'A'.code &&
      byteAt(10) == 'V'.code && byteAt(11) == 'E'.code
    ) {
      return AudioFormat(AudioContainer.WAV)
    }
    // EBML/Matroska (WebM).
    if (byteAt(0) == 0x1A && byteAt(1) == 0x45 && byteAt(2) == 0xDF && byteAt(3) == 0xA3) {
      return AudioFormat(AudioContainer.WEBM)
    }
    // ADTS AAC: 12-bit sync 0xFFF and layer bits 00. Checked before MPEG
    // audio because both share the 0xFFF sync word.
    val b1 = byteAt(1)
    if (byteAt(0) == 0xFF && (b1 and 0xF6) == 0xF0) return AudioFormat(AudioContainer.AAC)
    // MP3, with or without an ID3v2 prefix.
    if (byteAt(0) == 'I'.code && byteAt(1) == 'D'.code && byteAt(2) == '3'.code) {
      return AudioFormat(AudioContainer.MP3)
    }
    if (byteAt(0) == 0xFF && (b1 and 0xE0) == 0xE0) return AudioFormat(AudioContainer.MP3)
    return AudioFormat(AudioContainer.UNKNOWN)
  }

  /** Canonical extension for the bytes, or null when unknown. */
  fun detectExtension(file: File): String? = detectFormat(file).extension

  /** Canonical extension for a magic-byte header, or null when unknown. */
  fun detectExtension(head: ByteArray): String? = detectFormat(head).extension

  /**
   * Renames [file] to its canonical container extension. Never overwrites an
   * existing file: a taken name gets a numeric suffix instead.
   */
  fun retarget(file: File, extension: String): File {
    val normalized = extension.lowercase().trim()
    if (normalized.isEmpty() || normalized == file.extension.lowercase()) return file
    var target = File(file.parentFile, "${file.nameWithoutExtension}.$normalized")
    var counter = 1
    while (target.exists()) {
      counter += 1
      target = File(file.parentFile, "${file.nameWithoutExtension}-$counter.$normalized")
    }
    return try {
      if (file.renameTo(target)) {
        target
      } else {
        file.copyTo(target, overwrite = false)
        file.delete()
        target
      }
    } catch (_: Exception) {
      file
    }
  }

  /**
   * Mirrors the checks MediaProvider itself performs on insert:
   *  - the MIME type must be known to the platform's MimeTypeMap;
   *  - the display-name extension must resolve to a MIME of the same media
   *    family as the target collection (audio).
   *
   * A hardcoded whitelist is deliberately NOT used: a device may know or miss
   * a type, and only the platform lookup decides.
   */
  fun isPlatformPublishable(
    format: AudioFormat,
    lookup: MimeLookup,
    collection: AudioCollection = AudioCollection.AUDIO,
  ): Boolean {
    val mime = format.mimeType ?: return false
    val extension = format.extension ?: return false
    if (lookup.extensionForMime(mime) == null) return false
    val resolved = lookup.mimeForExtension(extension) ?: return false
    return collection.accepts(resolved)
  }

  /** Production lookup backed by Android's own MimeTypeMap. */
  fun androidMimeLookup(): MimeLookup =
    object : MimeLookup {
      private val map: android.webkit.MimeTypeMap
        get() = android.webkit.MimeTypeMap.getSingleton()

      override fun extensionForMime(mime: String): String? = map.getExtensionFromMimeType(mime)

      override fun mimeForExtension(extension: String): String? =
        map.getMimeTypeFromExtension(extension.lowercase())
    }
}

/** MediaStore collections this app publishes into. */
enum class AudioCollection {
  AUDIO,
  FILES,
  ;

  fun accepts(mime: String?): Boolean =
    when (this) {
      // Android's MimeTypeMap maps `.ogg` to `application/ogg` on many API levels,
      // even though MediaStore.Audio.Media indexes Ogg audio natively.
      AUDIO -> mime?.startsWith("audio/") == true || mime == "application/ogg"
      FILES -> mime != null
    }
}
