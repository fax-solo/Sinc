package com.sinc.app.modules

import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class RecoveryJournalTest {
  private lateinit var root: File
  private lateinit var journal: RecoveryJournal

  @Before
  fun setUp() {
    root = Files.createTempDirectory("sinc-journal-test").toFile()
    journal = RecoveryJournal(root)
  }

  @After
  fun tearDown() {
    root.deleteRecursively()
  }

  private fun entry(
    generation: Long = 1,
    localUri: String = "/tmp/source.mp3",
    publishedUri: String? = "content://media/external/audio/media/42",
  ) = RecoveryEntry(
    jobId = "dl-test",
    generation = generation,
    localUri = localUri,
    publishedName = "Song.mp3",
    publishedUri = publishedUri,
    mimeType = "audio/mpeg",
    createdAt = 1234,
  )

  @Test
  fun writesAndReadsACompleteEntry() {
    assertTrue(journal.write(entry()))
    val read = journal.read("dl-test")
    assertNotNull(read)
    assertEquals(1L, read?.generation)
    assertEquals("content://media/external/audio/media/42", read?.publishedUri)
  }

  @Test
  fun interruptedWriteLeavesThePreviousCompleteEntry() {
    assertTrue(journal.write(entry(generation = 1)))
    // Simulate a crash after writing the temp file but before the rename.
    val temp = File(root, "dl-test.json.tmp-interrupted")
    temp.writeText("{\"jobId\":\"dl-test\",\"generation\":2")

    val read = journal.read("dl-test")
    assertEquals(1L, read?.generation)
    assertTrue(journal.fileFor("dl-test").isFile)
  }

  @Test
  fun interruptedFirstWriteIsNotVisible() {
    File(root, "dl-test.json.tmp-interrupted").writeText("{\"jobId\":")
    assertNull(journal.read("dl-test"))
  }

  @Test
  fun corruptJournalIsTreatedAsAbsentWithoutDeletingAnythingElse() {
    val referencedAudio = File(root, "published.mp3").apply { writeText("audio") }
    journal.fileFor("dl-test").apply {
      parentFile?.mkdirs()
      writeText("{not-json")
    }

    assertNull(journal.read("dl-test"))
    // A failed recovery read must never discard a valid published artifact.
    assertTrue(referencedAudio.isFile)
    assertTrue(journal.fileFor("dl-test").isFile)
  }

  @Test
  fun staleGenerationCannotAcknowledgeANewerEntry() {
    assertTrue(journal.write(entry(generation = 2)))

    assertFalse(journal.ack("dl-test", 1))
    assertNotNull(journal.read("dl-test"))

    assertTrue(journal.ack("dl-test", 2))
    assertNull(journal.read("dl-test"))
  }

  @Test
  fun recoveryMetadataKeepsThePublishedUriWhenThePrivateSourceIsGone() {
    assertTrue(
      journal.write(
        entry(
          localUri = "/tmp/already-deleted.mp3",
          publishedUri = "content://media/external/audio/media/99",
        )
      )
    )
    val read = journal.read("dl-test")
    assertEquals("/tmp/already-deleted.mp3", read?.localUri)
    // The MediaStore row is the surviving artifact; recoverJob checks this URI
    // instead of discarding the completion because the private file is gone.
    assertEquals("content://media/external/audio/media/99", read?.publishedUri)
    assertEquals(
      "content://media/external/audio/media/99",
      read?.artifactUri(publishedExists = true)
    )
  }

  @Test
  fun pendingEntriesRoundTripAndLegacyEntriesMeanPublished() {
    assertTrue(journal.write(entry().copy(published = false)))
    assertEquals(false, journal.read("dl-test")?.published)

    // Journals written before the field existed only ever recorded a
    // successful publication, so their implicit value must stay true.
    journal.fileFor("dl-legacy").writeText(
      "{\"jobId\":\"dl-legacy\",\"generation\":1,\"localUri\":\"/tmp/a.mp3\"}"
    )
    assertEquals(true, journal.read("dl-legacy")?.published)
  }

  @Test
  fun missingArtifactsDoNotPretendToRecover() {
    val entry = entry(localUri = "/tmp/already-deleted.mp3")
    assertEquals(null, entry.artifactUri(publishedExists = false))
    assertEquals(
      "content://media/external/audio/media/42",
      entry.artifactUri(publishedExists = true)
    )
  }
}
