package expo.modules.localdictionaries

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DictionaryResourcesTest {
  @Test fun discoveryIsNotAuthorityAndDirectoriesIncludeFutureFiles() {
    val grant = JSONObject().put("revision", "one").put("assignments", resourceAssignments(JSONArray("""[
      {"kind":"file","path":"A.mdd"}, {"kind":"directory","path":"shared/fonts"}
    ]""")))
    assertFalse(resourceAssigned(null, "A.mdd"))
    assertTrue(resourceAssigned(grant, "A.mdd"))
    assertFalse(resourceAssigned(grant, "B.mdd"))
    assertTrue(resourceAssigned(grant, "shared/fonts/future.woff2"))
    assertFalse(resourceAssigned(grant, "shared/fonts-private/key.ini"))
    assertFalse(resourceAssigned(grant, "shared/fonts/../private.ini"))
    grant.put("assignments", JSONArray())
    assertFalse(resourceAssigned(grant, "A.mdd"))
  }
  @Test fun resourceRequestsAreClosedAndBounded() {
    validateRequest("""{"operation":"resources-list","installationId":"source","directory":"","offset":0,"requestId":"list"}""")
    validateRequest("""{"operation":"resources-assign","installationId":"source","grantRevision":"unconfigured","assignments":[{"kind":"directory","path":""}],"requestId":"assign"}""")
    for (path in listOf("../key", "/absolute", "a//b", "a/./b", "C:/key", "")) {
      try { resourceAssignments(JSONArray().put(JSONObject().put("kind", "file").put("path", path))); fail("accepted $path") }
      catch (e: DictionaryFailure) { assertEquals("invalid-request", e.code) }
    }
    try { resourceAssignments(JSONArray("""[{"kind":"file","path":"a"},{"kind":"file","path":"a"}]""")); fail("accepted duplicates") }
    catch (e: DictionaryFailure) { assertEquals("invalid-request", e.code) }
  }
  @Test fun retiredWorkKeepsReservationsUntilItActuallyDrains() {
    val budget = DictionaryWorkBudget(2, 16)
    val finishOld = budget.reserve(16)
    // Cancellation changes delivery authority, not this physical-work ledger.
    repeat(20) {
      try { budget.reserve(8); fail("retired work created capacity") }
      catch (e: DictionaryFailure) { assertEquals("limit-exceeded", e.code) }
      assertEquals(1 to 16L, budget.usage())
    }
    finishOld(); finishOld()
    val finishNext = budget.reserve(8)
    assertEquals(1 to 8L, budget.usage())
    finishNext()
    assertEquals(0 to 0L, budget.usage())
  }
}
