package expo.modules.noquitlingomedia3audio

import android.content.Context
import kotlin.math.max
import org.json.JSONArray
import org.json.JSONObject

/** Durable native facts for audiobook playback while the JS runtime is asleep.
 * The canonical cursor is one row per account/book, so a newer chapter
 * transition replaces the completed chapter snapshot for the same book. */
internal object AudiobookProgressSnapshotStore {
  private const val KEY_NEXT_SEQ = "next_snapshot_seq"
  private const val KEY_SNAPSHOTS = "snapshots"
  private const val KEY_SCHEMA_VERSION = "schema_version"
  private const val MAX_SNAPSHOTS = 128
  private const val PREFS_NAME = "noquitlingo_media3_audiobook_progress_snapshots"
  private const val SCHEMA_VERSION = 1

  @Synchronized
  fun record(
    context: Context,
    syncScopeId: String?,
    item: Media3AudioQueueItem?,
    reason: String,
    positionMs: Long,
    durationMs: Long?,
    isFinished: Boolean,
    nativeRunId: String,
    sourceGeneration: Int,
    durable: Boolean = false
  ): Map<String, Any?>? {
    val scope = syncScopeId?.takeIf { it.isNotBlank() } ?: return null
    val reference = item?.takeIf {
      it.normalizedMediaKind() == "audiobook_chapter" &&
        !it.bookId.isNullOrBlank() &&
        !it.trackId.isNullOrBlank() &&
        it.trackIndex != null
    } ?: return null
    val bookId = checkNotNull(reference.bookId)
    val trackId = checkNotNull(reference.trackId)
    val trackIndex = checkNotNull(reference.trackIndex)
    val origin = reference.origin?.takeIf { it == "local" || it == "remote" }
      ?: "remote"
    val prefs = prefs(context)
    val seq = prefs.getLong(KEY_NEXT_SEQ, 0L) + 1L
    val snapshots = readSnapshots(prefs)
    val snapshot = JSONObject()
    snapshot.put("syncScopeId", scope)
    snapshot.put("bookId", bookId)
    snapshot.put("trackId", trackId)
    snapshot.put("trackIndex", trackIndex)
    snapshot.put("origin", origin)
    reference.mediaRevision?.takeIf { it.isNotBlank() }?.let {
      snapshot.put("mediaRevision", it)
    }
    snapshot.put("positionSeconds", millisToSeconds(max(0L, positionMs)))
    durationMs?.takeIf { it >= 0L }?.let {
      snapshot.put("durationSeconds", millisToSeconds(it))
    }
    snapshot.put("isFinished", isFinished)
    snapshot.put("lastMode", "listen")
    snapshot.put("reason", normalizeReason(reason, isFinished))
    snapshot.put("updatedAtMs", System.currentTimeMillis())
    snapshot.put("nativeRunId", nativeRunId)
    snapshot.put("sourceGeneration", sourceGeneration)
    snapshot.put("snapshotSeq", seq)
    snapshot.put("eventId", "native-audiobook:$nativeRunId:$seq")

    val existingIndex = findSnapshotIndex(snapshots, scope, bookId)
    if (existingIndex >= 0) {
      snapshots.put(existingIndex, snapshot)
    } else {
      snapshots.put(snapshot)
    }
    trimSnapshots(snapshots)
    persist(prefs, snapshots, seq, durable)
    return snapshot.toMap()
  }

  @Synchronized
  fun getPending(context: Context): List<Map<String, Any?>> {
    val snapshots = readSnapshots(prefs(context))
    return buildList {
      for (index in 0 until snapshots.length()) {
        snapshots.optJSONObject(index)?.let { add(it.toMap()) }
      }
    }
  }

