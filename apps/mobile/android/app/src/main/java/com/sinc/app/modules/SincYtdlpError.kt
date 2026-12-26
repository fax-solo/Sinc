package com.sinc.app.modules

/**
 * Turns a failed yt-dlp run into one honest, reportable line.
 *
 * yt-dlp prints the real reason (`ERROR: ...`) on stderr, but the stream
 * usually ends with blank lines. Taking the last line verbatim therefore
 * degraded every failure report to a bare "Download failed". Preferring the
 * last ERROR line keeps the actual cause, and the exit code is always
 * included so an entirely silent exit is still distinguishable.
 */
object SincYtdlpError {
  private const val MAX_DETAIL = 300

  /** A whole audio address is ~1100 characters and would push out the reason. */
  private val audioAddress = Regex("videoplayback\\?\\S*")
  private val refusal = Regex("HTTP Error 403|403:? Forbidden", RegexOption.IGNORE_CASE)

  /** YouTube turned the audio address away; the same song often works later. */
  fun isRefused(message: String?): Boolean = message != null && refusal.containsMatchIn(message)

  fun describe(stderr: String, exitCode: Int): String {
    val lines = stderr.lineSequence()
      .map { it.trim() }
      .filter { it.isNotEmpty() }
      .toList()
    val detail = (
      lines.lastOrNull { it.startsWith("ERROR", ignoreCase = true) }
        ?: lines.lastOrNull()
      )?.replace(audioAddress, "videoplayback:")?.take(MAX_DETAIL)
    return if (detail != null) {
      "yt-dlp exit $exitCode: $detail"
    } else {
      "yt-dlp exit $exitCode (no error output)"
    }
  }
}
