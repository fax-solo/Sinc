package com.sinc.app.modules

import com.sinc.app.modules.SincTrackVariant.Kind
import com.sinc.app.modules.SincTrackVariant.MatchStatus
import com.sinc.app.modules.SincTrackVariant.MismatchReason
import java.io.File
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Fixture table shared in spirit with trackVariant.test.ts (apps/mobile
 * TypeScript). Keep the two tables in sync: the strict download path runs the
 * Kotlin side, the direct-source path runs the TypeScript side, and both must
 * accept and reject exactly the same titles.
 */
class SincTrackVariantTest {

  private fun kinds(title: String): List<Kind> =
    SincTrackVariant.kindsOf(SincTrackVariant.parseIdentity(title))

  private fun status(requested: String, candidate: String): MatchStatus =
    SincTrackVariant.match(requested, candidate).status

  @Test
  fun `plain titles stay plain and ordinary words are not variants`() {
    assertEquals(emptyList<Kind>(), kinds("Daylight"))
    assertEquals(emptyList<Kind>(), kinds("Stayin' Alive"))
    assertEquals(emptyList<Kind>(), kinds("Slow Dancing"))
    assertEquals(emptyList<Kind>(), kinds("The Original"))
    assertEquals("the original", SincTrackVariant.parseIdentity("The Original").baseTitle)
  }

  @Test
  fun `bracket styles connectors and word order normalize to one identity`() {
    val variants = listOf(
      "Song (Slowed + Reverb)",
      "Song - Slowed and Reverb",
      "Song [Slowed & Reverb]",
      "Song (Reverb / Slowed)",
      "Song slowed reverb",
    )
    for (title in variants) {
      assertEquals(title, "song", SincTrackVariant.parseIdentity(title).baseTitle)
      assertEquals(title, setOf(Kind.SLOWED, Kind.REVERB), SincTrackVariant.parseIdentity(title).kinds)
    }
    assertEquals(
      SincTrackVariant.identityKey(variants[0]),
      SincTrackVariant.identityKey(variants[2]),
    )
  }

  @Test
  fun `compound variants are distinct from their parts`() {
    assertEquals(setOf(Kind.SLOWED), SincTrackVariant.parseIdentity("Song (Slowed)").kinds)
    assertEquals(setOf(Kind.SPED_UP), SincTrackVariant.parseIdentity("Song (Sped Up)").kinds)
    assertEquals(setOf(Kind.NIGHTCORE), SincTrackVariant.parseIdentity("Song (Nightcore)").kinds)
    assertEquals(setOf(Kind.DAYCORE), SincTrackVariant.parseIdentity("Song (Daycore)").kinds)
  }

  @Test
  fun `remix official remix and remaster are distinguished`() {
    val remix = SincTrackVariant.parseIdentity("Song (Remix)")
    assertEquals(setOf(Kind.REMIX), remix.kinds)
    assertFalse(remix.officialRemix)
    val official = SincTrackVariant.parseIdentity("Song (Official Remix)")
    assertEquals(setOf(Kind.REMIX), official.kinds)
    assertTrue(official.officialRemix)
    assertEquals(setOf(Kind.REMASTER), SincTrackVariant.parseIdentity("Song (Remastered 2011)").kinds)
    assertEquals(emptySet<Kind>(), SincTrackVariant.parseIdentity("Song (Official Audio)").kinds)
  }

  @Test
  fun `live acoustic instrumental extended radio edit and demo are recognized`() {
    assertEquals(setOf(Kind.LIVE), SincTrackVariant.parseIdentity("Song (Live at Wembley)").kinds)
    assertEquals(setOf(Kind.ACOUSTIC), SincTrackVariant.parseIdentity("Song [Acoustic]").kinds)
    assertEquals(setOf(Kind.INSTRUMENTAL), SincTrackVariant.parseIdentity("Song (Instrumentals)").kinds)
    assertEquals(setOf(Kind.EXTENDED), SincTrackVariant.parseIdentity("Song (Extended Mix)").kinds)
    assertEquals(setOf(Kind.RADIO_EDIT), SincTrackVariant.parseIdentity("Song (Radio Edit)").kinds)
    assertEquals(setOf(Kind.DEMO), SincTrackVariant.parseIdentity("Song (Demo)").kinds)
  }

