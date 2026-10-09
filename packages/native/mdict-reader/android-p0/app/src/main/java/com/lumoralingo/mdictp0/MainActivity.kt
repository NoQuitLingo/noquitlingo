package com.lumoralingo.mdictp0

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.view.View
import android.widget.*
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/** Isolated P0 harness. Raw publisher HTML is never executed or inserted in a WebView. */
class MainActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val prefs by lazy { getSharedPreferences("p0-grant", MODE_PRIVATE) }
    private lateinit var status: TextView
    private lateinit var query: EditText
    private lateinit var imagePath: EditText
    private lateinit var audioPath: EditText
    private lateinit var image: ImageView
    private lateinit var runButton: Button
    private var tree: Uri? = null
    private var files: Map<String, Uri> = emptyMap()
    private var activeJob = 0L
    private var cancelledJob = 0L
    private var player: MediaPlayer? = null
    private var bitmap: Bitmap? = null
    private var audioFile: File? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(20, 44, 20, 20)
        }
        val scroll = ScrollView(this).apply { addView(layout) }
        setContentView(scroll)
        layout.addView(TextView(this).apply { text = "Linked dictionaries · P0"; textSize = 24f })
        layout.addView(button("Link local folder") { pickFolder() })
        query = field(layout, "Original-case query", "apple")
        imagePath = field(layout, "MDD image key (optional)", "")
        audioPath = field(layout, "MDD audio key (optional)", "")
        runButton = button("Read originals (cold + repeat)") { runProof() }
        layout.addView(runButton)
        layout.addView(button("Cancel") { cancelProof() })
        layout.addView(button("Play local audio") { playAudio() })
        layout.addView(button("Test non-seekable pipe") { testPipe() })
        image = ImageView(this).apply { adjustViewBounds = true; maxHeight = 420 }
        layout.addView(image)
        status = TextView(this).apply { text = "Choose a local dictionary folder. No files are copied."; setTextIsSelectable(true) }
        layout.addView(status)
        prefs.getString("tree", null)?.let {
            val restored = Uri.parse(it)
            if (contentResolver.persistedUriPermissions.any { p -> p.uri == restored && p.isReadPermission }) {
                tree = restored
                listFiles(restored, true)
            } else status.text = "Permission required: reconnect the folder."
        }
    }

    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label
        setOnClickListener { action() }
    }
    private fun field(layout: LinearLayout, hint: String, initial: String) = EditText(this).apply {
        this.hint = hint
        setText(initial)
        setSingleLine(true)
        filters = arrayOf(android.text.InputFilter.LengthFilter(1024))
        layout.addView(this)
    }

    private fun pickFolder() {
        if (activeJob != 0L) return
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            // Never request or retain WRITE; no path guessing/copy picker.
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
            putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Download"))
        }
        startActivityForResult(intent, 7)
    }

    @Deprecated("Activity result is sufficient for the isolated no-Expo P0 harness")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 7 || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        if (uri.authority != "com.android.externalstorage.documents") {
            status.text = "Unsupported provider: choose a folder containing local files."
            return
        }
        val offeredRead = data.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION
        if (offeredRead == 0 || data.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION == 0) {
            status.text = "Provider did not offer a persistent read grant."
            return
        }
        try {
            contentResolver.takePersistableUriPermission(uri, offeredRead)
            val previous = tree
            tree = uri
            prefs.edit().putString("tree", uri.toString()).apply()
            if (previous != null && previous != uri) {
                contentResolver.releasePersistableUriPermission(previous, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            clearMedia()
            listFiles(uri, false)
        } catch (_: Exception) { status.text = "Permission required: choose the local folder again." }
    }

    private fun listFiles(uri: Uri, restored: Boolean) {
        status.text = "Checking persisted read-only tree grant…"
        worker.execute {
            try {
                val children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri))
                val result = linkedMapOf<String, Uri>()
                contentResolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE), null, null, null)?.use { cursor ->
                    var childrenSeen = 0
                    while (cursor.moveToNext()) {
                        check(++childrenSeen <= 128) { "P0 folder limit: select the dictionary's own folder." }
                        if (cursor.getString(2) != DocumentsContract.Document.MIME_TYPE_DIR) {
                            val name = cursor.getString(1)
                            check(!result.containsKey(name)) { "Ambiguous companion name." }
                            result[name] = DocumentsContract.buildDocumentUriUsingTree(uri, cursor.getString(0))
                        }
                    }
                } ?: error("Provider unavailable.")
                runOnUiThread {
                    if (!isDestroyed && tree == uri) {
                        files = result
                        status.text = (if (restored) "RESTORED persisted read-only grant.\n" else "LINKED persisted read-only grant.\n") +
                            "Original files: " + result.keys.joinToString(", ") + "\nP0 tests one MDX/MDD pair, not a production catalog."
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { if (!isDestroyed) { files = emptyMap(); status.text = e.message ?: "Folder unavailable." } }
            }
        }
    }

    private fun openReadOnly(uri: Uri): ParcelFileDescriptor {
        val fd = contentResolver.openFileDescriptor(uri, "r") ?: error("Descriptor unavailable.")
        try {
            check(fd.statSize > 0) { "This location does not support direct dictionary access. Choose local files." }
            return fd
        } catch (e: Exception) { fd.close(); throw e }
    }

    private fun runProof() {
        if (activeJob != 0L) return
        val mdxs = files.keys.filter { it.endsWith(".mdx", true) }
        if (mdxs.size != 1) { status.text = "P0 expects exactly one MDX directly in the selected folder."; return }
        val mdxName = mdxs.single()
        val snapshot = files.toMap()
        val mddName = mdxName.dropLast(4) + ".mdd"
        val cssName = snapshot.keys.filter { it.endsWith(".css", true) }.sorted().firstOrNull()
        val word = query.text.toString()
        val imageKey = imagePath.text.toString()
        val audioKey = audioPath.text.toString()
        clearMedia()
        val id = try { NativeReader.begin() } catch (e: Exception) {
            status.text = e.message ?: "Previous native worker is still retiring. Try again."
            return
        }
        activeJob = id
        cancelledJob = 0L
        runButton.isEnabled = false
        status.text = "Reading read-only content:// descriptors in the native worker…"
        worker.execute {
            var result: Array<Any?>? = null
            var failure: String? = null
            try {
                openReadOnly(snapshot.getValue(mdxName)).use { mdx ->
                    android.system.Os.lseek(mdx.fileDescriptor, 7L, android.system.OsConstants.SEEK_SET)
                    snapshot.entries.firstOrNull { it.key.equals(mddName, true) }?.value?.let(::openReadOnly).use { mdd ->
                        mdd?.let { android.system.Os.lseek(it.fileDescriptor, 7L, android.system.OsConstants.SEEK_SET) }
                        cssName?.let { openReadOnly(snapshot.getValue(it)) }.use { css ->
                            result = NativeReader.run(id, mdx.fd, mdd?.fd ?: -1, css?.fd ?: -1, word, imageKey, audioKey)
                            val mdxOffset = android.system.Os.lseek(mdx.fileDescriptor, 0L, android.system.OsConstants.SEEK_CUR)
                            val mddOffset = mdd?.let { android.system.Os.lseek(it.fileDescriptor, 0L, android.system.OsConstants.SEEK_CUR) }
                            check(mdxOffset == 7L && (mddOffset == null || mddOffset == 7L)) { "Descriptor shared offset changed." }
                            android.system.Os.fstat(mdx.fileDescriptor)
                            mdd?.let { android.system.Os.fstat(it.fileDescriptor) }
                            val response = JSONObject(result!![0] as String)
                            response.put("descriptor_checks", JSONObject().put("mdx_offset", mdxOffset.toString())
                                .put("mdd_offset", mddOffset?.toString()).put("originals_still_open", true))
                            result!![0] = response.toString()
                        }
                    }
                }
            } catch (e: Exception) { failure = e.message ?: "Proof failed." }
            finally { NativeReader.finish(id) }
            val output = result
            runOnUiThread {
                if (isDestroyed || activeJob != id) return@runOnUiThread
                activeJob = 0L
                runButton.isEnabled = true
                if (failure != null || output == null) { status.text = failure; return@runOnUiThread }
                var report = JSONObject(output[0] as String)
                val cancelled = cancelledJob == id
                if (cancelled && report.optString("code") != "cancelled") {
                    // A cancellation after native completion still fences publication.
                    report = JSONObject().put("status", "error").put("code", "cancelled")
                        .put("boundary", "publication").put("native_completed", true)
                        .put("descriptor_checks", report.optJSONObject("descriptor_checks"))
                }
                // Persist only a bounded diagnostic, never a cache used to answer lookups.
                report.optJSONArray("queries")?.let { queries ->
                    for (i in 0 until queries.length()) {
                        queries.getJSONObject(i).optJSONObject("document")?.let { document ->
                            val text = document.optString("text")
                            document.put("text_bytes", text.toByteArray(Charsets.UTF_8).size)
                            document.put("text", text.take(1500))
                        }
                    }
                }
                val diagnostic = report.toString(2)
                File(filesDir, "last-report.json").writeText(diagnostic)
                status.text = diagnostic
                if (cancelled) return@runOnUiThread
                (output[1] as? ByteArray)?.let {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(it, 0, it.size, bounds)
                    if (bounds.outWidth in 1..4096 && bounds.outHeight in 1..4096 &&
                        bounds.outWidth.toLong() * bounds.outHeight <= 4_000_000) {
                        bitmap = BitmapFactory.decodeByteArray(it, 0, it.size)
                        image.setImageBitmap(bitmap)
                    } else status.append("\nImage decode dimensions exceed P0 budget.")
                }
                (output[2] as? ByteArray)?.let {
                    // One bounded individual audio file; never extract the archive.
                    audioFile = File(cacheDir, "proof-audio.mp3").also { file -> file.writeBytes(it) }
                }
            }
        }
    }

    private fun cancelProof() {
        val id = activeJob
        if (id != 0L) {
            cancelledJob = id
            NativeReader.cancel(id)
            status.text = "Cancellation requested; waits at most for the current bounded codec/sort."
        }
        clearMedia()
    }

    private fun testPipe() {
        if (activeJob != 0L) return
        val pipe = ParcelFileDescriptor.createPipe()
        try {
            status.text = NativeReader.probePipe(pipe[0].fd)
            File(filesDir, "pipe-report.txt").writeText(status.text.toString())
        }
        finally { pipe.forEach { it.close() } }
    }

    private fun playAudio() {
        val file = audioFile ?: run { status.append("\nNo local audio selected."); return }
        player?.release()
        player = MediaPlayer().apply {
            setDataSource(file.absolutePath)
            setOnCompletionListener { p -> p.release(); if (player === p) player = null }
            setOnErrorListener { p, _, _ -> p.release(); if (player === p) player = null; true }
            prepare()
            start()
        }
        File(filesDir, "audio-report.json").writeText(JSONObject().put("is_playing", player?.isPlaying)
            .put("duration_ms", player?.duration).put("file_bytes", file.length().toString())
            .put("source", "one bounded local MDD resource").toString())
        status.append("\nPLAYING local MDD audio (no cloud fallback).")
    }
    private fun clearMedia() {
        player?.release(); player = null
        if (::image.isInitialized) image.setImageDrawable(null)
        bitmap?.recycle(); bitmap = null
        audioFile?.delete(); audioFile = null
    }
    override fun onStop() { super.onStop(); player?.release(); player = null }
    override fun onDestroy() {
        cancelProof()
        worker.shutdownNow()
        super.onDestroy()
    }
}
