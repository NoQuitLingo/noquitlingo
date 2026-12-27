package expo.modules.noquitlingomedia3audio

import android.content.Context
import kotlin.math.max
import org.json.JSONArray
import org.json.JSONObject

internal object PodcastProgressSnapshotStore {
  private const val KEY_NEXT_SEQ = "next_snapshot_seq"
  private const val KEY_SNAPSHOTS = "snapshots"
  private const val KEY_SCHEMA_VERSION = "schema_version"
  private const val MAX_SNAPSHOTS = 128
  private const val PREFS_NAME = "noquitlingo_media3_podcast_progress_snapshots"
  private const val SCHEMA_VERSION = 1

  @Synchronized
  fun recordProgress(
    context: Context,
    syncScopeId: String?,
    mediaId: String?,
    reason: String,
    isPlaying: Boolean,
    positionMs: Long,
    durationMs: Long?,
    nativeRunId: String,
    sourceGeneration: Int,
    playbackRate: Float?,
    startedFromFinished: Boolean,
    replayRunId: String?,
    durable: Boolean = false,
    activityVersion: Int = 2
  ): Map<String, Any?>? {
    val scope = syncScopeId?.takeIf { it.isNotBlank() } ?: return null
    val episodeId = parsePodcastEpisodeId(mediaId) ?: return null
    val prefs = prefs(context)
    val seq = prefs.getLong(KEY_NEXT_SEQ, 0L) + 1L
    val snapshots = readSnapshots(prefs)
    val snapshot = findOrCreateSnapshot(snapshots, scope, episodeId)
    val fact = JSONObject()
    fact.put("fact", "progress")
    fact.put("activityVersion", activityVersion)
    fact.put("syncScopeId", scope)
    fact.put("episodeId", episodeId)
    fact.put("reason", reason)
    fact.put("isPlaying", isPlaying)
    fact.put("positionSeconds", millisToSeconds(max(0L, positionMs)))
    durationMs?.takeIf { it >= 0L }?.let { fact.put("durationSeconds", millisToSeconds(it)) }
    fact.put("updatedAtMs", System.currentTimeMillis())
    fact.put("nativeRunId", nativeRunId)
    fact.put("snapshotSeq", seq)
    playbackRate?.let { fact.put("playbackRate", it.toDouble()) }
    fact.put("sourceGeneration", sourceGeneration)
    if (startedFromFinished) fact.put("startedFromFinished", true)
    replayRunId?.takeIf { it.isNotBlank() }?.let { fact.put("replayRunId", it) }
    snapshot.put("progress", fact)
    trimSnapshots(snapshots)
    persist(prefs, snapshots, seq, durable)
    return fact.toMap()
  }

  @Synchronized
  fun recordCompletion(
    context: Context,
    syncScopeId: String?,
    mediaId: String?,
    reason: String,
    positionMs: Long,
    durationMs: Long?,
    nativeRunId: String,
    sourceGeneration: Int,
    playbackRate: Float?,
    activityVersion: Int = 2
  ): Map<String, Any?>? {
    val scope = syncScopeId?.takeIf { it.isNotBlank() } ?: return null
    val episodeId = parsePodcastEpisodeId(mediaId) ?: return null
    val safeDurationMs = durationMs?.takeIf { it >= 0L }
    val completionPositionMs = if (safeDurationMs != null && safeDurationMs > positionMs) {
      safeDurationMs
    } else {
      max(0L, positionMs)
    }
    val prefs = prefs(context)
    val seq = prefs.getLong(KEY_NEXT_SEQ, 0L) + 1L
    val snapshots = readSnapshots(prefs)
    val snapshot = findOrCreateSnapshot(snapshots, scope, episodeId)
    val fact = JSONObject()
    fact.put("fact", "completion")
    fact.put("activityVersion", activityVersion)
    fact.put("syncScopeId", scope)
    fact.put("episodeId", episodeId)
    fact.put("reason", reason)
    fact.put("isPlaying", false)
    fact.put("completedAtMs", System.currentTimeMillis())
    fact.put("updatedAtMs", System.currentTimeMillis())
    fact.put("completedPositionSeconds", millisToSeconds(completionPositionMs))
    safeDurationMs?.let { fact.put("completedDurationSeconds", millisToSeconds(it)) }
    fact.put("nativeRunId", nativeRunId)
    fact.put("snapshotSeq", seq)
    playbackRate?.let { fact.put("playbackRate", it.toDouble()) }
    fact.put("sourceGeneration", sourceGeneration)
    snapshot.put("completion", fact)

    val progress = JSONObject()
    progress.put("fact", "progress")
    progress.put("activityVersion", activityVersion)
    progress.put("syncScopeId", scope)
    progress.put("episodeId", episodeId)
    progress.put("reason", "playing_checkpoint")
    progress.put("isPlaying", false)
    progress.put("positionSeconds", millisToSeconds(completionPositionMs))
    safeDurationMs?.let { progress.put("durationSeconds", millisToSeconds(it)) }
    progress.put("updatedAtMs", System.currentTimeMillis())
    progress.put("nativeRunId", nativeRunId)
    progress.put("snapshotSeq", seq)
    playbackRate?.let { progress.put("playbackRate", it.toDouble()) }
    progress.put("sourceGeneration", sourceGeneration)
    snapshot.put("progress", progress)

    trimSnapshots(snapshots)
    persist(prefs, snapshots, seq, durable = true)
    return fact.toMap()
  }

