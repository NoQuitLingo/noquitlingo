package expo.modules.localdictionaries

import org.json.JSONObject
import org.json.JSONArray

internal const val PRESENTATION_VERSION = "linked-html-2"
// CSP hashes inline script text after HTML newline preprocessing, not raw
// checkout bytes. Use the same canonical text for both the hash and the page.
internal fun htmlScriptText(value: String) = value.replace("\r\n", "\n").replace("\r", "\n")
internal fun exact(value: JSONObject, keys: Set<String>) { if (value.keys().asSequence().toSet() != keys) fail("invalid-request") }
internal fun canonicalPath(value: String): Boolean = value.isNotEmpty() && value.length <= 1024 && value.none { it.code < 32 || it.code == 127 || it == ':' || it == '\\' } && !value.startsWith('/') && value.split('/').none { it.isEmpty() || it == "." || it == ".." }
internal fun presentationFields(op: String): Set<String> = when (op) {
  "presentation-begin" -> setOf("installationId", "revision", "documentId", "requestId")
  "presentation-stylesheet" -> setOf("presentationId", "capability", "path", "requestId")
  "presentation-publish" -> setOf("presentationId", "capability", "prepared", "theme", "requestId")
  "presentation-theme" -> setOf("presentationId", "capability", "theme")
  "presentation-action" -> setOf("presentationId", "capability", "linkId")
  "presentation-close" -> setOf("presentationId", "capability")
  else -> fail("invalid-request")
}
internal fun validatePresentationRequest(r: JSONObject) {
  if (r.has("capability") && (r.opt("capability") !is String || r.getString("capability").length < 32)) fail("invalid-request")
  if (r.has("path") && (r.opt("path") !is String || !canonicalPath(r.getString("path")) || !r.getString("path").endsWith(".css", true))) fail("invalid-request")
  if (r.has("theme")) validateTheme(r.getJSONObject("theme"))
  if (r.has("prepared")) validatePrepared(r.getJSONObject("prepared"))
}
internal fun validateTheme(t: JSONObject) {
  exact(t, setOf("background", "foreground", "link", "border", "fontFamily", "fontSize", "lineHeight", "colorScheme"))
  val color = Regex("^(#[0-9a-fA-F]{3,8}|rgba?\\([0-9., %]+\\)|hsla?\\([0-9., %deg]+\\))$")
  for (name in listOf("background", "foreground", "link", "border")) if (t.opt(name) !is String || t.getString(name).length > 100 || !color.matches(t.getString(name))) fail("invalid-request")
  if (t.opt("fontFamily") !is String || !Regex("^[a-zA-Z0-9 ,'\"-]{1,200}$").matches(t.getString("fontFamily")) || t.opt("fontSize") !is Number || t.getDouble("fontSize") !in 12.0..24.0 || t.opt("lineHeight") !is Number || t.getDouble("lineHeight") !in 1.0..2.5 || t.optString("colorScheme") !in setOf("light", "dark")) fail("invalid-request")
}
internal fun externalUrl(raw: String): Boolean {
  if (raw.length > 2048 || raw.any { it.code <= 32 || it.code == 127 }) return false
  return try { val u = java.net.URI(raw); u.scheme in setOf("http", "https") && !u.host.isNullOrEmpty() && u.rawUserInfo == null } catch (_: Exception) { false }
}
internal fun validatePrepared(p: JSONObject) {
  exact(p, setOf("version", "html", "css", "assets", "links", "warnings"))
  if (p.opt("version") != PRESENTATION_VERSION || p.opt("html") !is String || p.getString("html").toByteArray().size > 2 * 1024 * 1024 || p.opt("css") !is String || p.getString("css").toByteArray().size > 256 * 1024) fail("invalid-request")
  val assets = p.getJSONArray("assets"); val links = p.getJSONArray("links"); val warnings = p.getJSONArray("warnings")
  if (assets.length() > 128 || links.length() > 128 || warnings.length() > 8) fail("limit-exceeded")
  val ids = mutableSetOf<String>()
  for (i in 0 until assets.length()) {
    val a = assets.getJSONObject(i); exact(a, setOf("id", "path"))
    if (a.opt("id") !is String || !Regex("^a[0-9]{1,3}$").matches(a.getString("id")) || !ids.add(a.getString("id")) || a.opt("path") !is String || !canonicalPath(a.getString("path"))) fail("invalid-request")
  }
  val linkIds = mutableSetOf<String>()
  for (i in 0 until links.length()) {
    val l = links.getJSONObject(i)
    if (l.opt("id") !is String || !Regex("^l[0-9]{1,3}$").matches(l.getString("id")) || !linkIds.add(l.getString("id"))) fail("invalid-request")
    when (l.getString("kind")) {
      "entry" -> { exact(l, setOf("id", "kind", "word")); if (l.opt("word") !is String || l.getString("word").isBlank() || l.getString("word").contains('\u0000') || l.getString("word").toByteArray().size > 1024) fail("invalid-request") }
      "audio" -> { exact(l, setOf("id", "kind", "assetId")); if (l.opt("assetId") !is String || l.getString("assetId") !in ids) fail("invalid-request") }
      "external" -> { exact(l, setOf("id", "kind", "url")); if (l.opt("url") !is String || !externalUrl(l.getString("url"))) fail("invalid-request") }
      else -> fail("invalid-request")
    }
  }
  for (i in 0 until warnings.length()) if (warnings.opt(i) !in setOf("active-content-removed", "styles-limited", "assets-unavailable")) fail("invalid-request")
}
internal fun themeCss(t: JSONObject, preserve: Boolean): String {
  validateTheme(t)
  val palette = if (preserve) "" else "--ld-source-foreground:var(--ld-fg);--ld-source-background:transparent;"
  val colors = if (preserve) "" else "body{background:var(--ld-bg)!important;color:var(--ld-fg)!important}a{--ld-source-foreground:var(--ld-link);color:var(--ld-link)}"
  return ":root{color-scheme:${t.getString("colorScheme")};--ld-bg:${t.getString("background")};--ld-fg:${t.getString("foreground")};--ld-link:${t.getString("link")};--ld-border:${t.getString("border")};$palette}html{height:100%;background:var(--ld-bg)!important}body{background:var(--ld-bg);color:var(--ld-fg);box-sizing:border-box;margin:0;padding:12px;height:100%;font-family:${t.getString("fontFamily")};font-size:${t.getDouble("fontSize")}px;line-height:${t.getDouble("lineHeight")};overflow:auto;overflow-wrap:anywhere}$colors img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}td,th{border-color:var(--ld-border)}pre{white-space:pre-wrap}a[data-ld-link]{cursor:pointer}"
}
internal fun viewerEvent(raw: String, id: String, capability: String): JSONObject? = try {
  if (raw.toByteArray().size > 1024) null else {
    val r = JSONObject(raw)
    if (r.opt("presentationId") != id || r.opt("capability") != capability) null
    else when (r.optString("type")) {
      "ready", "media-error", "asset-error", "close" -> if (r.keys().asSequence().toSet() == setOf("type", "presentationId", "capability")) r else null
      "action" -> if (r.keys().asSequence().toSet() == setOf("type", "presentationId", "capability", "value") && r.opt("value") is String && Regex("^l[0-9]{1,3}$").matches(r.getString("value"))) r else null
      "scroll" -> if (r.keys().asSequence().toSet() == setOf("type", "presentationId", "capability", "value") && r.opt("value") is Number && r.getDouble("value") in 0.0..33554432.0) r else null
      else -> null
    }
  }
} catch (_: Exception) { null }
