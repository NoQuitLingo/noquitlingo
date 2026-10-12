package expo.modules.localdictionaries

import android.content.Context
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.net.URI
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference

internal object DictionaryRuntime {
  private var stored: DictionaryStore? = null
  private var presenter: DictionaryPresentation? = null
  @Synchronized fun store(context: Context) = stored ?: DictionaryStore(context.applicationContext).also { stored = it }
  @Synchronized fun presentation(context: Context) = presenter ?: DictionaryPresentation(store(context)).also { presenter = it }
}
internal class DictionaryPage(val spec: JSONObject, view: LocalDictionaryView) {
  val id = spec.getString("pageId")
  val installationId = spec.getString("installationId")
  val revision = spec.getString("revision")
  val documentId = spec.getString("documentId")
  // Fresh origins have no credentials/storage from previous pages or app views.
  val origin = "https://${token()}.dictionary.invalid"
  val actionPrefix = "/_action_${token()}/"
  val view = WeakReference(view)
  var root = ""
  var url = ""
  var preserve = false
  @Volatile var document: RuntimeDocument? = null
  val works = ConcurrentHashMap.newKeySet<Work>()
  val assets = mutableSetOf<String>()
  var bytes = 0L; var pixels = 0L; var fonts = 0L
}
/** One ordinary WebView page, with the existing read-only resource authority.
 * No custom Android process, remote surface, publisher bridge or HTML snapshot. */
