package expo.modules.localdictionaries

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.system.Os
import android.system.OsConstants
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

// Mirrors the shared catalog quotas and native persistent-index ceiling (disk, not RAM).
private const val MAX_SOURCE_INDEX_BYTES = 512L * 1024 * 1024
private const val MAX_TOTAL_INDEX_BYTES = 2L * 1024 * 1024 * 1024

internal class DictionaryFailure(val code: String) : Exception(code)
internal fun fail(code: String): Nothing = throw DictionaryFailure(code)
internal fun token() = UUID.randomUUID().toString()
internal fun dictionaryTitle(info: JSONObject, fallback: String) =
  ((info.opt("title") as? String)?.takeIf { it.isNotBlank() } ?: fallback).take(256)
internal fun digest(value: String) = dictionaryHex(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))
internal class Work(val cancelled: AtomicBoolean = AtomicBoolean(false), @Volatile var nativeId: Long = 0, val cancellationSignal: CancellationSignal = CancellationSignal(), val releaseReservation: () -> Unit = {}) {
  fun check() { if (cancelled.get()) fail("cancelled") }
  fun cancel() { cancelled.set(true); cancellationSignal.cancel(); if (nativeId != 0L) NativeReader.cancel(nativeId) }
}

/** Host-private catalog and locators. All heavy methods run off the UI thread.
 * Foreground catalog access is serialized. One device-owned background index
 * builder releases the catalog lock during JNI, so settings and ready sources
 * remain usable. Cancellation bypasses locks and fences publication. */
internal class DictionaryStore(private val context: Context) {
  private val area = File(context.noBackupFilesDir, "linked-dictionaries").apply { mkdirs() }
  private val catalogFile = AtomicFile(File(area, "catalog.json"))
  private var catalog = JSONObject().put("version", 1).put("folders", JSONArray()).put("sources", JSONArray())
  private val references = linkedMapOf<String, JSONObject>()
  private val resourceCache = DictionaryReadCache()
  val jobs = ConcurrentHashMap<String, Work>()
  private val workBudget = DictionaryWorkBudget()
  var onChange: (() -> Unit)? = null
  var retirePresentations: (() -> Unit)? = null
  private var operation: JSONObject? = null
  private var initialized = false
  private var restoreError = false
  private var durableCatalog = catalog.toString()
  private data class Preparation(val source: JSONObject, val work: Work, val recover: Boolean = false)
  private val preparations = ConcurrentHashMap<String, Preparation>()
  // One automatic repair per failure episode. Only a successful original read
  // rearms it; catalog notifications or a broken file must not create a loop.
  private val recoveryAttempts = mutableSetOf<String>()
  // At most one entry per bounded catalog source is queued. Preparation belongs
  // to the device profile, not to the lifetime of the Settings screen/account.
  private val preparationExecutor = Executors.newSingleThreadExecutor()
  private val preparationDeadline = Handler(Looper.getMainLooper())

  private fun ownedIndex(id: String, path: String): File {
    if (!Regex("^[a-zA-Z0-9_-]{1,100}$").matches(id)) fail("invalid-request")
    val root = File(area, "indexes/$id").canonicalFile
    if (!root.path.startsWith(File(area, "indexes").canonicalPath + File.separator)) fail("invalid-request")
    val file = File(path).canonicalFile
    if (file.parentFile != root || !Regex("^[a-zA-Z0-9_-]+[.]index$").matches(file.name)) fail("invalid-request")
    return file
  }
  private fun validateStoredCatalog(value: JSONObject) {
    if (value.getInt("version") != 1) fail("invalid-request")
    val folders = arrayRows(value.getJSONArray("folders")); val sources = arrayRows(value.getJSONArray("sources"))
    if (folders.size > 8 || sources.size > 32) fail("limit-exceeded")
    val ids = Regex("^[a-zA-Z0-9_-]{1,100}$")
    if (folders.map { it.getString("folderId") }.toSet().size != folders.size || sources.map { it.getString("installationId") }.toSet().size != sources.size) fail("invalid-request")
    for (f in folders) {
      val tree = Uri.parse(f.getString("tree"))
      if (!ids.matches(f.getString("folderId")) || tree.scheme != "content" || tree.authority != "com.android.externalstorage.documents" || !DocumentsContract.isTreeUri(tree)) fail("invalid-request")
      if (f.getString("label").length > 256) fail("invalid-request")
    }
    var total = 0L
    for (s in sources) {
      if (!ids.matches(s.getString("installationId")) || !ids.matches(s.getString("revision")) || s.getInt("order") !in 0..31 || s.opt("enabled") !is Boolean || s.getString("title").length > 256 || s.getString("themeMode") !in setOf("app", "dictionary")) fail("invalid-request")
      val f = folders.find { it.getString("folderId") == s.getString("folderId") } ?: fail("invalid-request")
      s.optJSONObject("resourceGrant")?.let { grant ->
        if (!ids.matches(grant.getString("revision")) || (grant.has("automatic") && grant.opt("automatic") !is Boolean)) fail("invalid-request")
        grant.put("assignments", resourceAssignments(grant.getJSONArray("assignments")))
      }
      if (s.getJSONArray("mdds").length() > 32 || s.getJSONArray("companions").length() > 10000 || s.getJSONArray("stylesheets").length() > 1 || s.getJSONArray("warnings").length() > 32) fail("limit-exceeded")
      for (r in records(s)) {
        val logical = r.getString("relativePath")
        if (logical.isEmpty() || logical.length > 4096 || logical.contains('\\') || logical.contains(':') || logical.contains('\u0000') || logical.split('/').any { it.isEmpty() || it == "." || it == ".." }) fail("invalid-request")
        if (r.getString("size").toLongOrNull()?.let { it >= 0L } != true || r.getString("identity").length != 64 || r.getString("uri") != DocumentsContract.buildDocumentUriUsingTree(Uri.parse(f.getString("tree")), r.getString("documentId")).toString()) fail("invalid-request")
      }
      val indexBytes = s.getString("indexBytes").toLongOrNull() ?: fail("invalid-request")
      if (indexBytes !in 0..MAX_SOURCE_INDEX_BYTES) fail("limit-exceeded")
      total += indexBytes; if (total > MAX_TOTAL_INDEX_BYTES) fail("limit-exceeded")
      if (s.has("index")) {
        val file = ownedIndex(s.getString("installationId"), s.getString("index"))
        if (!file.isFile || file.length() != indexBytes) { s.remove("index"); s.put("indexBytes", "0") }
      } else if (indexBytes != 0L) fail("invalid-request")
    }
  }
  private fun cleanDerivedFiles() {
    val root = File(area, "indexes").canonicalFile
    val active = rows("sources").filter { it.has("index") }.map { ownedIndex(it.getString("installationId"), it.getString("index")).path }.toSet()
    root.listFiles()?.filter { it.isDirectory && it.canonicalFile.parentFile == root && Regex("^[a-zA-Z0-9_-]{1,100}$").matches(it.name) }?.forEach { directory ->
      if (preparations.containsKey(directory.name)) return@forEach
      directory.listFiles()?.filter { it.canonicalFile.parentFile == directory.canonicalFile }?.forEach {
        if (it.name.startsWith("mdict-stage-") && it.isDirectory) it.deleteRecursively()
        else if (it.isFile && it.name.endsWith(".index") && it.canonicalPath !in active) it.delete()
      }
    }
  }