  @Synchronized
  fun getPending(context: Context): List<Map<String, Any?>> {
    val snapshots = readSnapshots(prefs(context))
    val result = mutableListOf<Map<String, Any?>>()
    for (index in 0 until snapshots.length()) {
      val snapshot = snapshots.optJSONObject(index) ?: continue
      val item = mutableMapOf<String, Any?>()
      item["syncScopeId"] = snapshot.optString("syncScopeId")
      item["episodeId"] = snapshot.optLong("episodeId")
      snapshot.optJSONObject("progress")?.let { item["progress"] = it.toMap() }
      snapshot.optJSONObject("completion")?.let { item["completion"] = it.toMap() }
      if (item.containsKey("progress") || item.containsKey("completion")) {
        result.add(item)
      }
    }
    return result
  }

  @Synchronized
  fun ack(context: Context, rawAcks: List<*>): List<Map<String, Any?>> {
    val prefs = prefs(context)
    val snapshots = readSnapshots(prefs)
    val results = mutableListOf<Map<String, Any?>>()
    var changed = false
    rawAcks.forEach { raw ->
      val ack = raw as? Map<*, *>
      val scope = ack?.get("syncScopeId") as? String
      val episodeId = (ack?.get("episodeId") as? Number)?.toLong()
      val factName = ack?.get("fact") as? String
      val snapshotSeq = (ack?.get("snapshotSeq") as? Number)?.toLong()
      val validScope = scope?.takeIf { it.isNotBlank() }
      val validFactName = factName?.takeIf { it == "progress" || it == "completion" }
      if (validScope == null || episodeId == null || validFactName == null || snapshotSeq == null) {
        results.add(
          mapOf(
            "syncScopeId" to scope,
            "episodeId" to episodeId,
            "fact" to factName,
            "snapshotSeq" to snapshotSeq,
            "status" to "failed",
            "error" to "Invalid snapshot ack payload."
          )
        )
        return@forEach
      }
      val index = findSnapshotIndex(snapshots, validScope, episodeId)
      if (index < 0) {
        results.add(resultForAck(validScope, episodeId, validFactName, snapshotSeq, "already_absent"))
        return@forEach
      }
      val snapshot = snapshots.optJSONObject(index)
      val currentFact = snapshot?.optJSONObject(validFactName)
      if (currentFact == null) {
        results.add(resultForAck(validScope, episodeId, validFactName, snapshotSeq, "already_absent"))
        return@forEach
      }
      val currentSeq = currentFact.optLong("snapshotSeq", 0L)
      if (currentSeq > snapshotSeq) {
        results.add(
          resultForAck(validScope, episodeId, validFactName, snapshotSeq, "kept_newer")
            .plus("currentSnapshotSeq" to currentSeq)
        )
        return@forEach
      }
      snapshot.remove(validFactName)
      if (!snapshot.has("progress") && !snapshot.has("completion")) {
        snapshots.remove(index)
      }
      changed = true
      results.add(resultForAck(validScope, episodeId, validFactName, snapshotSeq, "acked"))
    }
    if (changed) {
      prefs.edit().putString(KEY_SNAPSHOTS, snapshots.toString()).apply()
    }
    return results
  }

  private fun resultForAck(
    syncScopeId: String,
    episodeId: Long,
    fact: String,
    snapshotSeq: Long,
    status: String
  ) = mapOf(
    "syncScopeId" to syncScopeId,
    "episodeId" to episodeId,
    "fact" to fact,
    "snapshotSeq" to snapshotSeq,
    "status" to status
  )

  private fun findOrCreateSnapshot(
    snapshots: JSONArray,
    syncScopeId: String,
    episodeId: Long
  ): JSONObject {
    val index = findSnapshotIndex(snapshots, syncScopeId, episodeId)
    if (index >= 0) return snapshots.getJSONObject(index)
    val snapshot = JSONObject()
    snapshot.put("syncScopeId", syncScopeId)
    snapshot.put("episodeId", episodeId)
    snapshots.put(snapshot)
    return snapshot
  }

  private fun findSnapshotIndex(
    snapshots: JSONArray,
    syncScopeId: String,
    episodeId: Long
  ): Int {
    for (index in 0 until snapshots.length()) {
      val snapshot = snapshots.optJSONObject(index) ?: continue
      if (
        snapshot.optString("syncScopeId") == syncScopeId &&
        snapshot.optLong("episodeId") == episodeId
      ) {
        return index
      }
    }
    return -1
  }

  private fun trimSnapshots(snapshots: JSONArray) {
    while (snapshots.length() > MAX_SNAPSHOTS) {
      val progressOnlyIndex = (0 until snapshots.length()).firstOrNull { index ->
        val snapshot = snapshots.optJSONObject(index)
        snapshot != null && snapshot.has("progress") && !snapshot.has("completion")
      }
      snapshots.remove(progressOnlyIndex ?: 0)
    }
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
    if (durable) {
      editor.commit()
    } else {
      editor.apply()
    }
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
    } catch (error: Throwable) {
      val backupKey = "corrupt_backup_${System.currentTimeMillis()}"
      prefs.edit()
        .putString(backupKey, raw.take(8192))
        .putString(KEY_SNAPSHOTS, "[]")
        .apply()
      JSONArray()
    }
  }

  private fun parsePodcastEpisodeId(mediaId: String?): Long? {
    val value = mediaId?.trim()?.takeIf { it.isNotBlank() } ?: return null
    return value.toLongOrNull()?.takeIf { it > 0L }
  }

  private fun millisToSeconds(value: Long): Double = value.toDouble() / 1000.0

  private fun JSONObject.toMap(): Map<String, Any?> {
    val result = mutableMapOf<String, Any?>()
    val keys = keys()
    while (keys.hasNext()) {
      val key = keys.next()
      val value = opt(key)
      result[key] = when (value) {
        JSONObject.NULL -> null
        is JSONObject -> value.toMap()
        else -> value
      }
    }
    return result
  }
}
