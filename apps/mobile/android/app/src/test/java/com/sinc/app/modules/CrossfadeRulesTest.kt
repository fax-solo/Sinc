package com.sinc.app.modules

import com.sinc.app.modules.CrossfadeRules.Style
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CrossfadeRulesTest {

  @Test
  fun `ordinary songs overlap as long as was chosen`() {
    assertEquals(6_000L, CrossfadeRules.lengthMs(6_000, 200_000, 180_000))
    assertEquals(6_000L, CrossfadeRules.lengthMs(6_000, 200_000, 0))
  }

  @Test
  fun `short songs spend at most a third on it`() {
    assertEquals(10_000L, CrossfadeRules.lengthMs(12_000, 30_000, 200_000))
    assertEquals(5_000L, CrossfadeRules.lengthMs(12_000, 200_000, 15_000))
  }

  @Test
  fun `nothing overlaps when a song is tiny or its length unknown`() {
    assertEquals(0L, CrossfadeRules.lengthMs(6_000, 2_000, 200_000))
    assertEquals(0L, CrossfadeRules.lengthMs(6_000, Long.MIN_VALUE + 1, 200_000))
  }

  @Test
  fun `every style starts with the old song and ends with the new one`() {
    for (style in Style.entries) {
      val start = CrossfadeRules.gains(style, 0f)
      assertEquals(1f, start.outgoing, 0.001f)
      assertEquals(0f, start.incoming, 0.001f)
      val end = CrossfadeRules.gains(style, 1f)
      assertEquals(0f, end.outgoing, 0.001f)
      assertEquals(1f, end.incoming, 0.001f)
    }
  }

  @Test
  fun `volumes only ever move one way`() {
    for (style in Style.entries) {
      val steps = (0..100).map { CrossfadeRules.gains(style, it / 100f) }
      assertTrue(steps.zipWithNext().all { (a, b) -> b.outgoing <= a.outgoing })
      assertTrue(steps.zipWithNext().all { (a, b) -> b.incoming >= a.incoming })
    }
  }

  @Test
  fun `smooth keeps the same loudness all the way`() {
    for (i in 0..10) {
      val (old, new) = CrossfadeRules.gains(Style.SMOOTH, i / 10f)
      assertEquals(1f, old * old + new * new, 0.001f)
    }
  }

  @Test
  fun `an unknown style is smooth`() {
    assertEquals(Style.MIX, Style.of("mix"))
    assertEquals(Style.SMOOTH, Style.of("other"))
    assertEquals(Style.SMOOTH, Style.of(null))
  }
}
