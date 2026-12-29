package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SincNotificationsTest {
  @Test
  fun `the newest version comes from the name of the APK`() {
    val release = """{"tag_name":"v0.7.0","assets":[
      {"name":"sinc-0.7.0-70.apk.sha256"},{"name":"sinc-0.7.0-70.apk"}]}"""
    assertEquals("0.7.0", SincUpdateAlerts.newestVersion(release))
  }

  @Test
  fun `a release without an APK announces nothing`() {
    assertNull(SincUpdateAlerts.newestVersion("""{"assets":[{"name":"notes.txt"}]}"""))
    assertNull(SincUpdateAlerts.newestVersion("""{"message":"Not Found"}"""))
  }

  @Test
  fun `versions compare by number and not by letter`() {
    assertTrue(SincUpdateAlerts.isOlder("0.6.9", "0.6.10"))
    assertTrue(SincUpdateAlerts.isOlder("0.6", "0.6.1"))
    assertFalse(SincUpdateAlerts.isOlder("0.6.1", "0.6.1"))
    assertFalse(SincUpdateAlerts.isOlder("1.0.0", "0.9.9"))
  }

  @Test
  fun `waiting songs say why they wait`() {
    fun text(left: Int, state: String, stopped: Boolean = false) =
      downloadsLeftText(left, state, stopped)
    assertEquals("Trying again soon · 1 song left", text(1, SincDownloads.QUEUE_RETRYING))
    assertEquals("Waiting for internet · 3 songs left", text(3, SincDownloads.QUEUE_OFFLINE))
    assertEquals("Waiting for Wi-Fi · 3 songs left", text(3, SincDownloads.QUEUE_WIFI, true))
    assertEquals("Getting the next song ready · 2 songs left", text(2, SincDownloads.QUEUE_RUNNING))
  }

  @Test
  fun `without the service it does not promise to go on by itself`() {
    assertEquals(
      "Open Sinc to continue · 2 songs left",
      downloadsLeftText(2, SincDownloads.QUEUE_RETRYING, stopped = true),
    )
  }

  @Test
  fun `before the app has said how many songs there are it only prepares`() {
    assertEquals("Preparing download…", downloadsLeftText(-1, SincDownloads.QUEUE_RUNNING, false))
  }
}
