package expo.modules.localdictionaries

import android.app.Activity
import android.content.Intent
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class LocalDictionariesModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val executor = ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(8))
  private val store by lazy { DictionaryRuntime.store(requireNotNull(appContext.reactContext).applicationContext).also { it.onChange = { sendEvent("onCatalogChanged", mapOf("changed" to true)) } } }
  private val presentations by lazy { DictionaryRuntime.presentation(requireNotNull(appContext.reactContext).applicationContext) }
  private data class Picker(val request: JSONObject, val work: Work, val promise: Promise)
  private val picker = AtomicReference<Picker?>()
  override fun definition() = ModuleDefinition {
    Name("LocalDictionaries")
    Events("onCatalogChanged")
    Function("isAvailable") { BuildConfig.LINKED_DICTIONARIES_ENABLED }
    View(LocalDictionaryView::class) {
      Events("onDictionaryEvent")
      OnViewDestroys { view: LocalDictionaryView -> view.destroyPage() }
      Prop("page") { view: LocalDictionaryView, value: String? -> view.setPage(value) }
      Prop("scrollOffset") { view: LocalDictionaryView, value: Double? -> if (value != null) view.restoreScroll(value) }
    }
    AsyncFunction("request") { raw: String, promise: Promise ->
      try {
        val request = validateRequest(raw)
        val op = request.getString("operation")
        if (op != "catalog" && !BuildConfig.LINKED_DICTIONARIES_ENABLED) fail("unsupported")
        if (op == "cancel") {
          store.jobs[request.getString("requestId")]?.cancel()
          promise.resolve(JSONObject().put("status", "ok").put("data", JSONObject.NULL).toString())
        } else if (op == "retire") {
          store.cancelAll()
          submit(promise) { store.request(request, Work()) }
        } else if (op == "link" || op == "reconnect") {
          val work = admit(request.getString("requestId"))
          val active = Picker(request, work, promise)
          if (!picker.compareAndSet(null, active)) { store.finishWork(request.getString("requestId"), work); fail("limit-exceeded") }
          main.post {
            try {
              work.check()
              val activity = appContext.currentActivity ?: fail("permission-required")
              val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
              }
              activity.startActivityForResult(intent, PICKER_CODE)
            } catch (e: Exception) { picker.compareAndSet(active, null); store.finishWork(request.getString("requestId"), work); resolveError(promise, e) }
          }
        } else {
          // Revocation cannot wait behind a resource read holding the catalog lock.
          if (op == "resources-assign") store.cancelAll()
          val id = request.optString("requestId", token())
          val work = admit(id)
          submit(promise, id, work) { store.request(request, work) }
        }
      } catch (e: Exception) { resolveError(promise, e) }
    }
    OnActivityResult { _, result ->
      if (result.requestCode == PICKER_CODE) {
        val active = picker.getAndSet(null)
        if (active != null) {
          val id = active.request.getString("requestId")
          val uri = result.data?.data
          if (result.resultCode != Activity.RESULT_OK || uri == null) {
            store.finishWork(id, active.work); resolveError(active.promise, DictionaryFailure("cancelled"))
          } else submit(active.promise, id, active.work) {
            active.work.check()
            store.link(uri, result.data!!.flags, active.request.optString("folderId").takeIf { it.isNotEmpty() }, id, active.work)
            store.snapshot()
          }
        }
      }
    }
    OnActivityEntersBackground { presentations.setForeground(false) }
    OnActivityEntersForeground { presentations.setForeground(true) }
    OnDestroy {
      presentations.retire()
      store.cancelAll()
      picker.getAndSet(null)?.let { store.finishWork(it.request.getString("requestId"), it.work); resolveError(it.promise, DictionaryFailure("cancelled")) }
      store.onChange = null
      executor.shutdown() // queued/running jobs retire cooperatively, keep ownership until JNI returns
    }
  }
  private fun admit(id: String): Work {
    return store.admitWork(id)
  }
  private fun submit(promise: Promise, id: String? = null, work: Work = Work(), block: () -> JSONObject?) {
    try {
      executor.execute {
        val deadline = Runnable { work.cancel() }
        main.postDelayed(deadline, 300_000) // finite wall-clock watchdog; JNI/provider work cancels cooperatively
        try {
          work.check(); val result = block(); work.check()
          promise.resolve(JSONObject().put("status", "ok").put("data", result ?: JSONObject.NULL).toString())
        } catch (e: Exception) { if (id != null) store.terminal(id, work.cancelled.get()); resolveError(promise, e) }
        finally { main.removeCallbacks(deadline); if (id != null) store.finishWork(id, work) }
      }
    } catch (_: java.util.concurrent.RejectedExecutionException) { if (id != null) store.finishWork(id, work); resolveError(promise, DictionaryFailure("limit-exceeded")) }
  }
  private fun resolveError(promise: Promise, error: Exception) {
    val code = when (error) { is DictionaryFailure -> error.code; is SecurityException -> "permission-required"; else -> "read-failed" }
    promise.resolve(JSONObject().put("status", "error").put("code", code).toString())
  }
  companion object { private const val PICKER_CODE = 28361 }
}

