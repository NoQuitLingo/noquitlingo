package expo.modules.localdictionaries

import org.json.JSONArray
import org.json.JSONObject

/** Logical names under an already linked folder; never native paths or URIs. */
internal fun resourcePath(value: String, root: Boolean = false): Boolean =
  value.length <= 1024 && ((root && value.isEmpty()) || (value.isNotEmpty() &&
    value.none { it <= '\u001f' || it == '\u007f' || it == '\\' || it == ':' } &&
    value.split('/').none { it.isEmpty() || it == "." || it == ".." }))

internal fun resourceAssignments(value: JSONArray): JSONArray {
  if (value.length() > 256) fail("invalid-request")
  val rows = (0 until value.length()).map { index ->
    val row = value.optJSONObject(index) ?: fail("invalid-request")
    if (row.keys().asSequence().toSet() != setOf("kind", "path") || row.opt("path") !is String) fail("invalid-request")
    val kind = row.optString("kind"); val path = row.getString("path")
    if (kind !in setOf("file", "directory") || !resourcePath(path, kind == "directory")) fail("invalid-request")
    kind to path
  }
  if (rows.toSet().size != rows.size) fail("invalid-request")
  return JSONArray(rows.sortedWith(compareBy<Pair<String, String>> { it.first }.thenBy { it.second })
    .map { (kind, path) -> JSONObject().put("kind", kind).put("path", path) })
}

/** Legacy discovery never becomes an implicit grant, including in static mode. */
internal fun resourceAssigned(grant: JSONObject?, path: String): Boolean {
  if (grant == null || !resourcePath(path)) return false
  val rows = grant.getJSONArray("assignments")
  return (0 until rows.length()).any { index ->
    val a = rows.getJSONObject(index); val target = a.getString("path")
    if (a.getString("kind") == "file") target == path else target.isEmpty() || path.startsWith("$target/")
  }
}
