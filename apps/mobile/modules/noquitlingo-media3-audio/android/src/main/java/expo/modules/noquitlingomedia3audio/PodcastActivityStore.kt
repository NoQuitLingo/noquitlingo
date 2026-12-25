package expo.modules.noquitlingomedia3audio

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.SystemClock
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.Executors

/** Native playback timing handoff, independent of resume position and its ack.
 * Only opt-in v3 playback writes here. JS acknowledges exact IDs after its
 * business journal commits; a lost acknowledgement replays the same interval. */
internal object PodcastActivityStore {
  private val worker = Executors.newSingleThreadExecutor()
  private var helper: Store? = null
  private data class Sample(val scope: String, val run: String, val episode: Long,
    val elapsed: Long, val playing: Boolean, val zone: String, val remainder: Long = 0)
  private var previous: Sample? = null
  private data class Interval(val id: String, val scope: String, val episode: Long,
    val end: Long, val seconds: Long, val zone: String)
  private val waiting = mutableListOf<Interval>()

  private class Store(context: Context) : SQLiteOpenHelper(context, "podcast-activity.sqlite", null, 1) {
    override fun onConfigure(db: SQLiteDatabase) {
      db.execSQL("PRAGMA synchronous=FULL")
    }
    override fun onCreate(db: SQLiteDatabase) {
      db.execSQL("CREATE TABLE intervals (id TEXT PRIMARY KEY, scope TEXT NOT NULL, episode INTEGER NOT NULL, ended INTEGER NOT NULL, seconds INTEGER NOT NULL, zone TEXT NOT NULL)")
      db.execSQL("CREATE INDEX intervals_scope ON intervals(scope, ended, id)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
      error("Unsupported activity schema")
    }
  }
  private fun database(context: Context): SQLiteDatabase {
    val store = helper ?: Store(context.applicationContext).also { helper = it }
    return store.writableDatabase
  }
  private fun persist(context: Context) {
    if (waiting.isEmpty()) return
    val db = database(context)
    db.beginTransaction()
    try {
      waiting.forEach { interval ->
        val values = ContentValues().apply {
          put("id", interval.id); put("scope", interval.scope); put("episode", interval.episode)
          put("ended", interval.end); put("seconds", interval.seconds); put("zone", interval.zone)
        }
        val inserted = db.insertWithOnConflict("intervals", null, values, SQLiteDatabase.CONFLICT_IGNORE)
        if (inserted == -1L) {
          db.rawQuery("SELECT 1 FROM intervals WHERE id = ? AND scope = ?", arrayOf(interval.id, interval.scope)).use { cursor ->
            check(cursor.moveToFirst()) { "Activity persistence failed" }
          }
        }
      }
      db.setTransactionSuccessful()
    } finally { db.endTransaction() }
    waiting.clear()
  }

  fun sample(context: Context, enabled: Boolean, scope: String?, run: String,
    mediaId: String?, playing: Boolean) {
    val elapsed = SystemClock.elapsedRealtime()
    val wall = System.currentTimeMillis()
    val episode = mediaId?.removePrefix("podcast:")?.toLongOrNull()
    val zone = ZoneId.systemDefault().id
    worker.execute {
      val old = previous
      var remainder = 0L
      if (enabled && scope != null && episode != null && episode > 0) {
        if (old != null && old.scope == scope && old.run == run) {
          remainder = old.remainder
          if (old.playing) {
            // Native callbacks run while JS is suspended. Never infer study time
            // from seeking or restored cursor movement. Bound an unexpected gap.
            val measured = (elapsed - old.elapsed).coerceIn(0, 30_000) + remainder
            val seconds = measured / 1000
            remainder = measured % 1000
            if (seconds > 0) waiting.add(Interval("local:native-${UUID.randomUUID()}:2",
              scope, old.episode, wall, seconds, old.zone))
          }
        }
        if (old?.episode != episode) remainder = 0
        previous = Sample(scope, run, episode, elapsed, playing, old?.takeIf {
          it.scope == scope && it.run == run && it.episode == episode
        }?.zone ?: zone, remainder)
      } else previous = null
      // Failure remains pending in this owner. Read/ack propagates the failure
      // to JS; a later native callback retries without replacing event IDs.
      try { persist(context) } catch (_: Exception) { /* Retry on the next handoff. */ }
    }
  }

  fun pending(context: Context, scope: String): List<Map<String, Any>> = worker.submit<List<Map<String, Any>>> {
    persist(context)
    val result = mutableListOf<Map<String, Any>>()
    database(context).rawQuery("SELECT id, episode, ended, seconds, zone FROM intervals WHERE scope = ? ORDER BY ended, id LIMIT 100", arrayOf(scope)).use { cursor ->
      while (cursor.moveToNext()) result.add(mapOf("eventId" to cursor.getString(0),
        "episodeId" to cursor.getLong(1), "endedAtMs" to cursor.getLong(2),
        "seconds" to cursor.getLong(3), "timezone" to cursor.getString(4), "scope" to scope))
    }
    result
  }.get()

  fun acknowledge(context: Context, scope: String, ids: List<String>) {
    require(ids.size <= 100 && ids.all { it.length <= 128 })
    worker.submit {
      persist(context)
      val db = database(context)
      db.beginTransaction()
      try {
        ids.forEach { db.delete("intervals", "scope = ? AND id = ?", arrayOf(scope, it)) }
        db.setTransactionSuccessful()
      } finally { db.endTransaction() }
    }.get()
  }
}
