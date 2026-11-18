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

/** A folder picker authorizes a dictionary bundle, not every sibling dictionary.
 * Dedicated subtrees can include arbitrarily named publisher assets. In mixed
 * directories, only unambiguous same-stem companions/numbered MDDs are inferred. */
internal fun automaticResourceAssignments(mdx: String, paths: Collection<String>): JSONArray? {
  if (!resourcePath(mdx)) return null
  val files = paths.filter { resourcePath(it) }.distinct()
  val mdxs = files.filter { it.endsWith(".mdx", true) }
  if (mdx !in mdxs) return null
  val root = mdx.substringBeforeLast('/', "")
  val name = mdx.substringAfterLast('/').dropLast(4).lowercase()
  if (mdxs.count { root.isEmpty() || it.startsWith("$root/") } == 1) {
    return JSONArray().put(JSONObject().put("kind", "directory").put("path", root))
  }
  if (mdxs.count { it.substringBeforeLast('/', "") == root && it.substringAfterLast('/').dropLast(4).lowercase() == name } != 1) return null
  val archive = Regex("^${Regex.escape(name)}(?:\\.([0-9]+))?\\.mdd$")
  val candidates = files.filter {
    val file = it.substringAfterLast('/').lowercase()
    it.substringBeforeLast('/', "") == root && !file.endsWith(".mdx") &&
      (file.substringBeforeLast('.', "") == name || archive.matches(file))
  }
  val parts = candidates.filter { it.endsWith(".mdd", true) }.map {
    archive.matchEntire(it.substringAfterLast('/').lowercase())!!.groupValues[1].trimStart('0').ifEmpty { "0" }
  }
  val ambiguousArchives = parts.size > 32 || parts.distinct().size != parts.size
  val names = candidates.groupingBy { it.lowercase() }.eachCount()
  val assignments = candidates.filter { candidate ->
    (!candidate.endsWith(".mdd", true) || !ambiguousArchives) && names[candidate.lowercase()] == 1
  }.sorted().map { JSONObject().put("kind", "file").put("path", it) }
  if (assignments.isEmpty() || assignments.size > 256) return null
  return JSONArray(assignments)
}

internal fun resourceGrantForScan(previous: JSONObject?, mdx: String, paths: Collection<String>, complete: Boolean): JSONObject? {
  // Explicit choices, including an empty selection, are never overwritten.
  if (previous != null && !previous.optBoolean("automatic")) return previous
  // An incomplete listing cannot prove ownership or broaden a previous grant.
  if (!complete) return previous
  val assignments = automaticResourceAssignments(mdx, paths) ?: return null
  if (previous?.getJSONArray("assignments")?.toString() == assignments.toString()) return previous
  return JSONObject().put("revision", token()).put("automatic", true).put("assignments", assignments)
}

/** Presentation reads use only the source-scoped grant established by linking or Settings. */
internal fun resourceAssigned(grant: JSONObject?, path: String): Boolean {
  if (grant == null || !resourcePath(path)) return false
  val rows = grant.getJSONArray("assignments")
  return (0 until rows.length()).any { index ->
    val a = rows.getJSONObject(index); val target = a.getString("path")
    if (a.getString("kind") == "file") target == path else target.isEmpty() || path.startsWith("$target/")
  }
}