  @Synchronized
  fun ack(context: Context, rawAcks: List<*>): List<Map<String, Any?>> {
    val prefs = prefs(context)
    val snapshots = readSnapshots(prefs)
    val results = mutableListOf<Map<String, Any?>>()
    var changed = false
    rawAcks.forEach { raw ->
      val ack = raw as? Map<*, *>
      val scope = (ack?.get("syncScopeId") as? String)?.takeIf { it.isNotBlank() }
      val bookId = (ack?.get("bookId") as? String)?.takeIf { it.isNotBlank() }
      val snapshotSeq = (ack?.get("snapshotSeq") as? Number)?.toLong()
      if (scope == null || bookId == null || snapshotSeq == null) {
        results.add(
          ackResult(scope, bookId, snapshotSeq, "failed")
            .plus("error" to "Invalid audiobook snapshot ack payload.")
        )
        return@forEach
      }
      val index = findSnapshotIndex(snapshots, scope, bookId)
      if (index < 0) {
        results.add(ackResult(scope, bookId, snapshotSeq, "already_absent"))
        return@forEach
      }
      val currentSeq = snapshots.optJSONObject(index)?.optLong("snapshotSeq", 0L) ?: 0L
      if (currentSeq > snapshotSeq) {
        results.add(
          ackResult(scope, bookId, snapshotSeq, "kept_newer")
            .plus("currentSnapshotSeq" to currentSeq)
        )
        return@forEach
      }
      snapshots.remove(index)
      changed = true
      results.add(ackResult(scope, bookId, snapshotSeq, "acked"))
    }
    if (changed) {
      prefs.edit().putString(KEY_SNAPSHOTS, snapshots.toString()).apply()
    }
    return results
  }

  private fun normalizeReason(reason: String, isFinished: Boolean): String = when (reason) {
    "playing_checkpoint", "pause", "seek", "release", "auto_transition",
    "item_completed", "playlist_ended" -> reason
    else -> if (isFinished) "item_completed" else "playing_checkpoint"
  }

  private fun ackResult(
    syncScopeId: String?,
    bookId: String?,
    snapshotSeq: Long?,
    status: String
  ) = mapOf(
    "syncScopeId" to syncScopeId,
    "bookId" to bookId,
    "snapshotSeq" to snapshotSeq,
    "status" to status
  )

  private fun findSnapshotIndex(
    snapshots: JSONArray,
    syncScopeId: String,
    bookId: String
  ): Int {
    for (index in 0 until snapshots.length()) {
      val snapshot = snapshots.optJSONObject(index) ?: continue
      if (
        snapshot.optString("syncScopeId") == syncScopeId &&
        snapshot.optString("bookId") == bookId
      ) return index
    }
    return -1
  }

  private fun trimSnapshots(snapshots: JSONArray) {
    while (snapshots.length() > MAX_SNAPSHOTS) snapshots.remove(0)
  }

  private fun persist(
    prefs: android.content.SharedPreferences,
    snapshots: JSONArray,
    nextSeq: Long,
    durable: Boolean
  ) {
    val editor = prefs.edit()
      .putInt(KEY_SCHEMA_VERSION, SCHEMA_VERSION)
      .putLong(KEY_NEXT_SEQ, nextSeq)
      .putString(KEY_SNAPSHOTS, snapshots.toString())
    if (durable) editor.commit() else editor.apply()
  }

  private fun prefs(context: Context) = context.getSharedPreferences(
    PREFS_NAME,
    Context.MODE_PRIVATE
  )

  private fun readSnapshots(prefs: android.content.SharedPreferences): JSONArray {
    if (prefs.getInt(KEY_SCHEMA_VERSION, SCHEMA_VERSION) != SCHEMA_VERSION) {
      prefs.edit().clear().putInt(KEY_SCHEMA_VERSION, SCHEMA_VERSION).apply()
      return JSONArray()
    }
    val raw = prefs.getString(KEY_SNAPSHOTS, "[]") ?: "[]"
    return try {
      JSONArray(raw)
    } catch (_: Throwable) {
      val backupKey = "corrupt_backup_${System.currentTimeMillis()}"
      prefs.edit()
        .putString(backupKey, raw.take(8192))
        .putString(KEY_SNAPSHOTS, "[]")
        .apply()
      JSONArray()
    }
  }

  private fun millisToSeconds(value: Long): Double = value.toDouble() / 1000.0

  private fun JSONObject.toMap(): Map<String, Any?> {
    val result = mutableMapOf<String, Any?>()
    val keys = keys()
    while (keys.hasNext()) {
      val key = keys.next()
      result[key] = when (val value = opt(key)) {
        JSONObject.NULL -> null
        is JSONObject -> value.toMap()
        else -> value
      }
    }
    return result
  }
}
