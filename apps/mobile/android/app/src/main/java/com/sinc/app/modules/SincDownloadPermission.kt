package com.sinc.app.modules

/**
 * Native download-permission policy.
 *
 * The provider layer resolves rights, but the downloader must not accept an
 * optimistic flag on its own: the explicit state has to be
 * `verified_permitted`, and when a license URL is supplied it is re-evaluated
 * here with the same rules as the TypeScript model. A restrictive or unknown
 * license can therefore never ride a stale/forged "permitted" state.
 *
 * Mirrors apps/mobile/src/services/library/downloadPermission.ts.
 */
object SincDownloadPermission {
  const val VERIFIED_PERMITTED = "verified_permitted"
  const val VERIFIED_RESTRICTED = "verified_restricted"
  const val UNKNOWN = "unknown"
  const val NOT_PERMITTED = "not_permitted"

  data class State(
    val state: String,
    val reason: String? = null,
    val license: String? = null,
    val attribution: String? = null,
  )

  /** Maps a declared license URL to an explicit state. Missing is unknown. */
  fun fromLicenseUrl(url: String?): State {
    val raw = url?.trim().orEmpty()
    if (raw.isEmpty()) return State(UNKNOWN, reason = "no license metadata")
    val lower = raw.lowercase()
    if (Regex("creativecommons\\.org/(publicdomain|zero|mark)").containsMatchIn(lower)) {
      return State(VERIFIED_PERMITTED, reason = "public-domain dedication", license = raw)
    }
    if (
      Regex("creativecommons\\.org/licenses/by(/|$)").containsMatchIn(lower) ||
      Regex("creativecommons\\.org/licenses/by-sa(/|$)").containsMatchIn(lower)
    ) {
      return State(
        VERIFIED_PERMITTED,
        reason = "Creative Commons license permits this download",
        license = raw,
        attribution = "Attribution required by $raw",
      )
    }
    if (
      Regex("creativecommons\\.org/licenses/(by-nc|by-nd|by-nc-sa|by-nc-nd)(/|$)")
        .containsMatchIn(lower)
    ) {
      return State(
        VERIFIED_RESTRICTED,
        reason = "license restricts commercial use or derivative works",
        license = raw,
        attribution = "Attribution required by $raw",
      )
    }
    if (Regex("all.?rights.?reserved|copyright|dmca").containsMatchIn(lower)) {
      return State(NOT_PERMITTED, reason = "rights are reserved by the copyright owner", license = raw)
    }
    return State(UNKNOWN, reason = "unrecognized license $raw", license = raw)
  }

  /**
   * The native gate: an explicit verified state AND, when a license URL is
   * present, a license that independently evaluates as permitted.
   *
   * When [strict] is false (yt-dlp engine path for individual downloads), an
   * unknown/undeclared state is allowed — only an explicit denial
   * (not_permitted / verified_restricted) blocks the transfer. Direct source
   * downloads keep strict = true and require verified_permitted.
   */
  fun allowsDownload(
    state: String?,
    licenseUrl: String?,
    strict: Boolean = true,
  ): Boolean {
    if (strict) {
      if (state?.trim()?.equals(VERIFIED_PERMITTED, ignoreCase = true) != true) return false
    } else {
      val normalized = state?.trim()?.lowercase()
      if (normalized == NOT_PERMITTED || normalized == VERIFIED_RESTRICTED) return false
    }
    if (licenseUrl.isNullOrBlank()) return true
    return fromLicenseUrl(licenseUrl).state == VERIFIED_PERMITTED
  }

  /** Stable rejection code for the bridge. */
  fun rejectionCode(state: String?): String {
    val normalized = state?.trim()?.lowercase()
    return if (normalized == NOT_PERMITTED || normalized == VERIFIED_RESTRICTED) {
      "DOWNLOAD_NOT_PERMITTED"
    } else {
      "DOWNLOAD_PERMISSION_UNKNOWN"
    }
  }

  fun rejectionMessage(state: String?): String {
    val normalized = state?.trim()?.lowercase()
    return if (normalized == NOT_PERMITTED || normalized == VERIFIED_RESTRICTED) {
      "Downloading this recording is not permitted by its license."
    } else {
      "Download permission was not established for this recording."
    }
  }
}
