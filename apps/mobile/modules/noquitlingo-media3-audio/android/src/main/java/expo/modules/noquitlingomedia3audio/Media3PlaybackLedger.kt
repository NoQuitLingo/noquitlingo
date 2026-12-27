package expo.modules.noquitlingomedia3audio

import android.content.Context
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject

internal object Media3PlaybackLedger {
  private const val KEY_EVENTS = "events"
  private const val KEY_NEXT_SEQ = "next_seq"
  private const val MAX_EVENTS = 200
  private const val PREFS_NAME = "noquitlingo_media3_playback_ledger"

  @Synchronized
  fun record(
    context: Context,
    nativeRunId: String,
    sourceGeneration: Int,
    type: String,
    payload: Map<String, Any?> = emptyMap()
  ) {
    val prefs = prefs(context)
    val nextSeq = prefs.getLong(KEY_NEXT_SEQ, 0L) + 1L
    val events = readEvents(prefs)
    val event = JSONObject()
    event.put("nativeSeq", nextSeq)
    event.put("nativeRunId", nativeRunId)
    event.put("sourceGeneration", sourceGeneration)
    event.put("type", type)
    event.put("atElapsedRealtimeMs", SystemClock.elapsedRealtime())
    event.put("atWallClockMs", System.currentTimeMillis())
    payload.forEach { (key, value) -> event.put(key, value ?: JSONObject.NULL) }
    events.put(event)
    while (events.length() > MAX_EVENTS) {
      events.remove(0)
    }
    prefs.edit()
      .putLong(KEY_NEXT_SEQ, nextSeq)
      .putString(KEY_EVENTS, events.toString())
      .apply()
  }

  @Synchronized
  fun getSince(context: Context, lastSeq: Long): List<Map<String, Any?>> {
    val events = readEvents(prefs(context))
    val result = mutableListOf<Map<String, Any?>>()
    for (index in 0 until events.length()) {
      val event = events.optJSONObject(index) ?: continue
      if (event.optLong("nativeSeq", 0L) > lastSeq) {
        result.add(event.toMap())
      }
    }
    return result.sortedBy { (it["nativeSeq"] as? Number)?.toLong() ?: 0L }
  }

  @Synchronized
  fun ack(context: Context, maxSeq: Long): Map<String, Any?> {
    val prefs = prefs(context)
    val events = readEvents(prefs)
    val retained = JSONArray()
    for (index in 0 until events.length()) {
      val event = events.optJSONObject(index) ?: continue
      if (event.optLong("nativeSeq", 0L) > maxSeq) {
        retained.put(event)
      }
    }
    prefs.edit().putString(KEY_EVENTS, retained.toString()).apply()
    return mapOf("ackedSeq" to maxSeq, "retainedCount" to retained.length())
  }

  private fun prefs(context: Context) = context.getSharedPreferences(
    PREFS_NAME,
    Context.MODE_PRIVATE
  )

  private fun readEvents(prefs: android.content.SharedPreferences): JSONArray {
    return try {
      JSONArray(prefs.getString(KEY_EVENTS, "[]") ?: "[]")
    } catch (_: Throwable) {
      JSONArray()
    }
  }

  private fun JSONObject.toMap(): Map<String, Any?> {
    val result = mutableMapOf<String, Any?>()
    val keys = keys()
    while (keys.hasNext()) {
      val key = keys.next()
      val value = opt(key)
      result[key] = if (value == JSONObject.NULL) null else value
    }
    return result
  }
}
