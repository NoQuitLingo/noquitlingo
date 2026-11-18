package expo.modules.localdictionaries

import org.json.JSONObject

internal fun recoverableDictionaryFailure(code: String, indexed: Boolean = false) =
  code == "source-changed" || code == "read-failed" || (indexed && code == "invalid-dictionary")

internal enum class DictionaryPreparationMode { BUILD, RECOVER }

internal fun dictionaryPreparationMode(source: JSONObject, recoveryAttempted: Boolean): DictionaryPreparationMode? {
  if (!source.getBoolean("enabled")) return null
  val status = source.optString("status")
  if (status == "error" && recoverableDictionaryFailure(source.optString("code"), source.has("index"))) {
    return if (recoveryAttempted) null else DictionaryPreparationMode.RECOVER
  }
  return if (!source.has("index") && status in setOf("ready", "preparing")) DictionaryPreparationMode.BUILD else null
}

/** A saved descriptor fingerprint can become stale after a storage remount.
 * Accept a new baseline only after the original is readable, the native reader
 * validates it, and the same identity still holds afterwards. Never mutate the
 * saved record on failure or accept a file changing during validation. */
internal fun revalidateDictionaryFile(
  saved: JSONObject,
  identity: (JSONObject) -> String,
  validate: (JSONObject) -> Unit,
): JSONObject {
  val candidate = JSONObject(saved.toString())
  val observed = identity(candidate)
  validate(candidate)
  if (identity(candidate) != observed) fail("source-changed")
  return candidate.put("identity", observed)
}
