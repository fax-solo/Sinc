package com.sinc.app.modules

import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class SincBackupFilesTest {
  private lateinit var dir: File

  @Before
  fun setUp() {
    dir = Files.createTempDirectory("sinc-backup-test").toFile()
  }

  @After
  fun tearDown() {
    dir.deleteRecursively()
  }

  private fun copies() = listOf("main.json", "visible.json", "documents.json").map { File(dir, it) }

  @Test
  fun aNewBackupReplacesTheOldOneAndLeavesNothingBehind() {
    val target = File(dir, "main.json").apply { writeText("old") }
    SincBackupFiles.replace(target, "new".toByteArray())
    assertEquals("new", target.readText())
    assertEquals(listOf("main.json"), dir.list()?.toList())
  }

  @Test
  fun theOldBackupStaysWhenWritingFails() {
    val target = File(dir, "main.json").apply { writeText("old") }
    File(dir, "main.json.tmp/blocked").mkdirs()
    assertThrows(IOException::class.java) { SincBackupFiles.replace(target, "new".toByteArray()) }
    assertEquals("old", target.readText())
  }

  @Test
  fun theOtherCopiesFollowOnceADayOrWhenAsked() {
    val copies = copies()
    SincBackupFiles.save(copies, "one".toByteArray(), false)
    copies[2].setLastModified(System.currentTimeMillis() - 25 * 60 * 60 * 1000L)
    SincBackupFiles.save(copies, "two".toByteArray(), false)
    assertEquals(listOf("two", "one", "two"), copies.map { it.readText() })
    SincBackupFiles.save(copies, "three".toByteArray(), true)
    assertEquals(listOf("three", "three", "three"), copies.map { it.readText() })
  }

  @Test
  fun missingAndEmptyCopiesAreSkipped() {
    val copies = copies()
    copies[0].writeText("")
    copies[2].writeText("x")
    assertEquals(listOf(copies[2]), SincBackupFiles.existing(copies))
  }
}
