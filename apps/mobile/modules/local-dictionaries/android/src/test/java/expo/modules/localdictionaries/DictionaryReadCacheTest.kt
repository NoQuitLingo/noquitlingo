package expo.modules.localdictionaries

import org.junit.Test
import org.junit.Assert.*

class DictionaryReadCacheTest {
  @Test fun hexFingerprintsRemainByteForByteCompatible() {
    val bytes = ByteArray(256) { it.toByte() }
    assertEquals(bytes.joinToString("") { "%02x".format(it) }, dictionaryHex(bytes))
    assertEquals("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824", digest("hello"))
  }
  @Test fun missingOptionalResourcesAreAlsoBoundedAndRevisionScoped() {
    val cache = DictionaryReadCache(8, 2)
    cache.put("source:r1:missing-font", null)
    assertTrue(cache.isMissing("source:r1:missing-font"))
    assertFalse(cache.isMissing("source:r2:missing-font"))
    cache.put("source:r1:other", null); cache.put("source:r1:third", null)
    assertFalse(cache.isMissing("source:r1:missing-font"))
    cache.clear(); assertFalse(cache.isMissing("source:r1:other"))
  }
  @Test fun resourcesAreBoundedByBytesAndEntryCountAndCanBeRetired() {
    val cache = DictionaryReadCache(8, 2)
    cache.put("source:r1:a", byteArrayOf(1, 2, 3))
    cache.put("source:r1:b", byteArrayOf(4, 5, 6))
    assertNotNull(cache.get("source:r1:a"))
    cache.put("source:r1:c", byteArrayOf(7, 8, 9))
    assertNull(cache.get("source:r1:b"))
    assertNull(cache.get("source:r2:a"))
    cache.put("source:r1:a", ByteArray(7))
    assertNull(cache.get("source:r1:c"))
    cache.put("oversized", ByteArray(9))
    assertNull(cache.get("oversized"))
    assertNotNull(cache.get("source:r1:a"))
    cache.clear(); assertNull(cache.get("source:r1:a"))
  }
}
