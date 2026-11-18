package expo.modules.localdictionaries

import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject

class RequestValidationTest {
  @Test fun missingOrNullNativeTitlesUseTheBoundedFilename() {
    val fallback = "dictionary.mdx"
    assertEquals(fallback, dictionaryTitle(JSONObject(), fallback))
    assertEquals(fallback, dictionaryTitle(JSONObject().put("title", JSONObject.NULL), fallback))
    assertEquals(fallback, dictionaryTitle(JSONObject().put("title", " "), fallback))
    assertEquals("Authored title", dictionaryTitle(JSONObject().put("title", "Authored title"), fallback))
    assertEquals(256, dictionaryTitle(JSONObject(), "x".repeat(300)).length)
  }
  @Test fun acceptsClosedBoundedOperations() {
    assertEquals("catalog", validateRequest("{\"operation\":\"catalog\"}").getString("operation"))
    assertEquals("US", validateRequest("{\"operation\":\"lookup\",\"installationId\":\"opaque-id\",\"requestId\":\"opaque-request\",\"offset\":0,\"query\":\"US\"}").getString("query"))
  }
  @Test fun rejectsPathsUnknownFieldsSpoofedAndUnboundedRequests() {
    val requests = listOf(
      "{\"operation\":\"link\",\"requestId\":\"ok\",\"root\":\"/sdcard\"}",
      "{\"operation\":\"unlink\",\"folderId\":\"../outside\"}",
      "{\"operation\":\"enabled\",\"installationId\":\"opaque\",\"enabled\":1}",
      "{\"operation\":\"order\",\"installationIds\":[\"x\",\"x\"]}",
      "{\"operation\":\"lookup\",\"installationId\":\"x\",\"requestId\":\"x\",\"offset\":0.5,\"query\":\"US\"}",
      "{\"operation\":\"lookup\",\"installationId\":\"x\",\"requestId\":\"x\",\"offset\":0,\"query\":\"" + "a".repeat(1025) + "\"}",
      "{\"operation\":\"readFile\",\"path\":\"/etc/passwd\"}"
    )
    for (request in requests) {
      try { validateRequest(request); fail("Accepted unsafe payload") } catch (e: DictionaryFailure) { assertEquals("invalid-request", e.code) }
    }
  }
}