internal class DictionaryPresentation(private val store: DictionaryStore) {
  private val active = AtomicReference<DictionaryPage?>(null)
  private val admission = PresentationAdmission()
  private val main = Handler(Looper.getMainLooper())
  // Visible document/audio work never queues behind every source lookup.
  private val executor = ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(4))
  private var player: MediaPlayer? = null
  init { store.retirePresentations = { retire() } }
  fun setForeground(enabled: Boolean) { admission.foreground(enabled); if (!enabled) retire() }
  fun current(page: DictionaryPage) { if (active.get() !== page) fail("cancelled") }
  fun retire() {
    admission.retire()
    active.getAndSet(null)?.let { page ->
      page.works.forEach { it.cancel() }
      main.post { if (active.get() == null) stopAudio(); page.view.get()?.retired(page) }
    }
  }
  fun close(page: DictionaryPage) {
    if (active.compareAndSet(page, null)) {
      page.works.forEach { it.cancel() }
      stopAudio()
    }
  }
  fun open(spec: JSONObject, view: LocalDictionaryView): DictionaryPage {
    if (!BuildConfig.LINKED_DICTIONARIES_ENABLED) fail("unsupported")
    val ticket = admission.ticket()
    admission.verify(ticket)
    val page = DictionaryPage(spec, view)
    active.getAndSet(page)?.let { old -> old.works.forEach { it.cancel() }; old.view.get()?.retired(old) }
    stopAudio()
    submit(page) { work ->
      val r = JSONObject().put("operation", "document").put("installationId", page.installationId).put("revision", page.revision).put("documentId", page.documentId)
      val document = store.read(r, work)
      page.root = store.presentationDirectory(page.installationId, page.revision)
      page.url = page.origin + "/" + (if (page.root.isEmpty()) "" else page.root.split('/').joinToString("/") { android.net.Uri.encode(it) } + "/") + "_entry.html"
      page.preserve = store.presentationTheme(page.installationId, page.revision)
      page.document = runtimeDocument(document.getString("text"), document.getJSONArray("stylesheets").let { paths -> (0 until paths.length()).map { paths.getString(it) } }, page.url, page.actionPrefix, spec.getJSONObject("theme"), page.preserve)
      admission.verify(ticket); current(page); work.check()
      main.post { if (active.get() === page) view.loaded(page) }
    }
    return page
  }
  private fun admit(page: DictionaryPage): Pair<String, Work> {
    current(page)
    val id = token(); val work = store.admitWork(id)
    page.works.add(work)
    return id to work
  }
  private fun <T> run(page: DictionaryPage, owned: Pair<String, Work>, action: (Work) -> T): T {
    val (id, work) = owned
    val deadline = Runnable { work.cancel() }; main.postDelayed(deadline, 300_000)
    try { current(page); work.check(); val value = action(work); work.check(); current(page); return value }
    finally { main.removeCallbacks(deadline); page.works.remove(work); store.finishWork(id, work) }
  }
  private fun <T> track(page: DictionaryPage, action: (Work) -> T): T = run(page, admit(page), action)
  private fun submit(page: DictionaryPage, failureEvent: String = "error", action: (Work) -> Unit) {
    // Reserve before queuing. Retirement cancels delivery but running/queued
    // jobs retain their reservation until their actual completion.
    val owned = try { admit(page) } catch (e: Exception) {
      event(page, failureEvent, "code", if (e is DictionaryFailure) e.code else "read-failed"); return
    }
    try { executor.execute {
      try { run(page, owned, action) }
      catch (e: Exception) { event(page, failureEvent, "code", if (e is DictionaryFailure) e.code else "read-failed") }
    } } catch (_: java.util.concurrent.RejectedExecutionException) {
      page.works.remove(owned.second); store.finishWork(owned.first, owned.second)
      event(page, failureEvent, "code", "limit-exceeded")
    }
  }
  fun document(page: DictionaryPage): String = track(page) { work ->
    store.verifyPresentationSource(page.installationId, page.revision, work)
    page.document?.html ?: fail("cancelled")
  }
  fun resource(page: DictionaryPage, path: String): ByteArray = track(page) { work -> resource(page, path, work) }
  private fun resource(page: DictionaryPage, path: String, work: Work): ByteArray {
    current(page)
    val logical = path.removePrefix("/")
    if (!canonicalPath(logical)) fail("resource-missing")
    val original = store.resource(page.installationId, page.revision, logical, work, relativeToFolder = true)
    val bytes = if (logical.endsWith(".spx", ignoreCase = true)) decodeSpeex(original, work) else original
    current(page)
    val info = mediaInfo(logical, bytes)
    if (info == null && Regex("\\.(png|jpe?g|gif|webp|woff2?|ttf|otf|wav|mp3|ogg|m4a|spx)$", RegexOption.IGNORE_CASE).containsMatchIn(logical)) fail("unsupported")
    synchronized(page) {
      if (logical !in page.assets) {
        if (page.assets.size >= 128 || page.bytes + bytes.size > 64L * 1024 * 1024 || page.pixels + (info?.pixels ?: 0) > 32L * 1024 * 1024 || page.fonts + (info?.fontBytes ?: 0) > 8L * 1024 * 1024) fail("limit-exceeded")
        page.assets.add(logical); page.bytes += bytes.size; page.pixels += info?.pixels ?: 0; page.fonts += info?.fontBytes ?: 0
      }
    }
    return bytes
  }
  private fun decodeSpeex(bytes: ByteArray, work: Work): ByteArray {
    work.check()
    val id = NativeReader.begin(); if (id == 0L) fail("limit-exceeded")
    work.nativeId = id
    try {
      work.check()
      val result = NativeReader.decodeSpeex(id, bytes)
      work.check()
      val status = JSONObject(result[0] as String)
      if (status.getString("status") != "ok") fail(status.getString("code"))
      return result[1] as? ByteArray ?: fail("read-failed")
    } finally { work.nativeId = 0; NativeReader.finish(id) }
  }
  // Missing/unsupported pronunciation is optional media, not a failed document.
  fun sound(page: DictionaryPage, path: String) = submit(page, "asset-error") { work ->
    val uri = URI(page.url).resolve(path.replace('\\', '/'))
    if (uri.scheme != "https" || uri.host != URI(page.origin).host) fail("resource-missing")
    val bytes = resource(page, uri.path, work)
    if (mediaInfo(uri.path, bytes)?.kind != "audio") fail("unsupported")
    main.post { if (active.get() === page) playAudio(page, bytes) }
  }
  fun event(page: DictionaryPage, type: String, key: String? = null, value: Any? = null) {
    val json = JSONObject().put("pageId", page.id).put("type", type)
    if (key != null) json.put(key, value)
    main.post { if (active.get() === page) page.view.get()?.dispatch(json.toString()) }
  }
  private fun stopAudio() { val p = player; player = null; runCatching { p?.stop() }; runCatching { p?.release() } }
  private fun playAudio(page: DictionaryPage, bytes: ByteArray) {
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
    p.setOnPreparedListener { if (active.get() === page && player === p) p.start() else { p.release(); source.close() } }
    p.setOnCompletionListener { if (player === p) player = null; p.release(); source.close() }
    p.setOnErrorListener { _, _, _ -> if (player === p) player = null; p.release(); source.close(); event(page, "asset-error"); true }
    try { p.setDataSource(source); p.prepareAsync() } catch (_: Exception) { if (player === p) player = null; p.release(); source.close(); event(page, "asset-error") }
  }
}
