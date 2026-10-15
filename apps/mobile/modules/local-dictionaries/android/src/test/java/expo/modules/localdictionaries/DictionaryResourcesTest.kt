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
  @Test fun linkingDedicatedBundlesIncludesArbitraryPublisherResourcesButNotSiblings() {
    val paths = listOf("First/Book.mdx", "First/Book.mdd", "First/styles/main.css", "First/runtime.js", "Second/Book.mdx", "Second/Book.mdd")
    val grant = resourceGrantForScan(null, "First/Book.mdx", paths, true)!!
    val assigned = grant.getJSONArray("assignments")
    assertEquals(1, assigned.length())
    assertEquals("directory", assigned.getJSONObject(0).getString("kind"))
    assertEquals("First", assigned.getJSONObject(0).getString("path"))
    assertTrue(resourceAssigned(grant, "First/styles/main.css"))
    assertTrue(resourceAssigned(grant, "First/runtime.js"))
    assertFalse(resourceAssigned(grant, "Second/Book.mdd"))
    assertFalse(resourceAssigned(grant, "private.ini"))
    val root = automaticResourceAssignments("Book.MDX", listOf("Book.MDX", "publisher.css"))!!.getJSONObject(0)
    assertEquals("directory", root.getString("kind"))
    assertEquals("", root.getString("path"))
  }
  @Test fun mixedFoldersOnlyAttachUnambiguousNamedCompanionsAndNumberedArchives() {
    val paths = listOf("Book.mdx", "Other.mdx", "Book.MDD", "Book.2.mdd", "Book.10.mdd", "Book.css", "Book.js", "Other.mdd", "shared.css")
    val grant = resourceGrantForScan(null, "Book.mdx", paths, true)!!
    val assignments = grant.getJSONArray("assignments")
    assertEquals(setOf("Book.MDD", "Book.2.mdd", "Book.10.mdd", "Book.css", "Book.js"), (0 until assignments.length()).map { assignments.getJSONObject(it).getString("path") }.toSet())
    assertFalse(resourceAssigned(grant, "Other.mdd"))
    assertFalse(resourceAssigned(grant, "shared.css"))
    assertNull(automaticResourceAssignments("Book.mdx", listOf("Book.mdx", "BOOK.MDX", "Book.mdd")))
    assertNull(automaticResourceAssignments("Book.mdx", listOf("Book.mdx", "Other.mdx", "Book.mdd", "Book.0.mdd")))
  }
  @Test fun rescansRecomputeAutomaticChoicesButKeepExplicitAndPartialChoices() {
    val paths = listOf("Books/Book.mdx", "Books/Book.mdd")
    val automatic = resourceGrantForScan(null, "Books/Book.mdx", paths, true)!!
    assertSame(automatic, resourceGrantForScan(automatic, "Books/Book.mdx", paths, true))
    val mixed = paths + "Books/Other.mdx"
    val narrowed = resourceGrantForScan(automatic, "Books/Book.mdx", mixed, true)!!
    val assigned = narrowed.getJSONArray("assignments")
    assertEquals(1, assigned.length())
    assertEquals("file", assigned.getJSONObject(0).getString("kind"))
    assertEquals("Books/Book.mdd", assigned.getJSONObject(0).getString("path"))
    assertNotEquals(automatic.getString("revision"), narrowed.getString("revision"))
    assertSame(automatic, resourceGrantForScan(automatic, "Books/Book.mdx", mixed, false))
    assertNull(resourceGrantForScan(null, "Books/Book.mdx", paths, false))
    val explicit = JSONObject().put("revision", "saved").put("assignments", JSONArray())
    assertSame(explicit, resourceGrantForScan(explicit, "Books/Book.mdx", paths, true))
    explicit.put("assignments", JSONArray("""[{"kind":"file","path":"shared.css"}]"""))
    assertSame(explicit, resourceGrantForScan(explicit, "Books/Book.mdx", mixed, true))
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
