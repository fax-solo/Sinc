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

  fun describe(stderr: String, exitCode: Int): String {
    val lines = stderr.lineSequence()
      .map { it.trim() }
      .filter { it.isNotEmpty() }
      .toList()
    val detail = (
      lines.lastOrNull { it.startsWith("ERROR", ignoreCase = true) }
        ?: lines.lastOrNull()
      )?.take(MAX_DETAIL)
    return if (detail != null) {
      "yt-dlp exit $exitCode: $detail"
    } else {
      "yt-dlp exit $exitCode (no error output)"
    }
  }
}
