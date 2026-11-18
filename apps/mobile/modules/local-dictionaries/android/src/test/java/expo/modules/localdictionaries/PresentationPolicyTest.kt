package expo.modules.localdictionaries

import org.junit.Test
import org.junit.Assert.*
import org.json.JSONObject
import org.jsoup.Jsoup
import java.nio.ByteBuffer

class PresentationPolicyTest {
  private fun theme() = JSONObject().put("background", "#fff").put("foreground", "#111").put("link", "#222").put("border", "#333").put("fontFamily", "Arial, sans-serif").put("fontSize", 16).put("lineHeight", 1.5).put("colorScheme", "light")
  private fun bad(action: () -> Unit) { try { action(); fail("test-expected-rejection") } catch (e: DictionaryFailure) { assertNotEquals("test-expected-rejection", e.code) } }
  @Test fun nativePageAcceptsOnlyOpaqueReferencesAndBoundedTheme() {
    val spec = JSONObject().put("pageId", "page").put("installationId", "source").put("revision", "revision").put("documentId", "document").put("theme", theme())
    validatePage(spec.toString())
    bad { validatePage(JSONObject(spec.toString()).put("html", "<script>app()</script>").toString()) }
    bad { validatePage(JSONObject(spec.toString()).put("documentId", "../private").toString()) }
    bad { validateTheme(theme().put("background", "red;}</style>")) }
    bad { validateTheme(theme().put("url", "https://remote.test")) }
    // The replaced prepared-document/bridge protocol is not retained on Android.
    bad { validateRequest("""{"operation":"presentation-begin","installationId":"source","revision":"revision","documentId":"doc","requestId":"request"}""") }
  }
  @Test fun preservesPublisherScriptsSelectorsFontsAndControls() {
    val html = """<!doctype html><html><head><style>.icon{font-family:PublisherIcons}.hidden{display:none}</style><script src="runtime.ini"></script></head><body><i class="icon" data-icon="x"></i><button onclick="document.querySelector('.hidden').classList.remove('hidden')">Reveal</button><p class="hidden">Translation</p><canvas id="chart"></canvas><input type="range"><script>window.chart = [1, 2];</script></body></html>"""
    val result = runtimeDocument(html, listOf("entry.css"), "https://page.dictionary.invalid/book/_entry.html", "/actions/", theme(), false)
    val doc = Jsoup.parse(result.html)
    assertEquals("PublisherIcons", Regex("font-family:([^}]+)").find(doc.select("style").first()!!.data())!!.groupValues[1])
    assertEquals("document.querySelector('.hidden').classList.remove('hidden')", doc.select("button").attr("onclick"))
    assertEquals("window.chart = [1, 2];", doc.select("script").last()!!.data())
    assertEquals(1, doc.select("canvas#chart").size)
    assertEquals(1, doc.select("input[type=range]").size)
    assertEquals(setOf("/book/runtime.ini"), result.scripts)
    assertEquals("application/javascript", runtimeMime("/book/runtime.ini", result.scripts))
    assertEquals("text/plain", runtimeMime("/book/settings.ini", result.scripts))
    assertFalse(result.html.contains("linkedDictionaryBridge"))
  }
  @Test fun adaptsOnlyMdictAliasesAndKeepsOrdinaryLogicalPaths() {
    val html = """<link rel="stylesheet" href="file://entry.css"><a href="entry://ice%20cream">Entry</a><a href="sound://voice/UK.mp3">Sound</a><img src="pictures/logo.png"><a href="#sense">Sense</a>"""
    val result = runtimeDocument(html, listOf("entry.css"), "https://page.dictionary.invalid/book/_entry.html", "/actions/", theme(), false)
    val doc = Jsoup.parse(result.html)
    assertEquals(1, doc.select("link[href=entry.css]").size)
    assertEquals("/actions/entry/ice%2520cream", doc.select("a").get(0).attr("href"))
    assertEquals("/actions/sound/voice%2FUK.mp3", doc.select("a").get(1).attr("href"))
    assertEquals("pictures/logo.png", doc.select("img").attr("src"))
    assertEquals("#sense", doc.select("a").get(2).attr("href"))
  }
  @Test fun fragmentOnlyMdictEntriesRemainNativeDocumentJumps() {
    val html = """<a href="entry://#_hkb3">Section</a><a href="ENTRY://#sense%20two">Encoded</a><a name="_hkb3">Third section</a><a href="entry://apple#sense">Other entry</a>"""
    val doc = Jsoup.parse(runtimeDocument(html, emptyList(), "https://page.dictionary.invalid/_entry.html", "/actions/", theme(), false).html)
    assertEquals("#_hkb3", doc.select("a").get(0).attr("href"))
    assertEquals("#sense%20two", doc.select("a").get(1).attr("href"))
    assertEquals("_hkb3", doc.select("a").get(2).attr("name"))
    assertEquals("/actions/entry/apple%23sense", doc.select("a").get(3).attr("href"))
  }
  @Test fun entrySenseAnchorsAreNotLookupKeys() {
    assertEquals("cooking apple", entryTerm("cooking%20apple#publisher_sense"))
    assertEquals("C++", entryTerm("C++"))
    assertEquals("C#", entryTerm("C%23"))
    assertNull(entryTerm("%0a"))
    assertNull(entryTerm("#sense"))
  }
  @Test fun themeUsesDefaultsRatherThanUniversalIconOrLayoutOverrides() {
    val css = themeCss(theme(), false)
    assertTrue(css.contains("background:#fff"))
    assertTrue(css.contains("a{color:#222}"))
    assertFalse(css.contains("*{"))
    assertFalse(css.contains("display:"))
    val dark = themeCss(theme().put("background", "#111").put("foreground", "#fff").put("colorScheme", "dark"), false)
    assertTrue(dark.contains("body{background:#ffffff;color:#111111}"))
    assertTrue(dark.contains("color-scheme:light"))
    val preserved = Jsoup.parse(runtimeDocument("<style>body{color:red}</style>", emptyList(), "https://page.dictionary.invalid/_entry.html", "/actions/", theme(), true).html)
    assertEquals("ld-app-theme", preserved.select("style").first()!!.id())
  }
  @Test fun logicalPathsAreDecodedNamesNotMachineUris() {
    assertTrue(canonicalPath("a#b.png")); assertTrue(canonicalPath("a%20b.png")); assertFalse(canonicalPath("../private")); assertFalse(canonicalPath("C:/private")); assertFalse(canonicalPath("/private"))
  }
  @Test fun optionalFontsUseStyleFeedbackWithoutSuppressingRealMediaFailures() {
    for (path in listOf("fonts/Optima LT.ttf", "font.WOFF2", "ipa.otf")) assertEquals("style-error", dictionaryAssetFailureType(path))
    for (path in listOf("img/apple.jpg", "voice.mp3", "font.ttf.png", null)) assertEquals("asset-error", dictionaryAssetFailureType(path))
  }
  @Test fun widerIllustrationsKeepTheExistingPixelBudget() {
    fun png(width: Int, height: Int): ByteArray {
      val bytes = ByteArray(33); val b = ByteBuffer.wrap(bytes)
      byteArrayOf(137.toByte(), 80, 78, 71, 13, 10, 26, 10).copyInto(bytes)
      b.putInt(8, 13); "IHDR".toByteArray().copyInto(bytes, 12); b.putInt(16, width); b.putInt(20, height)
      return bytes
    }
    for ((width, height) in listOf(2168 to 1760, 4096 to 1024, 2048 to 2048)) {
      assertEquals((width * height).toLong(), mediaInfo("image.png", png(width, height))?.pixels)
    }
    for ((width, height) in listOf(4097 to 1, 1 to 4097, 4096 to 1025, 0 to 1)) {
      assertNull(mediaInfo("image.png", png(width, height)))
    }
    val jpeg = intArrayOf(255, 216, 255, 192, 0, 8, 8, 6, 224, 8, 120, 1, 255, 217).map { it.toByte() }.toByteArray()
    assertEquals(MediaInfo("image/jpeg", "image", 2168L * 1760), mediaInfo("fullsize/fruit_comp.jpg", jpeg))
  }
  @Test fun mediaParityBoundsRasterFontAndAudioHeaders() {
    val png = ByteArray(33); val b = ByteBuffer.wrap(png)
    png[0] = 137.toByte(); "PNG".toByteArray().copyInto(png, 1); byteArrayOf(13, 10, 26, 10).copyInto(png, 4); b.putInt(8, 13); "IHDR".toByteArray().copyInto(png, 12); b.putInt(16, 1); b.putInt(20, 1)
    assertEquals(MediaInfo("image/png", "image", 1), mediaInfo("img.png", png)); assertNull(mediaInfo("img.html", png)); b.putInt(16, 50000); assertNull(mediaInfo("img.png", png))
    val woff = ByteArray(48); val w = ByteBuffer.wrap(woff); "wOF2".toByteArray().copyInto(woff); w.putInt(8, 48); w.putShort(12, 1); w.putInt(16, 1024)
    assertEquals(1024L, mediaInfo("ipa.woff2", woff)?.fontBytes); w.putInt(16, 500 * 1024 * 1024); assertNull(mediaInfo("ipa.woff2", woff))
    val wav = ByteArray(44); "RIFF".toByteArray().copyInto(wav); "WAVE".toByteArray().copyInto(wav, 8)
    assertEquals(MediaInfo("audio/wav", "audio"), mediaInfo("voice.wav", wav)); assertNull(mediaInfo("voice.mp3", wav))
    assertEquals(MediaInfo("audio/wav", "audio"), mediaInfo("voice.spx", wav))
    assertEquals("audio/wav", runtimeMime("/voice.spx", emptySet()))
  }
}