  @Synchronized fun restore() {
    if (initialized) return
    initialized = true
    if (catalogFile.baseFile.exists()) {
      try {
        if (catalogFile.baseFile.length() > 2 * 1024 * 1024) fail("limit-exceeded")
        val restored = JSONObject(catalogFile.openRead().use { it.readBytes().toString(Charsets.UTF_8) })
        validateStoredCatalog(restored)
        // Decode the owned schema only, just as the Codable host does. Unknown
        // metadata cannot invalidate or override durable per-source choices.
        catalog = JSONObject().put("version", 1).put("folders", restored.getJSONArray("folders")).put("sources", restored.getJSONArray("sources"))
        durableCatalog = catalog.toString()
      } catch (_: Exception) { restoreError = true; return }
    }
    for (folder in rows("folders")) {
      val uri = Uri.parse(folder.getString("tree"))
      folder.put("status", if (context.contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }) "ready" else "permission-required")
    }
    for (source in rows("sources")) {
      try { checkIdentity(source) } catch (_: Exception) { }
    }
    // Only the app-owned, validated derived namespace is eligible for cleanup.
    cleanDerivedFiles()
    rows("sources").forEach { if (it.optString("status") == "preparing") it.put("status", "ready") }
    if (schedulePreparations()) persist()
  }
  private fun rows(key: String): List<JSONObject> = catalog.getJSONArray(key).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
  private fun folder(id: String) = rows("folders").find { it.getString("folderId") == id } ?: fail("invalid-request")
  private fun source(id: String) = rows("sources").find { it.getString("installationId") == id } ?: fail("missing")
  private fun records(source: JSONObject): List<JSONObject> = listOf(source.getJSONObject("mdx")) + arrayRows(source.getJSONArray("mdds")) + arrayRows(source.getJSONArray("companions"))
  private fun arrayRows(a: JSONArray) = (0 until a.length()).map { a.getJSONObject(it) }
  private fun emit() { runCatching { onChange?.invoke() } }
  private fun retire() { references.clear(); resourceCache.clear(); runCatching { retirePresentations?.invoke() } }
  private fun persist() {
    var stream: java.io.FileOutputStream? = null
    try {
      val serialized = catalog.toString(); val bytes = serialized.toByteArray()
      if (bytes.size > 2 * 1024 * 1024) fail("limit-exceeded")
      stream = catalogFile.startWrite(); stream.write(bytes); catalogFile.finishWrite(stream)
      durableCatalog = serialized
    } catch (e: Exception) {
      if (stream != null) catalogFile.failWrite(stream)
      catalog = JSONObject(durableCatalog); retire(); emit(); throw e
    }
    emit()
  }
  @Synchronized fun snapshot(): JSONObject {
    restore()
    if (restoreError) fail("read-failed")
    if (schedulePreparations()) persist()
    val folders = JSONArray()
    rows("folders").forEach { f -> folders.put(JSONObject().apply { listOf("folderId", "label", "status", "lastScan").forEach { key -> if (f.has(key)) put(key, f.get(key)) } }) }
    val sources = JSONArray()
    rows("sources").sortedBy { it.getInt("order") }.forEach { s -> sources.put(JSONObject().apply {
      listOf("installationId", "folderId", "title", "enabled", "order", "revision", "status", "warnings", "code", "contentBytes", "indexBytes", "themeMode").forEach { key -> if (s.has(key)) put(key, s.get(key)) }
      put("resourcesConfigured", s.has("resourceGrant")); put("resourceGrantRevision", s.optJSONObject("resourceGrant")?.getString("revision") ?: "unconfigured")
    }) }
    return JSONObject().put("supported", BuildConfig.LINKED_DICTIONARIES_ENABLED).put("qualified", false)
      .put("folders", folders).put("sources", sources).put("operation", operation)
  }
  /** Called with the catalog lock. No definition/media extraction, only the
   * native source-bound key index. Recoverable errors get one automatic repair. */
  private fun schedulePreparations(): Boolean {
    if (!BuildConfig.LINKED_DICTIONARIES_ENABLED) return false
    var scheduled = false
    for (s in rows("sources").sortedBy { it.getInt("order") }) {
      val id = s.getString("installationId")
      if (preparations.containsKey(id)) continue
      val mode = dictionaryPreparationMode(s, id in recoveryAttempts) ?: continue
      val recover = mode == DictionaryPreparationMode.RECOVER
      val preparation = Preparation(s, Work(), recover)
      if (preparations.putIfAbsent(id, preparation) != null) continue
      if (recover) recoveryAttempts.add(id)
      s.put("status", "preparing").remove("code"); scheduled = true
      preparationExecutor.execute { prepareIndex(id, preparation) }
    }
    if (scheduled) emit()
    return scheduled
  }
  private fun prepareIndex(id: String, preparation: Preparation) {
    val s = preparation.source; val work = preparation.work
    var destination: File? = null
    var publicationAttempted = false
    val timedOut = AtomicBoolean(false)
    val deadline = Runnable { timedOut.set(true); work.cancel() }
    try {
      val input = synchronized(this) {
        work.check()
        if (rows("sources").none { it === s } || !s.getBoolean("enabled")) fail("cancelled")
        if (preparation.recover) revalidateSource(s, work) else checkIdentity(s)
        val indexRoot = File(area, "indexes/$id").apply { mkdirs() }
        destination = File(indexRoot, token() + ".index")
        Pair(JSONObject(s.getJSONObject("mdx").toString()), s.getString("revision"))
      }
      preparationDeadline.postDelayed(deadline, 300_000)
      // Native I/O intentionally runs without the catalog/UI lock.
      val report = native(input.first, JSONObject().put("operation", "build-index").put("destination", destination!!.absolutePath), work).first
      synchronized(this) {
        work.check()
        if (rows("sources").none { it === s } || !s.getBoolean("enabled")) fail("cancelled")
        checkIdentity(s); work.check()
        if (s.getString("revision") != input.second) fail("source-changed")
        val total = rows("sources").sumOf { it.getString("indexBytes").toLong() } - s.getString("indexBytes").toLong() + report.getLong("bytes")
        if (total > MAX_TOTAL_INDEX_BYTES) fail("limit-exceeded")
        s.put("index", destination!!.absolutePath).put("indexBytes", report.getLong("bytes").toString()).put("status", "ready").remove("code")
        publicationAttempted = true
        persist()
        destination = null // now owned by the durable catalog
      }
    } catch (e: Exception) {
      synchronized(this) {
        if (publicationAttempted) rows("sources").find { it.getString("installationId") == id && !it.has("index") }?.put("status", "error")?.put("code", "read-failed")
        if (rows("sources").any { it === s }) {
          if (work.cancelled.get() && !timedOut.get()) { if (s.optString("status") == "preparing") s.put("status", "ready") }
          // A timed-out file needs an explicit retry, not an endless auto-build loop.
          else s.put("status", if (!timedOut.get() && e is DictionaryFailure && e.code == "unsupported") "unsupported" else "error").put("code", if (timedOut.get()) "read-failed" else if (e is DictionaryFailure) e.code else "read-failed")
          runCatching { persist() }
        }
      }
    } finally {
      preparationDeadline.removeCallbacks(deadline)
      destination?.delete()
      synchronized(this) {
        preparations.remove(id, preparation)
        // Replaced/cancelled generations and a newly observed recoverable
        // failure may need preparation. The per-source repair budget is finite.
        if (schedulePreparations()) runCatching { persist() }
        runCatching { cleanDerivedFiles() }
      }
    }
  }
  /** Revalidate the existing read-only locator, not a wider folder grant.
   * Refresh used to be the only way to replace stale MDX metadata; source retry
   * failed against that same stale baseline before it could rebuild anything. */
  private fun revalidateSource(s: JSONObject, work: Work) {
    var info: JSONObject? = null
    val saved = s.getJSONObject("mdx")
    val checked = revalidateDictionaryFile(saved, { identity(it) }, {
      info = native(it, JSONObject().put("operation", "check"), work).first
    })
    work.check()
    if (checked.getString("identity") != saved.getString("identity")) {
      s.put("mdx", checked).put("revision", digest(s.getString("revision") + token()))
        .put("indexBytes", "0").remove("index")
      s.put("contentBytes", (listOf(checked) + arrayRows(s.getJSONArray("mdds"))).sumOf { it.getString("size").toLong() }.toString())
      retire()
    }
    s.put("title", dictionaryTitle(requireNotNull(info), s.getString("title")))
    checkIdentity(s); work.check()
  }
  private fun open(record: JSONObject, work: Work? = null): ParcelFileDescriptor {
    val uri = Uri.parse(record.getString("uri"))
    if (uri.scheme != "content" || uri.authority != "com.android.externalstorage.documents") fail("unsupported")
    val fd = context.contentResolver.openFileDescriptor(uri, "r", work?.cancellationSignal) ?: fail("missing")
    try {
      val stat = Os.fstat(fd.fileDescriptor)
      if (!OsConstants.S_ISREG(stat.st_mode) || stat.st_size < 0L || fd.statSize != stat.st_size) fail("unsupported")
      Os.lseek(fd.fileDescriptor, 0, OsConstants.SEEK_CUR) // probe only, preserves shared cursor
      return fd
    } catch (e: Exception) { fd.close(); throw e }
  }
  private fun identity(record: JSONObject): String {
    open(record).use { fd ->
      val before = Os.fstat(fd.fileDescriptor)
      record.put("size", before.st_size.toString())
      val buffer = ByteArray(minOf(8192L, before.st_size).toInt())
      val first = minOf(4096, buffer.size)
      var n = 0
      while (n < first) { val count = Os.pread(fd.fileDescriptor, buffer, n, first - n, n.toLong()); if (count <= 0) fail("read-failed"); n += count }
      n = first
      while (n < buffer.size) { val count = Os.pread(fd.fileDescriptor, buffer, n, buffer.size - n, before.st_size - (buffer.size - n)); if (count <= 0) fail("read-failed"); n += count }
      val after = Os.fstat(fd.fileDescriptor)
      if (before.st_size != after.st_size || before.st_mtime != after.st_mtime) fail("source-changed")
      val bytes = dictionaryHex(MessageDigest.getInstance("SHA-256").digest(buffer))
      return digest("${record.getString("documentId")}:${before.st_dev}:${before.st_ino}:${before.st_size}:${before.st_mtime}:$bytes")
    }
  }
  // Each read verifies the MDX and the exact resources it consumes before and
  // after I/O. Full validation belongs to scan/enable/rebuild, not every lookup
  // (which must not reopen thousands of unrelated companions).
  private fun checkIdentity(source: JSONObject, accessedResources: Set<String>? = null) {
    try {
      if (folder(source.getString("folderId")).getString("status") != "ready") fail("permission-required")
      val mdx = source.getJSONObject("mdx")
      if (identity(mdx) != mdx.getString("identity")) fail("source-changed")
      var changed = false
      for (key in listOf("mdds", "companions")) {
        val next = JSONArray()
        for (record in arrayRows(source.getJSONArray(key))) {
          if (accessedResources != null && record.getString("relativePath") !in accessedResources) { next.put(record); continue }
          try {
            val observed = identity(record)
            if (observed != record.getString("identity")) { record.put("identity", observed); changed = true }
            next.put(record)
          } catch (_: Exception) {
            changed = true
            val warnings = source.getJSONArray("warnings")
            if ((0 until warnings.length()).none { warnings.getString(it) == "media-unavailable" }) warnings.put("media-unavailable")
          }
        }
        source.put(key, next)
      }
      if (changed) { source.put("revision", digest(source.getString("revision") + token())); retire(); emit() }
    } catch (e: Exception) {
      val code = when (e) { is DictionaryFailure -> e.code; is SecurityException -> "permission-required"; is java.io.FileNotFoundException -> "missing"; else -> "read-failed" }
      source.put("status", if (code == "missing" || code == "permission-required") code else "error").put("code", code).put("revision", digest(source.getString("revision") + token()))
      retire(); emit(); fail(code)
    }
  }
  private fun native(record: JSONObject, command: JSONObject, work: Work): Pair<JSONObject, ByteArray?> {
    work.check()
    val id = NativeReader.begin(); if (id == 0L) fail("limit-exceeded")
    work.nativeId = id
    try {
      work.check()
      return open(record, work).use { fd ->
        val result = NativeReader.run(id, fd.fd, command.toString())
        work.check()
        val response = JSONObject(result[0] as String)
        if (response.getString("status") != "ok") fail(response.optString("code", "read-failed"))
        Pair(response.getJSONObject("data"), result[1] as? ByteArray)
      }
    } finally { work.nativeId = 0; NativeReader.finish(id) }
  }
  @Synchronized fun link(uri: Uri, flags: Int, reconnect: String?, requestId: String, work: Work) {
    restore(); if (restoreError) fail("read-failed")
    if (uri.scheme != "content" || uri.authority != "com.android.externalstorage.documents" || !DocumentsContract.isTreeUri(uri)) fail("unsupported")
    val read = flags and Intent.FLAG_GRANT_READ_URI_PERMISSION
    if (read == 0 || flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION == 0) fail("permission-required")
    val previous = reconnect?.let { folder(it).getString("tree") }
    var f = reconnect?.let { folder(it) } ?: rows("folders").find { it.getString("tree") == uri.toString() }
    if (f == null && rows("folders").size >= 8) fail("limit-exceeded")
    val hadReadGrant = context.contentResolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }
    context.contentResolver.takePersistableUriPermission(uri, read) // offered READ only, never WRITE
    try {
      work.check()
      if (f == null) { f = JSONObject().put("folderId", token()); catalog.getJSONArray("folders").put(f) }
      f!!.put("tree", uri.toString()).put("label", DocumentsContract.getTreeDocumentId(uri).substringAfterLast('/').substringAfterLast(':').take(256)).put("status", "ready")
      retire(); persist()
    } catch (e: Exception) {
      if (!hadReadGrant && rows("folders").none { it.getString("tree") == uri.toString() }) {
        runCatching { context.contentResolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
      }
      throw e
    }
    if (previous != null && previous != uri.toString() && rows("folders").none { it.getString("tree") == previous }) {
      try { context.contentResolver.releasePersistableUriPermission(Uri.parse(previous), Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) { }
    }
    scan(requireNotNull(f), requestId, work)
  }
  private fun resourceChildren(f: JSONObject, parentId: String, directory: String, work: Work): List<JSONObject> {
    val tree = Uri.parse(f.getString("tree")); val result = mutableListOf<JSONObject>()
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
    context.contentResolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_FLAGS, DocumentsContract.Document.COLUMN_SIZE), null, null, null, work.cancellationSignal)?.use { cursor ->
      var count = 0
      while (cursor.moveToNext()) {
        work.check(); if (++count > 20000) fail("limit-exceeded")
        val name = cursor.getString(1) ?: continue
        val path = if (directory.isEmpty()) name else "$directory/$name"
        if (name.contains('/') || !resourcePath(path) || cursor.getInt(3) and DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT != 0) continue
        val id = cursor.getString(0)
        result.add(JSONObject().put("fileId", digest("${tree.authority}:$id")).put("documentId", id).put("relativePath", path)
          .put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString()).put("size", cursor.getLong(4).toString())
          .put("kind", if (cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) "directory" else "file"))
      }
    } ?: fail("permission-required")
    return result
  }
  private fun resolveResource(f: JSONObject, path: String, work: Work): JSONObject {
    if (!resourcePath(path, true)) fail("invalid-request")
    val tree = Uri.parse(f.getString("tree"))
    var current = JSONObject().put("documentId", DocumentsContract.getTreeDocumentId(tree)).put("relativePath", "").put("kind", "directory")
    if (path.isEmpty()) return current
    val parts = path.split('/'); if (parts.size > 9) fail("limit-exceeded")
    for (part in parts) {
      if (current.getString("kind") != "directory") fail("resource-missing")
      val relative = current.getString("relativePath").let { if (it.isEmpty()) part else "$it/$part" }
      val matches = resourceChildren(f, current.getString("documentId"), current.getString("relativePath"), work).filter { it.getString("relativePath") == relative }
      if (matches.size > 1) fail("ambiguous-resource")
      current = matches.singleOrNull() ?: fail("resource-missing")
    }
    return current
  }
  private fun resourceConfiguration(r: JSONObject, work: Work): JSONObject {
    val s = source(r.getString("installationId")); val f = folder(s.getString("folderId")); val directory = r.getString("directory")
    val parent = resolveResource(f, directory, work); if (parent.getString("kind") != "directory") fail("invalid-request")
    val entries = resourceChildren(f, parent.getString("documentId"), directory, work).sortedWith(compareBy<JSONObject> { it.getString("kind") }.thenBy { it.getString("relativePath") })
    val offset = r.getInt("offset"); val grant = s.optJSONObject("resourceGrant")
    return JSONObject().put("installationId", s.getString("installationId")).put("directory", directory)
      .put("grantRevision", grant?.getString("revision") ?: "unconfigured").put("assignments", grant?.getJSONArray("assignments") ?: JSONArray())
      .put("entries", JSONArray(entries.drop(offset).take(128).map { JSONObject().put("kind", it.getString("kind")).put("path", it.getString("relativePath")) }))
      .apply { if (offset + 128 < entries.size) put("nextOffset", offset + 128) }
  }
  private fun assignResources(r: JSONObject, work: Work) {
    val s = source(r.getString("installationId")); val old = s.optJSONObject("resourceGrant")
    if ((old?.getString("revision") ?: "unconfigured") != r.getString("grantRevision")) fail("source-changed")
    val assignments = resourceAssignments(r.getJSONArray("assignments"))
    if (old != null && !old.optBoolean("automatic") && assignments.toString() == old.getJSONArray("assignments").toString()) return
    val f = folder(s.getString("folderId"))
    for (a in arrayRows(assignments)) {
      val record = resolveResource(f, a.getString("path"), work)
      if (record.getString("kind") != a.getString("kind")) fail("invalid-request")
    }
    checkIdentity(s); work.check()
    val grant = JSONObject().put("revision", token()).put("assignments", assignments)
    s.put("resourceGrant", grant).put("revision", digest(s.getString("revision") + grant.getString("revision")))
    retire(); persist()
    // Setup changes are rare. Reuse bounded discovery instead of a second index.
    // Its MDX identity check preserves valid reader indexes across grant changes.
    scan(f, r.getString("requestId"), work)
  }
  private fun scan(f: JSONObject, requestId: String, work: Work) {
    operation = JSONObject().put("requestId", requestId).put("folderId", f.getString("folderId")).put("phase", "scanning").put("partial", false); emit()
    val tree = Uri.parse(f.getString("tree"))
    val found = mutableListOf<JSONObject>(); val completed = mutableSetOf<String>(); val seen = mutableSetOf<String>(); val visited = mutableSetOf<String>()
    var count = 0; var partial = false
    fun visit(documentId: String, relative: String, depth: Int) {
      work.check()
      if (depth > 8 || !visited.add(documentId)) { partial = true; return }
      val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, documentId)
      var healthy = true
      try {
        context.contentResolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_FLAGS, DocumentsContract.Document.COLUMN_SIZE), null, null, null, work.cancellationSignal)?.use { cursor ->
          while (cursor.moveToNext()) {
            work.check()
            if (++count > 20000 || found.size >= 10000) { partial = true; healthy = false; break }
            val id = cursor.getString(0); val name = cursor.getString(1) ?: ""
            if (name.isEmpty() || name.length > 255 || name.contains('/') || name.contains('\\') || name.contains('\u0000') || name == "." || name == "..") { partial = true; healthy = false; continue }
            val path = if (relative.isEmpty()) name else "$relative/$name"
            if (cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) visit(id, path, depth + 1)
            else {
              seen.add(path)
              if (!Regex("\\.(mdx|mdd|css|js|ini|json|txt|xml|svg|png|jpe?g|gif|webp|woff2?|ttf|otf|mp3|wav|ogg|m4a)$", RegexOption.IGNORE_CASE).containsMatchIn(name) && rows("sources").none { it.getString("folderId") == f.getString("folderId") && resourceAssigned(it.optJSONObject("resourceGrant"), path) }) continue
              if (cursor.getInt(3) and DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT != 0) { partial = true; healthy = false; continue }
              val record = JSONObject().put("fileId", digest("${tree.authority}:$id")).put("documentId", id).put("relativePath", path)
                .put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString()).put("size", cursor.getLong(4).toString())
              try { record.put("identity", identity(record)); found.add(record) } catch (_: Exception) { work.check(); partial = true; healthy = false }
            }
          }
        } ?: run { healthy = false; partial = true }
      } catch (e: Exception) { work.check(); healthy = false; partial = true }
      if (healthy) completed.add(relative)
    }
    visit(DocumentsContract.getTreeDocumentId(tree), "", 0)
    work.check()
    operation?.put("phase", "checking"); emit()
    val mdxs = found.filter { it.getString("relativePath").endsWith(".mdx", true) }.sortedBy { it.getString("relativePath") }
    if (mdxs.size > 32) fail("limit-exceeded")
    val replacements = mutableListOf<JSONObject>()
    fun parent(path: String) = path.substringBeforeLast('/', "")
    fun stem(path: String) = path.substringAfterLast('/').dropLast(4)
    for (mdx in mdxs) {
      work.check()
      val path = mdx.getString("relativePath"); val root = parent(path); val name = stem(path)
      val old = rows("sources").find { it.getString("folderId") == f.getString("folderId") && (it.getJSONObject("mdx").getString("fileId") == mdx.getString("fileId") || it.getJSONObject("mdx").getString("relativePath") == path) }
      if (old == null && rows("sources").any { it.getJSONObject("mdx").getString("fileId") == mdx.getString("fileId") }) continue
      val warnings = JSONArray()
      val grant = resourceGrantForScan(old?.optJSONObject("resourceGrant"), path, seen, !partial)
      val archives = found.filter { val p = it.getString("relativePath"); p.endsWith(".mdd", true) && resourceAssigned(grant, p) }.sortedBy { it.getString("relativePath") }
      if (archives.size > 32) fail("limit-exceeded")
      if (grant == null) warnings.put("media-unavailable")
      val companions = found.filter { val p = it.getString("relativePath"); !p.endsWith(".mdx", true) && !p.endsWith(".mdd", true) && resourceAssigned(grant, p) }
      val css = companions.filter { parent(it.getString("relativePath")) == root && it.getString("relativePath").endsWith(".css", true) }
      val exact = css.filter { stem(it.getString("relativePath")).equals(name, true) }
      val styles = if (exact.size == 1) exact else if (css.size == 1) css else emptyList()
      if (css.size > 1 && exact.size != 1) warnings.put("ambiguous-stylesheets")
      val mdds = archives
      val revision = digest((grant?.getString("revision") ?: "unconfigured") + (listOf(mdx) + mdds + companions).joinToString("|") { it.getString("relativePath") + ":" + it.getString("identity") })
      val s = JSONObject().put("installationId", old?.getString("installationId") ?: token()).put("folderId", f.getString("folderId"))
        .put("title", name.take(256)).put("enabled", old?.optBoolean("enabled", false) ?: false).put("order", old?.getInt("order") ?: rows("sources").size + replacements.size)
        .put("revision", revision).put("status", "ready").put("warnings", warnings).put("themeMode", old?.optString("themeMode", "app") ?: "app")
        .put("contentBytes", (listOf(mdx) + mdds).sumOf { it.getString("size").toLong() }.toString()).put("indexBytes", "0")
        .put("mdx", mdx).put("mdds", JSONArray(mdds)).put("companions", JSONArray(companions)).put("resourceRoot", root).put("stylesheets", JSONArray(styles.map { it.getString("relativePath").substringAfterLast('/') }))
      if (grant != null) s.put("resourceGrant", grant)
      if (old?.getJSONObject("mdx")?.getString("identity") == mdx.getString("identity") && old.has("index")) s.put("index", old.getString("index")).put("indexBytes", old.getString("indexBytes"))
      try { val info = native(mdx, JSONObject().put("operation", "check"), work).first; s.put("title", dictionaryTitle(info, name)) }
      catch (e: Exception) { work.check(); s.put("status", if (e is DictionaryFailure && e.code == "unsupported") "unsupported" else "error").put("code", if (e is DictionaryFailure) e.code else "read-failed") }
      replacements.add(s)
    }
    work.check()
    val kept = rows("sources").filter { s -> replacements.none { it.getString("installationId") == s.getString("installationId") } }.toMutableList()
    for (s in kept.filter { it.getString("folderId") == f.getString("folderId") }) {
      val path = s.getJSONObject("mdx").getString("relativePath")
      if (!seen.contains(path) && completed.contains(parent(path))) s.put("status", "missing").put("revision", digest(s.getString("revision") + "missing"))
    }
    if (kept.size + replacements.size > 32) fail("limit-exceeded")
    val ordered = (kept + replacements).sortedBy { it.getInt("order") }
    ordered.forEachIndexed { index, s -> s.put("order", index) }
    preparations.values.filter { it.source.getString("folderId") == f.getString("folderId") }.forEach { it.work.cancel() }
    retire(); catalog.put("sources", JSONArray(ordered)); f.put("status", "ready")
    if (!partial) f.put("lastScan", System.currentTimeMillis())
    operation?.put("phase", "complete")?.put("partial", partial); schedulePreparations(); persist(); cleanDerivedFiles()
  }
  fun request(r: JSONObject, work: Work): JSONObject? =
    if (r.getString("operation") in setOf("lookup", "document")) read(r, work) else requestSerialized(r, work)

  /** Capture/reconcile metadata under the lock; independent JNI reads run in
   * parallel. Never publish a disabled, replaced or changed source generation. */
  fun read(r: JSONObject, work: Work): JSONObject {
    val op = r.getString("operation")
    if (op !in setOf("lookup", "document")) fail("invalid-request")
    val captured = synchronized(this) {
      restore(); if (restoreError) fail("read-failed"); work.check()
        val s = source(r.getString("installationId")); if (!s.getBoolean("enabled")) fail("unsupported")
        checkIdentity(s, emptySet()); val revision = s.getString("revision")
        if (s.getString("status") != "ready") fail(s.optString("code", "unsupported"))
        val command = JSONObject().put("operation", op).put("index", s.opt("index"))
        if (op == "lookup") command.put("query", r.getString("query")).put("offset", r.getInt("offset"))
        else {
          val ref = references[r.getString("documentId")] ?: fail("source-changed")
          if (ref.getString("installationId") != s.getString("installationId") || ref.getString("revision") != revision || r.getString("revision") != revision) fail("source-changed")
          command.put("ordinal", ref.getString("ordinal"))
        }

      ReadSnapshot(s, revision, JSONObject(s.getJSONObject("mdx").toString()), command)
    }
    val result = try { native(captured.mdx, captured.command, work).first }
    catch (error: DictionaryFailure) {
      synchronized(this) {
        if (recoverableDictionaryFailure(error.code, !captured.command.isNull("index")) && rows("sources").any { it === captured.source } && captured.source.getString("revision") == captured.revision) {
          captured.source.put("status", "error").put("code", error.code)
          retire(); emit()
        }
      }
      throw error
    }
    return synchronized(this) {
      work.check()
      val s = source(r.getString("installationId")); val revision = captured.revision
      if (s !== captured.source || !s.getBoolean("enabled") || s.getString("status") != "ready" || s.getString("revision") != revision) fail("source-changed")
        checkIdentity(s, emptySet()); work.check(); if (revision != s.getString("revision")) fail("source-changed")
        recoveryAttempts.remove(s.getString("installationId"))
        if (op == "document") return@synchronized JSONObject().put("installationId", s.getString("installationId")).put("revision", revision).put("documentId", r.getString("documentId")).put("headword", result.getString("headword")).put("text", result.getString("text")).put("stylesheets", JSONArray(s.getJSONArray("stylesheets").toString()))
        val response = JSONObject().put("source", JSONObject().put("origin", "device").put("installationId", s.getString("installationId"))).put("revision", revision).put("status", result.getString("status"))
        if (result.getString("status") == "found") {
          val documents = JSONArray()
          for (d in arrayRows(result.getJSONArray("documents"))) {
            while (references.size >= 128) references.remove(references.keys.first())
            val id = token(); references[id] = JSONObject().put("installationId", s.getString("installationId")).put("revision", revision).put("ordinal", d.getString("ordinal"))
            documents.put(JSONObject().put("documentId", id).put("headword", d.getString("headword")))
          }
          response.put("body", JSONObject().put("kind", "html").put("documents", documents).put("total", result.getInt("total")).apply { if (!result.isNull("next_offset")) put("nextOffset", result.getInt("next_offset")) })
        }
        response
    }
  }
  private data class ReadSnapshot(val source: JSONObject, val revision: String, val mdx: JSONObject, val command: JSONObject)

  @Synchronized private fun requestSerialized(r: JSONObject, work: Work): JSONObject? {
    restore(); if (restoreError) fail("read-failed"); work.check()
    val op = r.getString("operation")
    when (op) {
      "catalog" -> return snapshot()
      "resources-list" -> return resourceConfiguration(r, work)
      "resources-assign" -> assignResources(r, work)
      "refresh" -> scan(folder(r.getString("folderId")), r.getString("requestId"), work)
      "unlink" -> {
        val f = folder(r.getString("folderId")); val tree = f.getString("tree")
        val removed = rows("sources").filter { it.getString("folderId") == f.getString("folderId") }
        removed.forEach { preparations[it.getString("installationId")]?.work?.cancel(); recoveryAttempts.remove(it.getString("installationId")) }
        catalog.put("sources", JSONArray(rows("sources").filter { it !in removed })).put("folders", JSONArray(rows("folders").filter { it !== f }))
        retire(); persist()
        if (rows("folders").none { it.getString("tree") == tree }) {
          try { context.contentResolver.releasePersistableUriPermission(Uri.parse(tree), Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) { }
        }
        cleanDerivedFiles()
      }
      "order" -> {
        val ids = r.getJSONArray("installationIds"); if (ids.length() != rows("sources").size) fail("invalid-request")
        for (i in 0 until ids.length()) source(ids.getString(i)).put("order", i)
        persist()
      }
      "theme" -> { source(r.getString("installationId")).put("themeMode", r.getString("themeMode")); persist() }
      "enabled" -> {
        val s = source(r.getString("installationId")); s.put("enabled", r.getBoolean("enabled")); retire()
        if (s.getBoolean("enabled")) {
          try { checkIdentity(s); if (s.optString("status") != "unsupported") s.put("status", "ready"); schedulePreparations() }
          catch (e: Exception) { work.check(); s.put("status", "error").put("code", if (e is DictionaryFailure) e.code else "read-failed") }
        } else {
          preparations[s.getString("installationId")]?.work?.cancel()
          if (s.optString("status") == "preparing") s.put("status", "ready")
        }
        persist()
      }
      "rebuild" -> {
        val s = source(r.getString("installationId")); preparations[s.getString("installationId")]?.work?.cancel(); revalidateSource(s, work); val revision = s.getString("revision")
        val indexRoot = File(area, "indexes/${s.getString("installationId")}").apply { mkdirs() }
        val destination = File(indexRoot, token() + ".index")
        operation = JSONObject().put("requestId", r.getString("requestId")).put("phase", "preparing").put("partial", false); emit()
        try {
          val report = native(s.getJSONObject("mdx"), JSONObject().put("operation", "build-index").put("destination", destination.absolutePath), work).first
          checkIdentity(s); work.check(); if (revision != s.getString("revision")) fail("source-changed")
          val total = rows("sources").sumOf { it.getString("indexBytes").toLong() } - s.getString("indexBytes").toLong() + report.getLong("bytes")
          if (total > MAX_TOTAL_INDEX_BYTES) fail("limit-exceeded")
          s.put("index", destination.absolutePath).put("indexBytes", report.getLong("bytes").toString()).put("status", "ready").remove("code"); persist()
          cleanDerivedFiles()
          operation?.put("phase", "complete"); emit()
        } catch (e: Exception) { destination.delete(); throw e }
      }
      "retire" -> { retire(); return null }
      else -> fail("invalid-request")
    }
    return snapshot()
  }
  /** Native presentation-only resource access. No filesystem/URI read operation
   * crosses the Expo JS or WebView bridge. All logical paths are scoped. */
  @Synchronized fun resource(installationId: String, revision: String, logical: String, work: Work, relativeToFolder: Boolean = false): ByteArray {
    if (logical.isEmpty() || logical.length > 1024 || logical.contains('\u0000') || logical.contains(':') || logical.startsWith('/') || logical.contains('\\') || logical.split('/').any { it.isEmpty() || it == "." || it == ".." }) fail("invalid-request")
    val s = source(installationId); if (!s.getBoolean("enabled") || s.getString("revision") != revision) fail("source-changed")
    val root = s.getString("resourceRoot")
    val relative = if (relativeToFolder || root.isEmpty()) logical else "$root/$logical"
    val archivePath = if (root.isEmpty()) relative else relative.removePrefix("$root/")
    val grant = s.optJSONObject("resourceGrant")
    var companion = arrayRows(s.getJSONArray("companions")).filter { it.getString("relativePath") == relative && resourceAssigned(grant, relative) }
    if (companion.isEmpty() && resourceAssigned(grant, relative)) {
      try {
        val record = resolveResource(folder(s.getString("folderId")), relative, work)
        if (record.getString("kind") != "file") fail("resource-missing")
        if (s.getJSONArray("companions").length() >= 10000) fail("limit-exceeded")
        record.put("identity", identity(record)); s.getJSONArray("companions").put(record)
        resourceCache.clear() // A previously missing future child may now exist.
        companion = listOf(record)
      } catch (error: DictionaryFailure) { if (error.code != "resource-missing") throw error }
    }
    if (companion.size > 1) fail("ambiguous-resource")
    val archives = arrayRows(s.getJSONArray("mdds")).filter { resourceAssigned(grant, it.getString("relativePath")) }
    val accessed = (companion.ifEmpty { archives }).map { it.getString("relativePath") }.toSet()
    checkIdentity(s, accessed); work.check(); if (s.getString("revision") != revision) fail("source-changed")
    val cacheKey = "$installationId:$revision:$relative"
    resourceCache.get(cacheKey)?.let { return it }
    if (resourceCache.isMissing(cacheKey)) fail("resource-missing")
    var bytes: ByteArray? = null
    if (companion.size == 1) {
      open(companion.single(), work).use { fd ->
        val max = if (logical.endsWith(".css", true)) 256 * 1024 else 8 * 1024 * 1024
        if (fd.statSize > max) fail("limit-exceeded")
        bytes = ByteArray(fd.statSize.toInt()); var position = 0
        while (position < bytes!!.size) { work.check(); val n = Os.pread(fd.fileDescriptor, bytes!!, position, bytes!!.size - position, position.toLong()); if (n <= 0) fail("read-failed"); position += n }
      }
    } else for (archive in archives) {
      try { val next = native(archive, JSONObject().put("operation", "resource").put("path", archivePath), work).second
        if (bytes != null && next != null) fail("ambiguous-resource"); if (next != null) bytes = next
      } catch (e: DictionaryFailure) { if (e.code != "resource-missing") throw e }
    }
    checkIdentity(s, accessed); work.check(); if (s.getString("revision") != revision) fail("source-changed")
    resourceCache.put(cacheKey, bytes)
    return bytes ?: fail("resource-missing")
  }
  @Synchronized fun verifyPresentationSource(installationId: String, revision: String, work: Work) {
    restore(); work.check()
    val s = source(installationId)
    if (!s.getBoolean("enabled") || s.getString("status") != "ready" || s.getString("revision") != revision) fail("source-changed")
    checkIdentity(s, emptySet()); work.check(); if (s.getString("revision") != revision) fail("source-changed")
  }
  @Synchronized fun presentationDirectory(installationId: String, revision: String): String {
    val s = source(installationId)
    if (!s.getBoolean("enabled") || s.getString("revision") != revision) fail("source-changed")
    return s.getString("resourceRoot")
  }
  @Synchronized fun presentationTheme(installationId: String, revision: String): Boolean {
    val s = source(installationId)
    if (!s.getBoolean("enabled") || s.getString("status") != "ready" || s.getString("revision") != revision) fail("source-changed")
    return s.getString("themeMode") == "dictionary"
  }
  fun admitWork(id: String): Work = synchronized(jobs) {
    if (jobs.containsKey(id)) fail("invalid-request")
    // Reserve bounded output plus an owned response copy before queuing work.
    val release = workBudget.reserve(16L * 1024 * 1024)
    try { Work(releaseReservation = release).also { jobs[id] = it } }
    catch (error: Exception) { release(); throw error }
  }
  fun finishWork(id: String, work: Work) { if (jobs.remove(id, work)) work.releaseReservation() }
  @Synchronized fun terminal(requestId: String, cancelled: Boolean) { operation?.takeIf { it.optString("requestId") == requestId }?.put("phase", if (cancelled) "cancelled" else "failed"); emit() }
  fun cancelAll() { jobs.values.forEach { it.cancel() }; retirePresentations?.invoke() }
}