  @Test
  fun `original album qualifiers are the plain recording`() {
    assertEquals(emptySet<Kind>(), SincTrackVariant.parseIdentity("Song (Original Mix)").kinds)
    assertEquals(emptySet<Kind>(), SincTrackVariant.parseIdentity("Song (Album Version)").kinds)
    assertEquals("song", SincTrackVariant.parseIdentity("Song (Original Mix)").baseTitle)
  }

  @Test
  fun `explicitly identified unmodeled versions become other`() {
    val identity = SincTrackVariant.parseIdentity("Song (Piano Version)")
    assertEquals(setOf(Kind.OTHER), identity.kinds)
    assertEquals(listOf("piano version"), identity.otherLabels)
  }

  @Test
  fun `original remix slowed and sped requests are accepted or rejected correctly`() {
    assertEquals(MatchStatus.MATCH, status("Song", "Song"))
    assertEquals(MatchStatus.MATCH, status("Song (Live)", "Song (Live)"))
    assertEquals(MatchStatus.MISMATCH, status("Song", "Song (Remix)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Remix)", "Song"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Remix)", "Song (Original)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Slowed)", "Song (Sped Up)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Sped Up)", "Song (Slowed)"))
  }

  @Test
  fun `slowed plus reverb requires both parts`() {
    val missing = SincTrackVariant.match("Song (Slowed + Reverb)", "Song")
    assertEquals(MatchStatus.MISMATCH, missing.status)
    assertEquals(MismatchReason.MISSING_REQUESTED_VARIANT, missing.reason)
    assertTrue(missing.missing.containsAll(listOf(Kind.SLOWED, Kind.REVERB)))

    val partial = SincTrackVariant.match("Song (Slowed + Reverb)", "Song (Slowed)")
    assertEquals(MatchStatus.MISMATCH, partial.status)
    assertEquals(listOf(Kind.REVERB), partial.missing)

    val extra = SincTrackVariant.match("Song (Slowed)", "Song (Slowed + Reverb)")
    assertEquals(MatchStatus.MISMATCH, extra.status)
    assertEquals(MismatchReason.UNREQUESTED_VARIANT, extra.reason)
    assertEquals(listOf(Kind.REVERB), extra.extra)
  }

  @Test
  fun `acoustic and live must be requested explicitly`() {
    assertEquals(MatchStatus.MISMATCH, status("Song", "Song (Acoustic)"))
    assertEquals(MatchStatus.MATCH, status("Song (Acoustic)", "Song (Acoustic)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Acoustic)", "Song"))
    assertEquals(MatchStatus.MISMATCH, status("Song", "Song (Live)"))
  }

  @Test
  fun `remaster is never a remix`() {
    assertEquals(MatchStatus.MATCH, status("Song", "Song (Remaster)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Remaster)", "Song (Remix)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Remix)", "Song (Remastered)"))
    assertEquals(MatchStatus.MATCH, status("Song (Remaster)", "Song (Remastered)"))
  }

  @Test
  fun `official remix needs proof but satisfies a plain remix request`() {
    assertEquals(MatchStatus.UNCERTAIN, status("Song (Official Remix)", "Song (Remix)"))
    assertEquals(MatchStatus.MATCH, status("Song (Remix)", "Song (Official Remix)"))
  }

  @Test
  fun `other variants only match the same label`() {
    assertEquals(MatchStatus.MATCH, status("Song (Piano Version)", "Song (Piano Version)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Piano Version)", "Song (Guitar Version)"))
  }

  @Test
  fun `Arabic visual twins fold in normalization`() {
    assertEquals(
      SincTrackVariant.parseIdentity("أغنية (Slowed)").baseTitle,
      SincTrackVariant.parseIdentity("اغنية (Slowed)").baseTitle,
    )
  }

  @Test
  fun `unknown version annotations are preserved as uncertainty`() {
    val identity = SincTrackVariant.parseIdentity("Song (Mystery Treatment)")
    assertTrue(identity.uncertain)
    assertEquals(listOf("mystery treatment"), identity.unknownLabels)
    assertEquals(MatchStatus.UNCERTAIN, status("Song", "Song (Mystery Treatment)"))
    assertEquals(MatchStatus.UNCERTAIN, status("Song (Mystery Treatment)", "Song"))
    assertNotEquals(
      SincTrackVariant.identityKey("Song (Mystery Treatment)"),
      SincTrackVariant.identityKey("Song"),
    )
  }

  @Test
  fun `release annotations do not make identity uncertain`() {
    assertFalse(SincTrackVariant.parseIdentity("Song (Deluxe Edition)").uncertain)
    assertFalse(SincTrackVariant.parseIdentity("Song (From the Movie)").uncertain)
    assertEquals(MatchStatus.MATCH, status("Song", "Song (Deluxe Edition)"))
  }

  @Test
  fun `extended mix and radio edit stay distinct`() {
    assertEquals(MatchStatus.MISMATCH, status("Song (Extended Mix)", "Song (Radio Edit)"))
    assertEquals(MatchStatus.MATCH, status("Song (Extended Mix)", "Song (Extended Mix)"))
  }

  @Test
  fun `reverb alone does not satisfy slowed plus reverb`() {
    assertEquals(MatchStatus.MISMATCH, status("Song (Slowed + Reverb)", "Song (Reverb)"))
  }

  @Test
  fun `sped up and nightcore never merge`() {
    assertEquals(MatchStatus.MISMATCH, status("Song (Sped Up)", "Song (Nightcore)"))
    assertEquals(MatchStatus.MISMATCH, status("Song (Nightcore)", "Song (Sped Up)"))
  }

  @Test
  fun `several simultaneous labels match in any order`() {
    val requested = "Song (Slowed + Reverb + Extended Mix)"
    val candidate = "Song [Extended Mix] - Reverb and Slowed"
    assertEquals(
      listOf(Kind.EXTENDED, Kind.REVERB, Kind.SLOWED),
      kinds(requested),
    )
    assertEquals(MatchStatus.MATCH, status(requested, candidate))
  }

  @Test
  fun `search labels keep requested variants and drop noise`() {
    assertTrue(SincTrackVariant.hasVariantLabel("Slowed + Reverb"))
    assertTrue(SincTrackVariant.hasVariantLabel("Live at Wembley"))
    assertTrue(SincTrackVariant.hasVariantLabel("Alternate Version"))
    assertFalse(SincTrackVariant.hasVariantLabel("Official Audio"))
    assertFalse(SincTrackVariant.hasVariantLabel("Alive"))
    assertFalse(SincTrackVariant.hasVariantLabel("feat. Someone"))
  }

  /**
   * Cross-language parity: the TypeScript suite reads the SAME table
   * (trackVariant.test.ts). A rule changed on one side but not the other
   * fails here or there instead of drifting silently.
   */
  @Test
  fun `shared variant fixtures agree with the TypeScript table`() {
    var dir: File? = File(System.getProperty("user.dir")).absoluteFile
    var fixtures: File? = null
    while (dir != null && fixtures == null) {
      val candidate = File(dir, "apps/mobile/src/services/library/variantFixtures.tsv")
      if (candidate.isFile) fixtures = candidate
      dir = dir.parentFile
    }
    val file = fixtures ?: error("variantFixtures.tsv not found from ${System.getProperty("user.dir")}")
    val rows = file.readLines()
      .map { it.trimEnd('\r') }
      .filter { it.isNotBlank() && !it.startsWith("#") }
    assertTrue("fixture table must not be empty", rows.size > 20)
    for (row in rows) {
      val parts = row.split('\t')
      assertEquals("fixture columns: $row", 3, parts.size)
      val title = parts[0]
      val expectedKinds =
        if (parts[1] == "-") emptyList() else parts[1].split(",").sorted()
      val identity = SincTrackVariant.parseIdentity(title)
      assertEquals(
        title,
        expectedKinds,
        identity.kinds.map { it.name.lowercase(Locale.ROOT) }.sorted(),
      )
      assertEquals(title, parts[2] == "true", identity.uncertain)
    }
  }
}
