package com.sinc.app.modules

/**
 * Pure decisions for HTTP resume safety.
 *
 * Partial bytes may only be reused when they still belong to the same remote
 * object. Appending bytes from a changed source (or a server that ignored the
 * Range) silently produces a corrupt song, so every step is validated:
 * identity before the request, the 206 offset after the headers, and the body
 * length after the transfer.
 */
object SincResumePolicy {

  /** Validators remembered next to a `.part` file. */
  data class PartIdentity(
    val url: String,
    val etag: String?,
    val lastModified: String?,
    val total: Long,
  )

  data class Decision(val allowed: Boolean, val reason: String? = null)

  /** Whether an existing part may be continued for [requestUrl]. */
  fun canResume(partLength: Long, identity: PartIdentity?, requestUrl: String): Decision {
    if (partLength <= 0L) return Decision(false, "empty part")
    if (identity == null) return Decision(false, "no source identity")
    if (identity.url != requestUrl) return Decision(false, "source URL changed")
    if (identity.etag == null && identity.lastModified == null && identity.total <= 0L) {
      return Decision(false, "no validator or known length")
    }
    return Decision(true)
  }

  /** Whether a 206 response really appends to the existing part. */
  fun validatePartialResponse(
    partLength: Long,
    rangeStart: Long?,
    rangeTotal: Long?,
    identity: PartIdentity?,
  ): Decision {
    if (rangeStart == null) return Decision(false, "missing Content-Range start")
    if (rangeStart != partLength) {
      return Decision(false, "range start $rangeStart does not match part length $partLength")
    }
    if (identity != null && identity.total > 0L && rangeTotal != null && rangeTotal > 0L &&
      identity.total != rangeTotal
    ) {
      return Decision(false, "remote length changed ${identity.total} -> $rangeTotal")
    }
    return Decision(true)
  }

  /** Outcome of a finished body: empty and truncated transfers never succeed. */
  fun validateCompletedBody(received: Long, written: Long, total: Long): Decision {
    if (received <= 0L) return Decision(false, "empty response body")
    if (total > 0L && written != total) {
      return Decision(false, "truncated download ($written of $total bytes)")
    }
    return Decision(true)
  }
}
