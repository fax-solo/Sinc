package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Test

class SincStorageFoldersTest {
  @Test
  fun foldersUseTheNamesAndroidKnows() {
    assertEquals(
      listOf("Music/Sinc", "Download/Sinc", "Documents/Sinc"),
      SincStorageFolders.ALLOWED.map { SincStorageFolders.path(it) },
    )
    assertEquals("Download/Sinc/", SincStorageFolders.storedPath("/Downloads/Sinc/"))
  }

  @Test
  fun anythingElseGoesToMusic() {
    for (folder in listOf(null, "", "DCIM", "../Sinc", "Music/Sinc/../..")) {
      assertEquals("Music/Sinc", SincStorageFolders.path(folder))
    }
  }
}
