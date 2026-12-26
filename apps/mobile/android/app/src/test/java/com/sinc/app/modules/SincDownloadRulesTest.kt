package com.sinc.app.modules

import com.sinc.app.modules.SincDownloadRules.isDurationAcceptable
import com.sinc.app.modules.SincDownloadRules.permissionAllowsDownload
import com.sinc.app.modules.SincDownloadRules.resolveCacheKey
import com.sinc.app.modules.SincDownloadRules.validateAudio
import com.sinc.app.modules.SincDownloadRules.verificationOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SincDownloadRulesTest {

  @Test
  fun acceptsExactAndShortIntroOrOutroDifferences() {
    assertTrue(isDurationAcceptable(180_000, 180_000))
    assertTrue(isDurationAcceptable(174_000, 175_000))
    assertTrue(isDurationAcceptable(176_170, 175_000))
  }

  @Test
  fun rejectsWrongRecordingsThatAreRoughlySongLength() {
    // The old 0.5x-2x window accepted both of these.
    assertFalse(isDurationAcceptable(198_000, 210_000)) // 1920s re-upload, 12s off
    assertFalse(isDurationAcceptable(215_570, 175_000)) // unrelated podcast, 40s off
    assertFalse(isDurationAcceptable(210_000, 175_000)) // exactly 1.2x
  }

  @Test
  fun acceptsLegitimateShortTracksWhenTheReferenceAgrees() {
    assertTrue(isDurationAcceptable(20_000, 20_000))
    assertTrue(isDurationAcceptable(30_000, 30_000))
    assertTrue(isDurationAcceptable(44_000, 44_000))
    assertTrue(isDurationAcceptable(45_000, 45_000))
  }

  @Test
  fun rejectsShortPreviewsOfFullLengthTracks() {
    assertFalse(isDurationAcceptable(30_000, 180_000))
    assertFalse(isDurationAcceptable(44_000, 180_000))
  }

  @Test
  fun rejectsSevereTruncationAndFailedProbes() {
    // 40s of a 180s track: even though it is below the 45s floor, the ratio
    // check is the stronger evidence.
    assertFalse(isDurationAcceptable(40_000, 180_000))
    assertFalse(isDurationAcceptable(80_000, 180_000))
    assertFalse(isDurationAcceptable(0, 180_000))
    assertFalse(isDurationAcceptable(0, null))
    // A short file with no catalog reference cannot be proven complete.
    assertFalse(isDurationAcceptable(20_000, null))
  }

  @Test
  fun missingDurationMetadataIsUnverifiedNotAFailedFile() {
    val diagnostic = validateAudio(actualMs = 0, expectedMs = 180_000)
    assertEquals("validation_unverified", diagnostic.status)
    assertEquals("metadata_unavailable", diagnostic.reason)
    assertFalse(diagnostic.isFailed)
    assertTrue(diagnostic.isUsable)
    assertFalse(diagnostic.metadataAvailable)
    // Strict duration acceptance still cannot claim the file is provably
    // complete, but the caller is allowed to publish it as unverified.
    assertFalse(diagnostic.isValid)
  }

  @Test
  fun invalidAndEmptyAudioStillFail() {
    val unreadable = validateAudio(actualMs = 0, expectedMs = 180_000, fileReadable = false)
    assertTrue(unreadable.isFailed)
    assertFalse(unreadable.isUsable)
    assertEquals("invalid_audio", unreadable.reason)

    val noStream = validateAudio(actualMs = 0, expectedMs = 180_000, hasAudioStream = false)
    assertTrue(noStream.isFailed)
    assertFalse(noStream.isUsable)
  }

  @Test
  fun unknownExpectedDurationKeepsTheHourLoopGuard() {
    assertTrue(isDurationAcceptable(10 * 60 * 1000L, null))
    assertFalse(isDurationAcceptable(25 * 60 * 1000L, null))
    assertFalse(isDurationAcceptable(0, null))
  }

  @Test
  fun cacheKeysSeparateModeAndDuration() {
    val base = resolveCacheKey("artist - song", 175_000L, strict = false)
    assertEquals(base, resolveCacheKey("artist - song", 175_000L, strict = false))
    assertEquals(
      resolveCacheKey("artist - song", 175_000L, strict = false, variantKey = "song::original"),
      resolveCacheKey("artist - song", 175_000L, strict = false, variantKey = "song::original"),
    )
    assertNotEquals(base, resolveCacheKey("artist - song", 175_000L, strict = true))
    assertNotEquals(base, resolveCacheKey("artist - song", 176_000L, strict = false))
  }

  @Test
  fun cacheKeysSeparateVariantIdentity() {
    val original = resolveCacheKey(
      "artist - song",
      175_000L,
      strict = true,
      SincTrackVariant.identityKey("Song"),
    )
    val slowed = resolveCacheKey(
      "artist - song",
      175_000L,
      strict = true,
      SincTrackVariant.identityKey("Song (Slowed)"),
    )
    val slowedReverb = resolveCacheKey(
      "artist - song",
      175_000L,
      strict = true,
      SincTrackVariant.identityKey("Song (Slowed + Reverb)"),
    )
    assertNotEquals(original, slowed)
    assertNotEquals(slowed, slowedReverb)
  }

  @Test
  fun qualityChangesTheStreamThatIsPicked() {
    val low = SincDownloadRules.audioFormatFor("128")
    val high = SincDownloadRules.audioFormatFor("256")
    val best = SincDownloadRules.audioFormatFor("320")
    assertTrue(low.startsWith("bestaudio[abr<=128]/"))
    assertTrue(high.startsWith("bestaudio[ext=m4a][abr<=256]/"))
    assertEquals("bestaudio/best", best)
    // Every choice can fall back to whatever the source offers.
    for (format in listOf(low, high, best)) assertTrue(format.endsWith("/best"))
    assertEquals(SincDownloadRules.DEFAULT_AUDIO_FORMAT, SincDownloadRules.audioFormatFor(null))
  }

  @Test
  fun cacheKeysSeparateDownloadQuality() {
    fun key(quality: String?) = resolveCacheKey(
      "artist - song",
      175_000L,
      strict = true,
      format = SincDownloadRules.audioFormatFor(quality),
    )
    assertNotEquals(key("128"), key("320"))
    assertEquals(resolveCacheKey("artist - song", 175_000L, strict = true), key(null))
  }

  @Test
  fun sourceKeyIdentifiesTheSameUploadAcrossLinks() {
    val video = SincDownloadRules.sourceKey("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5")
    assertEquals(video, SincDownloadRules.sourceKey("https://youtu.be/dQw4w9WgXcQ?si=x"))
    assertNotEquals(video, SincDownloadRules.sourceKey("https://www.youtube.com/watch?v=aaaaaaaaaaa"))
    assertEquals(
      SincDownloadRules.sourceKey("https://soundcloud.com/a/song?in=set"),
      SincDownloadRules.sourceKey("https://m.soundcloud.com/a/song/"),
    )
    assertEquals("", SincDownloadRules.sourceKey(""))
  }

  @Test
  fun audiusWaitsForTheSearchOnlyWhenPlaying() {
    assertFalse(SincDownloadRules.audiusMayWin(strict = false, searchSettled = false, elapsedMs = 900))
    assertTrue(SincDownloadRules.audiusMayWin(strict = false, searchSettled = true, elapsedMs = 900))
    assertTrue(SincDownloadRules.audiusMayWin(strict = false, searchSettled = false, elapsedMs = 12_000))
    assertTrue(SincDownloadRules.audiusMayWin(strict = true, searchSettled = false, elapsedMs = 900))
  }

  @Test
  fun playbackRefusesAMusicVideoMuchLongerThanTheSong() {
    assertFalse(SincDownloadRules.isPlausibleLength(354_000, 274_000, strict = false))
    assertTrue(SincDownloadRules.isPlausibleLength(278_000, 274_000, strict = false))
    assertFalse(SincDownloadRules.isPlausibleLength(30_000, 274_000, strict = true))
  }

  @Test
  fun permissionGateRefusesEverythingExceptVerifiedPermitted() {
    assertTrue(permissionAllowsDownload("verified_permitted"))
    assertTrue(permissionAllowsDownload(" VERIFIED_PERMITTED "))
    assertFalse(permissionAllowsDownload("unknown"))
    assertFalse(permissionAllowsDownload("verified_restricted"))
    assertFalse(permissionAllowsDownload("not_permitted"))
    assertFalse(permissionAllowsDownload(null))
    assertFalse(permissionAllowsDownload(""))
  }

  @Test
  fun verificationNeedsBothSignalsForTheVerifiedClaim() {
    assertEquals("verified", verificationOutcome(true, true))
    assertEquals("partially_verified", verificationOutcome(true, false))
    assertEquals("partially_verified", verificationOutcome(false, true))
    assertEquals("unverified", verificationOutcome(false, false))
  }
}
