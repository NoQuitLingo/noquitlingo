package expo.modules.localdictionaries

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DictionaryRecoveryTest {
  @Test fun staleBaselineCanRecoverOnlyAfterNativeValidationOfTheSameOriginal() {
    val saved = JSONObject().put("uri", "original").put("identity", "old-mount").put("size", "12")
    var reads = 0
    var validated = false
    val recovered = revalidateDictionaryFile(saved, { candidate ->
      assertEquals("original", candidate.getString("uri"))
      if (++reads == 2) assertTrue(validated)
      candidate.put("size", "16")
      "current-mount"
    }, { candidate ->
      assertEquals("16", candidate.getString("size"))
      validated = true
    })
    assertEquals("current-mount", recovered.getString("identity"))
    assertEquals("16", recovered.getString("size"))
    assertEquals("old-mount", saved.getString("identity"))
    assertEquals("12", saved.getString("size"))
  }

  @Test fun invalidOrChangingOriginalsDoNotReplaceTheSavedBaseline() {
    val saved = JSONObject().put("identity", "saved")
    try {
      revalidateDictionaryFile(saved, { "readable" }, { throw DictionaryFailure("unsupported") })
      fail("accepted an invalid dictionary")
    } catch (error: DictionaryFailure) { assertEquals("unsupported", error.code) }
    var reads = 0
    try {
      revalidateDictionaryFile(saved, { (++reads).toString() }, {})
      fail("accepted a file changed during validation")
    } catch (error: DictionaryFailure) { assertEquals("source-changed", error.code) }
    assertEquals("saved", saved.getString("identity"))
  }

  @Test fun anExistingIndexDoesNotTrapAnEnabledSourceInErrorButAutomaticRepairIsFinite() {
    val source = JSONObject().put("enabled", true).put("status", "error").put("code", "source-changed").put("index", "derived.index")
    assertEquals(DictionaryPreparationMode.RECOVER, dictionaryPreparationMode(source, recoveryAttempted = false))
    assertNull(dictionaryPreparationMode(source, recoveryAttempted = true))
    source.put("enabled", false)
    assertNull(dictionaryPreparationMode(source, recoveryAttempted = false))
    source.put("enabled", true).put("status", "permission-required").put("code", "permission-required")
    assertNull(dictionaryPreparationMode(source, recoveryAttempted = false))
    source.put("status", "ready").remove("code")
    assertNull(dictionaryPreparationMode(source, recoveryAttempted = false))
    source.remove("index")
    assertEquals(DictionaryPreparationMode.BUILD, dictionaryPreparationMode(source, recoveryAttempted = true))
  }

  @Test fun recoveryDoesNotRetryPermissionMissingUnsupportedOrCancellationFailures() {
    assertTrue(recoverableDictionaryFailure("source-changed"))
    assertTrue(recoverableDictionaryFailure("read-failed"))
    assertTrue(recoverableDictionaryFailure("invalid-dictionary", indexed = true))
    assertFalse(recoverableDictionaryFailure("invalid-dictionary"))
    for (code in listOf("permission-required", "missing", "unsupported", "cancelled", "limit-exceeded")) {
      assertFalse(code, recoverableDictionaryFailure(code))
    }
  }
}
