package com.sinc.app.modules

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceMemoryProfileTest {

  @Test
  fun `android low ram flag wins`() {
    assertTrue(DeviceMemoryProfile.classify(lowRamDevice = true, memoryClassMb = 512))
  }

  @Test
  fun `small heap class counts as low ram`() {
    assertTrue(DeviceMemoryProfile.classify(lowRamDevice = false, memoryClassMb = 128))
    assertTrue(DeviceMemoryProfile.classify(lowRamDevice = false, memoryClassMb = 96))
  }

  @Test
  fun `normal heap class without the flag is not low ram`() {
    assertFalse(DeviceMemoryProfile.classify(lowRamDevice = false, memoryClassMb = 256))
    assertFalse(DeviceMemoryProfile.classify(lowRamDevice = false, memoryClassMb = 512))
  }
}