/** Exact closed schema at the native boundary, not just TypeScript annotations. */
internal fun validateRequest(raw: String): JSONObject = try { validateRequestObject(raw) } catch (_: org.json.JSONException) { fail("invalid-request") }
private fun validateRequestObject(raw: String): JSONObject {
  if (raw.toByteArray().size > 4 * 1024 * 1024) fail("invalid-request")
  val r = JSONObject(raw)
  val fields = when (r.getString("operation")) {
    "catalog", "retire" -> emptySet()
    "link", "cancel" -> setOf("requestId")
    "refresh", "reconnect" -> setOf("folderId", "requestId")
    "unlink" -> setOf("folderId")
    "enabled" -> setOf("installationId", "enabled")
    "order" -> setOf("installationIds")
    "theme" -> setOf("installationId", "themeMode")
    "policy" -> setOf("policy")
    "rebuild" -> setOf("installationId", "requestId")
    "resources-list" -> setOf("installationId", "directory", "offset", "requestId")
    "resources-assign" -> setOf("installationId", "grantRevision", "assignments", "requestId")
    "lookup" -> setOf("installationId", "query", "offset", "requestId")
    "document" -> setOf("installationId", "revision", "documentId", "requestId")
    else -> fail("invalid-request")
  }
  if (r.keys().asSequence().toSet() != fields + "operation") fail("invalid-request")
  val id = Regex("^[a-zA-Z0-9_-]{1,100}$")
  for (field in fields) {
    if (field in setOf("installationId", "folderId", "requestId", "revision", "grantRevision", "documentId", "presentationId", "capability", "linkId") && (r.opt(field) !is String || !id.matches(r.getString(field)))) fail("invalid-request")
  }
  if (r.has("directory") && (r.opt("directory") !is String || !resourcePath(r.getString("directory"), true))) fail("invalid-request")
  if (r.has("assignments")) resourceAssignments(r.getJSONArray("assignments"))
  if (r.has("enabled") && r.opt("enabled") !is Boolean) fail("invalid-request")
  if (r.has("policy") && r.optString("policy") !in setOf("local-only", "selected-online")) fail("invalid-request")
  if (r.has("themeMode") && r.optString("themeMode") !in setOf("app", "dictionary")) fail("invalid-request")
  if (r.has("query")) { if (r.opt("query") !is String) fail("invalid-request"); val q = r.getString("query"); if (q.isBlank() || q.contains('\u0000') || q.toByteArray().size > 1024) fail("invalid-request") }
  if (r.has("offset") && (r.opt("offset") !is Number || r.getDouble("offset") != r.getInt("offset").toDouble() || r.getInt("offset") !in 0..1000000)) fail("invalid-request")
  if (r.has("installationIds")) {
    val a = r.getJSONArray("installationIds"); if ((0 until a.length()).any { a.opt(it) !is String }) fail("invalid-request"); val values = (0 until a.length()).map { a.getString(it) }
    if (a.length() > 32 || values.toSet().size != a.length() || values.any { !id.matches(it) }) fail("invalid-request")
  }
  return r
}
