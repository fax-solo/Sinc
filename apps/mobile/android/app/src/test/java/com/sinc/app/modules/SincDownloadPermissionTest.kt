package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SincDownloadPermissionTest {

  @Test
  fun `missing license metadata is unknown, never permitted`() {
    for (value in listOf(null, "", "   ")) {
      val state = SincDownloadPermission.fromLicenseUrl(value)
      assertEquals(SincDownloadPermission.UNKNOWN, state.state)
      assertFalse(SincDownloadPermission.allowsDownload(state.state, value))
    }
  }

  @Test
  fun `public domain and BY licenses are permitted`() {
    val publicDomain = SincDownloadPermission.fromLicenseUrl(
      "https://creativecommons.org/publicdomain/zero/1.0/",
    )
    assertEquals(SincDownloadPermission.VERIFIED_PERMITTED, publicDomain.state)

    val by = SincDownloadPermission.fromLicenseUrl(
      "https://creativecommons.org/licenses/by/4.0/",
    )
    assertEquals(SincDownloadPermission.VERIFIED_PERMITTED, by.state)
    assertNotNull(by.attribution)

    val bySa = SincDownloadPermission.fromLicenseUrl(
      "http://creativecommons.org/licenses/by-sa/3.0/",
    )
    assertEquals(SincDownloadPermission.VERIFIED_PERMITTED, bySa.state)
  }

  @Test
  fun `NC and ND licenses are restricted`() {
    for (url in listOf(
      "https://creativecommons.org/licenses/by-nc/4.0/",
      "https://creativecommons.org/licenses/by-nd/4.0/",
      "https://creativecommons.org/licenses/by-nc-sa/4.0/",
      "https://creativecommons.org/licenses/by-nc-nd/4.0/",
    )) {
      val state = SincDownloadPermission.fromLicenseUrl(url)
      assertEquals(SincDownloadPermission.VERIFIED_RESTRICTED, state.state)
      assertFalse(SincDownloadPermission.allowsDownload(SincDownloadPermission.VERIFIED_PERMITTED, url))
    }
  }

  @Test
  fun `all-rights-reserved is an explicit denial and unknown stays unknown`() {
    assertEquals(
      SincDownloadPermission.NOT_PERMITTED,
      SincDownloadPermission.fromLicenseUrl("https://example.test/all-rights-reserved").state,
    )
    assertEquals(
      SincDownloadPermission.UNKNOWN,
      SincDownloadPermission.fromLicenseUrl("https://example.test/mystery-terms").state,
    )
  }

  @Test
  fun `the native gate requires the verified state`() {
    assertTrue(
      SincDownloadPermission.allowsDownload(SincDownloadPermission.VERIFIED_PERMITTED, null),
    )
    assertFalse(SincDownloadPermission.allowsDownload(null, null))
    assertFalse(SincDownloadPermission.allowsDownload("unknown", null))
    assertFalse(
      SincDownloadPermission.allowsDownload(SincDownloadPermission.VERIFIED_RESTRICTED, null),
    )
    assertFalse(SincDownloadPermission.allowsDownload(SincDownloadPermission.NOT_PERMITTED, null))
  }

  @Test
  fun `a declared restrictive license overrides a permitted state`() {
    assertFalse(
      SincDownloadPermission.allowsDownload(
        SincDownloadPermission.VERIFIED_PERMITTED,
        "https://creativecommons.org/licenses/by-nd/4.0/",
      )
    )
    assertTrue(
      SincDownloadPermission.allowsDownload(
        SincDownloadPermission.VERIFIED_PERMITTED,
        "https://creativecommons.org/licenses/by/4.0/",
      )
    )
  }

  @Test
  fun `rejection codes distinguish unknown from denied`() {
    assertEquals(
      "DOWNLOAD_NOT_PERMITTED",
      SincDownloadPermission.rejectionCode(SincDownloadPermission.NOT_PERMITTED),
    )
    assertEquals(
      "DOWNLOAD_NOT_PERMITTED",
      SincDownloadPermission.rejectionCode(SincDownloadPermission.VERIFIED_RESTRICTED),
    )
    assertEquals(
      "DOWNLOAD_PERMISSION_UNKNOWN",
      SincDownloadPermission.rejectionCode(SincDownloadPermission.UNKNOWN),
    )
    assertEquals(
      "DOWNLOAD_PERMISSION_UNKNOWN",
      SincDownloadPermission.rejectionCode(null),
    )
  }
}
