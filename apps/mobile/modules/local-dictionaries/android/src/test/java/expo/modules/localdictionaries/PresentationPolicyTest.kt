package expo.modules.localdictionaries

import org.junit.Test
import org.junit.Assert.*
import org.json.JSONObject
import java.nio.ByteBuffer

class PresentationPolicyTest {
  private val cap = "x".repeat(43)
  private fun theme() = JSONObject().put("background", "#fff").put("foreground", "#111").put("link", "#222").put("border", "#333").put("fontFamily", "Arial, sans-serif").put("fontSize", 16).put("lineHeight", 1.5).put("colorScheme", "light")
  private fun bad(action: () -> Unit) { try { action(); fail("test-expected-rejection") } catch (e: DictionaryFailure) { assertNotEquals("test-expected-rejection", e.code) } }
  @Test fun trustedScriptTextMatchesHtmlNewlinePreprocessing() {
    val expected = "first\nsecond\nthird\n"
    assertEquals(expected, htmlScriptText("first\r\nsecond\rthird\n"))
    assertEquals(expected, htmlScriptText(expected))
  }
  @Test fun presentationSchemasAreClosedAndDoNotOfferFileOrBinaryReads() {
    validateRequest(JSONObject().put("operation", "presentation-theme").put("presentationId", "presentation").put("capability", cap).put("theme", theme()).toString())
    for (path in listOf("../private.css", "file:///private.css", "image.png", "x\u0000.css")) bad { validateRequest(JSONObject().put("operation", "presentation-stylesheet").put("presentationId", "presentation").put("capability", cap).put("path", path).put("requestId", "request").toString()) }
    bad { validateTheme(theme().put("background", "red;}</style>")) }
    bad { validateTheme(theme().put("url", "https://remote.test")) }
    val prepared = JSONObject("""{"version":"linked-html-2","html":"<p>US</p>","css":"","assets":[],"links":[],"warnings":[]} """)
    validatePrepared(prepared)
    bad { validatePrepared(JSONObject(prepared.toString()).put("version", "linked-html-1")) }
    bad { validatePrepared(JSONObject(prepared.toString()).put("path", "/private")) }
    bad { validatePrepared(JSONObject(prepared.toString()).put("assets", org.json.JSONArray("""[{"id":"a0","path":"../private.png"}]"""))) }
  }
  @Test fun appPaletteSelectsSourceColorFallbacksWithoutResettingIconFonts() {
    val app = themeCss(theme(), false)
    assertTrue(app.contains("--ld-source-foreground:var(--ld-fg)"))
    assertTrue(app.contains("--ld-source-background:transparent"))
    assertTrue(app.contains("a{--ld-source-foreground:var(--ld-link)"))
    assertFalse(app.contains("*{"))
    assertFalse(themeCss(theme(), true).contains("--ld-source-"))
  }
  @Test fun bridgeChecksIdentityCapabilityExactFieldsAndBounds() {
    val message = JSONObject().put("type", "action").put("presentationId", "presentation").put("capability", cap).put("value", "l0")
    assertNotNull(viewerEvent(message.toString(), "presentation", cap))
    assertNull(viewerEvent(JSONObject(message.toString()).put("capability", "other").toString(), "presentation", cap))
    assertNull(viewerEvent(JSONObject(message.toString()).put("extra", true).toString(), "presentation", cap))
    assertNull(viewerEvent(JSONObject(message.toString()).put("value", "file:///private").toString(), "presentation", cap))
    assertNull(viewerEvent(JSONObject(message.toString()).put("type", "scroll").put("value", -1).toString(), "presentation", cap))
  }
  @Test fun logicalPathsAreDecodedNamesNotMachineUris() {
    assertTrue(canonicalPath("a#b.png")); assertTrue(canonicalPath("a%20b.png")); assertFalse(canonicalPath("../private")); assertFalse(canonicalPath("C:/private")); assertFalse(canonicalPath("/private"))
    assertTrue(externalUrl("https://example.org/article")); assertFalse(externalUrl("intent://bad")); assertFalse(externalUrl("https://user:secret@example.org/"))
  }
  @Test fun mediaParityBoundsRasterFontAndAudioHeaders() {
    val png = ByteArray(33); val b = ByteBuffer.wrap(png)
    png[0] = 137.toByte(); "PNG".toByteArray().copyInto(png, 1); byteArrayOf(13, 10, 26, 10).copyInto(png, 4); b.putInt(8, 13); "IHDR".toByteArray().copyInto(png, 12); b.putInt(16, 1); b.putInt(20, 1)
    assertEquals(MediaInfo("image/png", "image", 1), mediaInfo("img.png", png)); assertNull(mediaInfo("img.html", png)); b.putInt(16, 50000); assertNull(mediaInfo("img.png", png))
    val woff = ByteArray(48); val w = ByteBuffer.wrap(woff); "wOF2".toByteArray().copyInto(woff); w.putInt(8, 48); w.putShort(12, 1); w.putInt(16, 1024)
    assertEquals(1024L, mediaInfo("ipa.woff2", woff)?.fontBytes); w.putInt(16, 500 * 1024 * 1024); assertNull(mediaInfo("ipa.woff2", woff))
    val wav = ByteArray(44); "RIFF".toByteArray().copyInto(wav); "WAVE".toByteArray().copyInto(wav, 8)
    assertEquals(MediaInfo("audio/wav", "audio"), mediaInfo("voice.wav", wav)); assertNull(mediaInfo("voice.mp3", wav))
  }
}
