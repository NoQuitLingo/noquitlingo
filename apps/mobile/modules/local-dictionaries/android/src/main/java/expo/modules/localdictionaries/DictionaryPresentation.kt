package expo.modules.localdictionaries

import android.content.Context
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import android.util.Base64
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference

internal object DictionaryRuntime {
  private var stored: DictionaryStore? = null
  private var presenter: DictionaryPresentation? = null
  @Synchronized fun store(context: Context) = stored ?: DictionaryStore(context.applicationContext).also { stored = it }
  @Synchronized fun presentation(context: Context) = presenter ?: DictionaryPresentation(context.applicationContext, store(context)).also { presenter = it }
}
internal class PresentationLease(val id: String, val capability: String, val installationId: String, val revision: String, val documentId: String) {
  val assetBase = "https://appassets.androidplatform.net/dictionary/$id/$capability/asset/"
  val url = assetBase.removeSuffix("asset/") + "document"
  @Volatile var page: String? = null
  @Volatile var prepared: JSONObject? = null
  @Volatile var view: WeakReference<LocalDictionaryView>? = null
  val admitted = mutableSetOf<String>()
  var bytes = 0L; var pixels = 0L; var fonts = 0L
  val session: JSONObject get() = JSONObject().put("presentationId", id).put("capability", capability).put("assetBase", assetBase)
}
internal class DictionaryPresentation(private val context: Context, private val store: DictionaryStore) {
  private data class State(val epoch: Long, val lease: PresentationLease?)
  private val state = AtomicReference(State(0, null))
  private val admission = PresentationAdmission()
  fun admissionTicket() = admission.ticket()
  fun setForeground(enabled: Boolean) { admission.foreground(enabled); if (!enabled) rotate() }
  private val works = ConcurrentHashMap.newKeySet<Work>()
  private val main = Handler(Looper.getMainLooper())
  private var player: MediaPlayer? = null
  private val delivery = PresentationDelivery<Work, PresentationLease> { a ->
    val observed = state.get()
    if (observed.lease === a && state.compareAndSet(observed, State(observed.epoch + 1, null))) {
      main.post { if (state.get().lease == null) stopAudio(); a.view?.get()?.retired(a.id) }
    }
  }
  fun finishDelivery(work: Work, delivered: Boolean) { delivery.finish(work, delivered) }
  private val bridge = runCatching { context.assets.open("linked-dictionaries/bridge.js").use { stream ->
    val bytes = stream.readBytes(); if (bytes.size > 8192) fail("limit-exceeded"); htmlScriptText(bytes.toString(Charsets.UTF_8))
  } }.getOrDefault("")
  private val hash = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(bridge.toByteArray()), Base64.NO_WRAP)
  init { store.retirePresentations = { retire() } }
  fun retire() { admission.retire(); rotate() }
  private fun rotate() {
    val previous = state.getAndUpdate { State(it.epoch + 1, null) }.lease
    works.forEach { it.cancel() }
    main.post { stopAudio(); previous?.view?.get()?.retired(previous.id) }
  }
  fun lease(id: String, capability: String): PresentationLease {
    val a = state.get().lease ?: fail("source-changed")
    if (a.id != id || !MessageDigest.isEqual(a.capability.toByteArray(), capability.toByteArray())) fail("source-changed")
    return a
  }
  private fun current(a: PresentationLease) { if (state.get().lease !== a) fail("source-changed") }
  private fun <T> track(work: Work, action: () -> T): T {
    works.add(work)
    val deadline = Runnable { work.cancel() }; main.postDelayed(deadline, 300_000)
    try { work.check(); val result = action(); work.check(); return result }
    catch (e: Exception) { finishDelivery(work, false); throw e }
    finally { main.removeCallbacks(deadline); works.remove(work) }
  }
  fun request(r: JSONObject, work: Work, ticket: Long): JSONObject? {
    admission.verify(ticket)
    if (!BuildConfig.LINKED_DICTIONARIES_ENABLED || bridge.isEmpty()) fail("unsupported")
    val op = r.getString("operation")
    if (op == "presentation-begin") {
      rotate(); val observed = state.get()
      return track(work) {
        store.authorizePresentation(r.getString("installationId"), r.getString("revision"), r.getString("documentId"), work)
        val capability = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) }, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val a = PresentationLease(token(), capability, r.getString("installationId"), r.getString("revision"), r.getString("documentId"))
        work.check(); admission.verify(ticket); if (!state.compareAndSet(observed, State(observed.epoch, a))) fail("cancelled")
        delivery.installed(work, a)
        a.session
      }
    }
    val a = lease(r.getString("presentationId"), r.getString("capability"))
    if (op == "presentation-close") { retire(); return null }
    return track(work) {
      admission.verify(ticket)
      val preserve = store.presentationTheme(a.installationId, a.revision)
      when (op) {
        "presentation-stylesheet" -> {
          val path = r.getString("path")
          try {
            val bytes = store.resource(a.installationId, a.revision, path, work); current(a)
            if (bytes.size > 256 * 1024) fail("limit-exceeded")
            val charset = if (bytes.size >= 2 && bytes[0] == (-1).toByte() && bytes[1] == (-2).toByte()) Charsets.UTF_16LE else if (bytes.size >= 2 && bytes[0] == (-2).toByte() && bytes[1] == (-1).toByte()) Charsets.UTF_16BE else Charsets.UTF_8
            val text = charset.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
            JSONObject().put("stylesheet", text)
          } catch (e: DictionaryFailure) { if (e.code == "resource-missing") JSONObject() else throw e }
        }
        "presentation-theme" -> {
          val css = themeCss(r.getJSONObject("theme"), preserve); current(a)
          main.post { if (state.get().lease === a) a.view?.get()?.updateTheme(css, preserve) }
          JSONObject().put("css", css).put("preserveColors", preserve)
        }
        "presentation-publish" -> {
          store.authorizePresentation(a.installationId, a.revision, a.documentId, work); current(a); work.check()
          synchronized(a) {
            if (a.prepared != null) fail("invalid-request")
            val prepared = r.getJSONObject("prepared"); validatePrepared(prepared)
            a.page = page(a, prepared, r.getJSONObject("theme"), preserve); a.prepared = prepared
          }
          current(a); JSONObject().put("url", a.url)
        }
        "presentation-action" -> {
          val links = a.prepared?.getJSONArray("links") ?: fail("invalid-request")
          val link = (0 until links.length()).map { links.getJSONObject(it) }.find { it.getString("id") == r.getString("linkId") } ?: fail("invalid-request")
          if (link.getString("kind") == "audio") {
            val (bytes, info) = resource(a, link.getString("assetId"), work)
            if (info.kind != "audio") fail("unsupported")
            main.post { if (state.get().lease === a) playAudio(a, bytes) }
          }
          current(a); JSONObject().put("link", link)
        }
        else -> fail("invalid-request")
      }
    }
  }
  fun document(a: PresentationLease): String {
    val id = token(); val work = store.admitWork(id)
    try { return track(work) { store.verifyPresentationSource(a.installationId, a.revision, work); current(a); a.page ?: fail("source-changed") } }
    finally { store.jobs.remove(id, work) }
  }
  fun loadAsset(a: PresentationLease, id: String): Pair<ByteArray, MediaInfo> {
    val requestId = token(); val work = store.admitWork(requestId)
    try { return track(work) { resource(a, id, work) } } finally { store.jobs.remove(requestId, work) }
  }
  private fun resource(a: PresentationLease, id: String, work: Work): Pair<ByteArray, MediaInfo> {
    current(a)
    val assets = a.prepared?.getJSONArray("assets") ?: fail("source-changed")
    val asset = (0 until assets.length()).map { assets.getJSONObject(it) }.find { it.getString("id") == id } ?: fail("resource-missing")
    val bytes = store.resource(a.installationId, a.revision, asset.getString("path"), work); current(a)
    val info = mediaInfo(asset.getString("path"), bytes) ?: fail("unsupported")
    synchronized(a) {
      if (id !in a.admitted) {
        if (a.bytes + bytes.size > 64L * 1024 * 1024 || a.pixels + info.pixels > 32L * 1024 * 1024 || a.fonts + info.fontBytes > 8L * 1024 * 1024) fail("limit-exceeded")
        a.bytes += bytes.size; a.pixels += info.pixels; a.fonts += info.fontBytes; a.admitted.add(id)
      }
    }
    return Pair(bytes, info)
  }
  fun bind(a: PresentationLease, view: LocalDictionaryView) {
    current(a)
    val previous = a.view?.get()
    a.view = WeakReference(view) // transfer ownership before old-view detach
    if (previous != null && previous !== view) previous.handedOff(a.id)
    current(a)
  }
  fun detach(id: String, view: LocalDictionaryView) { val a = state.get().lease; if (a?.id == id && a.view?.get() === view) retire() }
  fun event(a: PresentationLease, json: JSONObject) { main.post { if (state.get().lease === a) a.view?.get()?.dispatch(json.toString()) } }
  fun assetFailure(a: PresentationLease) { event(a, JSONObject().put("type", "asset-error").put("presentationId", a.id).put("capability", a.capability)) }
  private fun stopAudio() { val p = player; player = null; runCatching { p?.stop() }; runCatching { p?.release() } }
  private fun playAudio(a: PresentationLease, bytes: ByteArray) {
    stopAudio()
    val source = object : MediaDataSource() {
      private var content: ByteArray? = bytes
      @Synchronized override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        val data = content ?: return -1
        if (position < 0 || position >= data.size || offset < 0 || size < 0 || offset > buffer.size - size) return -1
        val count = minOf(size, data.size - position.toInt()); System.arraycopy(data, position.toInt(), buffer, offset, count); return count
      }
      @Synchronized override fun getSize(): Long = content?.size?.toLong() ?: 0
      @Synchronized override fun close() { content = null }
    }
    val p = MediaPlayer(); player = p
    p.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
    p.setOnPreparedListener { if (state.get().lease === a && player === p) p.start() else { p.release(); source.close() } }
    p.setOnCompletionListener { if (player === p) player = null; p.release(); source.close() }
    p.setOnErrorListener { _, _, _ -> if (player === p) player = null; p.release(); source.close(); event(a, JSONObject().put("type", "media-error").put("presentationId", a.id).put("capability", a.capability)); true }
    try { p.setDataSource(source); p.prepareAsync() } catch (_: Exception) { if (player === p) player = null; p.release(); source.close(); event(a, JSONObject().put("type", "media-error").put("presentationId", a.id).put("capability", a.capability)) }
  }
  private fun csp(a: PresentationLease) = "default-src 'none'; script-src 'sha256-$hash'; style-src 'unsafe-inline'; img-src ${a.assetBase}; font-src ${a.assetBase}; media-src ${a.assetBase}; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"
  private fun page(a: PresentationLease, p: JSONObject, theme: JSONObject, preserve: Boolean): String {
    fun attr(value: String) = value.replace("&", "&amp;").replace("\"", "&quot;").replace("<", "&lt;")
    fun css(value: String) = value.replace("<", "\\3c ")
    if (bridge.contains("</script", true)) fail("unsupported")
    val themed = "<style id=\"ld-theme\">${css(themeCss(theme, preserve))}</style>"
    val source = "<style>${css(p.getString("css"))}</style>"
    val loading = "<style>html[data-ld-pending] body{opacity:0!important;pointer-events:none!important}</style>"
    return "<!doctype html><html lang=\"en-US\" dir=\"ltr\" data-ld-pending><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"${attr(csp(a))}\"><meta name=\"referrer\" content=\"no-referrer\">${if (preserve) themed + source else source + themed}$loading<script data-presentation=\"${a.id}\" data-capability=\"${a.capability}\" data-assets=\"${a.assetBase}\">$bridge</script></head><body>${p.getString("html")}</body></html>"
  }
}
