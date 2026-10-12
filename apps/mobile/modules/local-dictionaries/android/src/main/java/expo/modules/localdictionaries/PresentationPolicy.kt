package expo.modules.localdictionaries

import org.json.JSONObject
import org.jsoup.Jsoup
import org.jsoup.nodes.DataNode
import java.net.URI
import java.net.URLEncoder

internal fun exact(value: JSONObject, keys: Set<String>) { if (value.keys().asSequence().toSet() != keys) fail("invalid-request") }
internal fun canonicalPath(value: String): Boolean = value.isNotEmpty() && value.length <= 1024 && value.none { it.code < 32 || it.code == 127 || it == ':' || it == '\\' } && !value.startsWith('/') && value.split('/').none { it.isEmpty() || it == "." || it == ".." }
internal fun validateTheme(t: JSONObject) {
  exact(t, setOf("background", "foreground", "link", "border", "fontFamily", "fontSize", "lineHeight", "colorScheme"))
  val color = Regex("^(#[0-9a-fA-F]{3,8}|rgba?\\([0-9., %]+\\)|hsla?\\([0-9., %deg]+\\))$")
  for (name in listOf("background", "foreground", "link", "border")) if (t.opt(name) !is String || t.getString(name).length > 100 || !color.matches(t.getString(name))) fail("invalid-request")
  if (t.opt("fontFamily") !is String || !Regex("^[a-zA-Z0-9 ,'\"-]{1,200}$").matches(t.getString("fontFamily")) || t.opt("fontSize") !is Number || t.getDouble("fontSize") !in 12.0..24.0 || t.opt("lineHeight") !is Number || t.getDouble("lineHeight") !in 1.0..2.5 || t.optString("colorScheme") !in setOf("light", "dark")) fail("invalid-request")
}
internal fun validatePage(raw: String): JSONObject {
  if (raw.toByteArray().size > 4096) fail("invalid-request")
  val r = JSONObject(raw)
  exact(r, setOf("pageId", "installationId", "revision", "documentId", "theme"))
  for (name in listOf("pageId", "installationId", "revision", "documentId")) if (r.opt(name) !is String || !Regex("^[a-zA-Z0-9_-]{1,100}$").matches(r.getString(name))) fail("invalid-request")
  validateTheme(r.getJSONObject("theme"))
  return r
}
internal fun themeCss(t: JSONObject, preserve: Boolean): String {
  validateTheme(t)
  // Keep a light content surface in dark app chrome. Publisher light panels
  // often inherit text color: injecting white text makes them unreadable.
  // Full dark conversion would need invasive publisher-specific rewriting.
  val dark = t.getString("colorScheme") == "dark"
  val background = if (dark) "#ffffff" else t.getString("background")
  val foreground = if (dark) "#111111" else t.getString("foreground")
  val link = if (dark) "#1d4ed8" else t.getString("link")
  val defaults = "html{background:$background;color:$foreground;font-family:${t.getString("fontFamily")};font-size:${t.getDouble("fontSize")}px;line-height:${t.getDouble("lineHeight")};color-scheme:light}body{margin:0;padding:12px}"
  // No universal font/color overrides: publisher icons, special fonts, grids,
  // visibility toggles and charts must keep their own styles.
  return defaults + if (preserve) "" else "body{background:$background;color:$foreground}a{color:$link}"
}
// MDict entry links may include a publisher sense anchor. It is not part of
// the lookup key. Decode only the term; preserve literal '+' and encoded '#'.
internal fun entryTerm(value: String): String? = runCatching {
  java.net.URLDecoder.decode(value.substringBefore('#').replace("+", "%2B"), "UTF-8").trim()
}.getOrNull()?.takeIf { term -> term.isNotEmpty() && term.toByteArray().size <= 1024 && term.none { it.code < 32 || it.code == 127 } }
internal data class RuntimeDocument(val html: String, val scripts: Set<String>)
/** MDict format adaptation, NOT a sanitizer. The WebView host owns permissions.
 * Relative paths, selectors, handlers and publisher script text remain intact. */
internal fun runtimeDocument(text: String, stylesheets: List<String>, url: String, actionPrefix: String, theme: JSONObject, preserve: Boolean): RuntimeDocument {
  if (text.toByteArray().size > 2 * 1024 * 1024) fail("limit-exceeded")
  val doc = Jsoup.parse(text)
  doc.outputSettings().prettyPrint(false)
  for (node in doc.getAllElements()) for (name in listOf("href", "src", "poster")) {
    if (!node.hasAttr(name)) continue
    val value = node.attr(name)
    when {
      value.startsWith("file://", true) -> node.attr(name, value.substring(7).replace('\\', '/').trimStart('/'))
      // A fragment-only MDict entry is an in-document jump, not a new lookup.
      // Keep native browser anchor handling (including named <a> targets).
      name == "href" && value.startsWith("entry://#", true) -> node.attr(name, value.substring(8))
      name == "href" && (value.startsWith("entry://", true) || value.startsWith("sound://", true)) -> {
        val kind = if (value.startsWith("entry", true)) "entry" else "sound"
        node.attr(name, "$actionPrefix$kind/" + URLEncoder.encode(value.substring(8), "UTF-8").replace("+", "%20"))
      }
    }
  }
  val head = doc.head()
  if (head.select("meta[charset]").isEmpty()) head.prependElement("meta").attr("charset", "utf-8")
  if (head.select("meta[name=viewport]").isEmpty()) head.prependElement("meta").attr("name", "viewport").attr("content", "width=device-width,initial-scale=1")
  for (path in stylesheets) if (canonicalPath(path) && doc.select("link[href]").none { it.attr("href") == path }) head.appendElement("link").attr("rel", "stylesheet").attr("href", path)
  val style = if (preserve) head.prependElement("style") else head.appendElement("style")
  style.attr("id", "ld-app-theme").appendChild(DataNode(themeCss(theme, preserve)))
  val scripts = doc.select("script[src]").mapNotNull { runCatching { URI(url).resolve(it.attr("src")).path }.getOrNull() }.toSet()
  return RuntimeDocument(doc.outerHtml(), scripts)
}
internal fun runtimeMime(path: String, scripts: Set<String>): String = when {
  path in scripts || path.endsWith(".js", true) || path.endsWith(".mjs", true) -> "application/javascript"
  else -> when (path.substringAfterLast('.').lowercase()) {
    "css" -> "text/css"; "json" -> "application/json"; "svg" -> "image/svg+xml"
    "png" -> "image/png"; "jpg", "jpeg" -> "image/jpeg"; "gif" -> "image/gif"; "webp" -> "image/webp"; "ico" -> "image/x-icon"
    "mp3" -> "audio/mpeg"; "wav", "spx" -> "audio/wav"; "ogg" -> "audio/ogg"; "m4a" -> "audio/mp4"
    "woff" -> "font/woff"; "woff2" -> "font/woff2"; "ttf" -> "font/ttf"; "otf" -> "font/otf"
    "html", "htm" -> "text/html"; "txt", "ini" -> "text/plain"
    else -> "application/octet-stream"
  }
}
