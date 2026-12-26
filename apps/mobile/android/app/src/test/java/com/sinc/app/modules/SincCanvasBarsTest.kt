package com.sinc.app.modules

import org.junit.Assert.assertEquals
import org.junit.Test

class SincCanvasBarsTest {
  private val barred = listOf(0, 0, 90, 80, 90, 90, 90, 90, 0, 0)
  private val dark = List(10) { 0 }

  @Test
  fun `takes the bar that every picture shows`() {
    assertEquals(0.2f, SincCanvasBars.common(listOf(barred, dark, barred)), 0.001f)
    assertEquals(0f, SincCanvasBars.common(listOf(barred, List(10) { 90 })), 0.001f)
  }

  @Test
  fun `a dark or barely lit scene has no bars`() {
    assertEquals(0f, SincCanvasBars.common(listOf(dark)), 0.001f)
    assertEquals(0f, SincCanvasBars.common(emptyList()), 0.001f)
    assertEquals(0f, SincCanvasBars.common(listOf(listOf(0, 0, 0, 0, 90, 90, 0, 0, 0, 0))), 0.001f)
  }
}
