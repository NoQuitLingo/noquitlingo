package expo.modules.lumoramedia3audio

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioOffloadSupport
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionResult
import expo.modules.core.arguments.ReadableArguments
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min
import org.json.JSONArray
import org.json.JSONObject

class LumoraMedia3AudioModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("LumoraMedia3Audio")

    Events("onPcmChunk", "onProbeEvent", "onPlaybackStatus")

    Function("isAvailable") {
      true
    }

    AsyncFunction("start") { options: ReadableArguments ->
      val uri = options.getString("uri", "") ?: ""
      require(uri.isNotBlank()) { "An audio URI is required." }

      val startPositionSeconds = max(0.0, options.getDouble("startPositionSeconds", 0.0))
      val playbackRate = options.getDouble("playbackRate", 1.0).coerceIn(0.25, 4.0)
      val isPlaying = options.getBoolean("isPlaying", true)
      val emitPcm = options.getBoolean("emitPcm", true)
      val queueParse = parseQueue(options)

      runOnMain {
        LumoraMedia3AudioPlaybackBridge.start(
          context = resolveContext().applicationContext,
          request = Media3AudioPlaybackRequest(
            uri = uri,
            startPositionMs = (startPositionSeconds * MILLIS_PER_SECOND).toLong(),
            playbackRate = playbackRate,
            isPlaying = isPlaying,
            emitPcm = emitPcm,
            episodeId = options.getString("episodeId", null),
            syncScopeId = options.getString("syncScopeId", null),
            replayRunId = options.getString("replayRunId", null),
            startedFromFinished = options.getBoolean("startedFromFinished", false),
            title = options.getString("title", null),
            artist = options.getString("artist", null),
            artworkUrl = options.getString("artworkUrl", null),
            durationMs = (options.getDouble("durationSeconds", 0.0) * MILLIS_PER_SECOND)
              .toLong()
              .takeIf { it > 0 },
            queue = queueParse.items,
            suppliedQueueCount = queueParse.suppliedCount
          ),
          callbacks = createCallbacks()
        )
      }
    }

    AsyncFunction("appendQueue") { options: ReadableArguments ->
      val queueParse = parseQueue(options)
      runOnMainForResult {
        LumoraMedia3AudioPlaybackBridge.appendQueue(queueParse.items)
      }
    }

    Function("pause") {
      runOnMain {
        LumoraMedia3AudioPlaybackBridge.pause()
      }
    }

    Function("resume") {
      runOnMain {
        LumoraMedia3AudioPlaybackBridge.resume()
      }
    }

    Function("seekTo") { seconds: Double ->
      val positionMs = (max(0.0, seconds) * MILLIS_PER_SECOND).toLong()
      runOnMain {
        LumoraMedia3AudioPlaybackBridge.seekTo(positionMs)
      }
    }

    Function("setPlaybackRate") { rate: Double ->
      val clampedRate = rate.coerceIn(0.25, 4.0).toFloat()
      runOnMain {
        LumoraMedia3AudioPlaybackBridge.setPlaybackRate(clampedRate)
      }
    }

    Function("setPcmEnabled") { enabled: Boolean ->
      runOnMain {
        LumoraMedia3AudioPlaybackBridge.setPcmEnabled(enabled)
      }
    }

    Function("getStats") {
      runOnMainForResult {
        LumoraMedia3AudioPlaybackBridge.getStats()
      }
    }

    AsyncFunction("getPlaybackLedgerEventsSince") { lastSeq: Double ->
      Media3PlaybackLedger.getSince(
        resolveContext().applicationContext,
        max(0.0, lastSeq).toLong()
      )
    }

    AsyncFunction("ackPlaybackLedgerEvents") { maxSeq: Double ->
      Media3PlaybackLedger.ack(
        resolveContext().applicationContext,
        max(0.0, maxSeq).toLong()
      )
    }

    AsyncFunction("getPendingMedia3PodcastProgressSnapshots") {
      PodcastProgressSnapshotStore.getPending(resolveContext().applicationContext)
    }

    AsyncFunction("ackMedia3PodcastProgressSnapshots") { options: ReadableArguments ->
      val rawAcks = options.getList("acks", emptyList<Any>()) ?: emptyList<Any>()
      PodcastProgressSnapshotStore.ack(resolveContext().applicationContext, rawAcks)
    }

    AsyncFunction("getPlaybackCacheInfo") {
      Media3PodcastPlaybackCache.info(resolveContext().applicationContext)
    }

    AsyncFunction("clearPlaybackCache") {
      Media3PodcastPlaybackCache.clear(resolveContext().applicationContext)
    }

    AsyncFunction("stop") {
      runOnMainForResult {
        LumoraMedia3AudioPlaybackBridge.stop(resolveContext().applicationContext)
      }
    }

    OnDestroy {
      runOnMainForResult {
        LumoraMedia3AudioPlaybackBridge.detachCallbacks()
      }
    }
  }

  private fun runOnMain(action: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      action()
    } else {
      mainHandler.post(action)
    }
  }

  private fun <T> runOnMainForResult(action: () -> T): T {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return action()
    }

    val latch = CountDownLatch(1)
    var result: T? = null
    var error: Throwable? = null
    mainHandler.post {
      try {
        result = action()
      } catch (thrown: Throwable) {
        error = thrown
      } finally {
        latch.countDown()
      }
    }
    if (!latch.await(5, TimeUnit.SECONDS)) {
      throw IllegalStateException("Timed out waiting for Android main thread.")
    }
    error?.let { throw it }
    @Suppress("UNCHECKED_CAST")
    return result as T
  }

  private fun parseQueue(options: ReadableArguments): Media3AudioQueueParseResult {
    val rawQueue = options.getList("queue", emptyList<Any>()) ?: emptyList<Any>()
    val parsed = rawQueue.mapNotNull { rawItem ->
      val item = rawItem as? Map<*, *> ?: return@mapNotNull null
      val uri = (item["uri"] as? String)?.takeIf { it.isNotBlank() }
        ?: return@mapNotNull null
      val durationSeconds = (item["durationSeconds"] as? Number)?.toDouble() ?: 0.0
      val startPositionSeconds = (item["startPositionSeconds"] as? Number)?.toDouble() ?: 0.0
      Media3AudioQueueItem(
        episodeId = readQueueString(item, "episodeId"),
        uri = uri,
        title = item["title"] as? String,
        artist = item["artist"] as? String,
        artworkUrl = item["artworkUrl"] as? String,
        durationMs = (durationSeconds * MILLIS_PER_SECOND).toLong().takeIf { it > 0 },
        startPositionMs = (max(0.0, startPositionSeconds) * MILLIS_PER_SECOND)
          .toLong()
          .takeIf { it > 0 }
      )
    }
    require(rawQueue.isEmpty() || parsed.size == rawQueue.size) {
      "Invalid Media3 queue: supplied=${rawQueue.size}, parsed=${parsed.size}"
    }
    return Media3AudioQueueParseResult(rawQueue.size, parsed)
  }

  private fun readQueueString(item: Map<*, *>, key: String): String? {
    return when (val value = item[key]) {
      is String -> value.takeIf { it.isNotBlank() }
      is Number -> value.toLong().toString()
      else -> null
    }
  }

  private fun createCallbacks() = Media3AudioPlaybackCallbacks(
    emitChunk = { payload -> sendEvent("onPcmChunk", payload) },
    emitProbeEvent = ::emitProbeEvent,
    emitStatus = { payload -> sendEvent("onPlaybackStatus", payload) }
  )

  private fun emitProbeEvent(type: String, payload: Map<String, Any?> = emptyMap()) {
    val event = HashMap<String, Any?>()
    event["type"] = type
    event["timestampMs"] = SystemClock.elapsedRealtime()
    event.putAll(payload)
    sendEvent("onProbeEvent", event)
  }

  private fun resolveContext() =
    appContext.reactContext ?: appContext.currentActivity?.applicationContext
      ?: throw IllegalStateException("Android context is unavailable.")

  companion object {
    private const val MILLIS_PER_SECOND = 1000.0
  }
}

internal data class Media3AudioPlaybackRequest(
  val uri: String,
  val startPositionMs: Long,
  val playbackRate: Double,
  val isPlaying: Boolean,
  val emitPcm: Boolean,
  val episodeId: String?,
  val syncScopeId: String?,
  val replayRunId: String?,
  val startedFromFinished: Boolean,
  val title: String?,
  val artist: String?,
  val artworkUrl: String?,
  val durationMs: Long?,
  val queue: List<Media3AudioQueueItem> = emptyList(),
  val suppliedQueueCount: Int = 0,
  val sourceGeneration: Int = 0
)

internal class Media3PlaybackRecoveryPolicy(
  private val maxAttempts: Int = 1
) {
  private var claimedAttempts = 0
  private var terminalOutcomeClaimed = false

  fun claimRecovery(errorCode: Int): Boolean {
    if (!isRetriable(errorCode) || claimedAttempts >= maxAttempts) return false
    claimedAttempts += 1
    return true
  }

  fun onPlayerError(errorCode: Int): Media3PlaybackRecoveryOutcome =
    if (claimRecovery(errorCode)) {
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY
    } else {
      claimTerminalOutcome()
    }

  fun onRecoveryRebuildFinished(
    succeeded: Boolean
  ): Media3PlaybackRecoveryOutcome = if (succeeded) {
    Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED
  } else {
    claimTerminalOutcome()
  }

  private fun claimTerminalOutcome(): Media3PlaybackRecoveryOutcome {
    if (terminalOutcomeClaimed) return Media3PlaybackRecoveryOutcome.IGNORE
    terminalOutcomeClaimed = true
    return Media3PlaybackRecoveryOutcome.EMIT_TERMINAL
  }

  companion object {
    private val RETRIABLE_ERROR_CODES = setOf(
      PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE
    )

    fun isRetriable(errorCode: Int): Boolean = errorCode in RETRIABLE_ERROR_CODES
  }
}

internal enum class Media3PlaybackRecoveryOutcome {
  SCHEDULE_RECOVERY,
  RECOVERY_COMPLETED,
  EMIT_TERMINAL,
  IGNORE
}

internal object Media3TerminalResumePolicy {
  fun shouldRebuild(
    hasActiveRequest: Boolean,
    hasTerminalSnapshot: Boolean,
    isRecoverable: Boolean,
    hasMediaSession: Boolean
  ): Boolean =
    hasActiveRequest && hasTerminalSnapshot && isRecoverable && hasMediaSession
}

internal object Media3RecoverySessionPolicy {
  fun shouldReuseExistingSession(
    isRecovery: Boolean,
    hasMediaSession: Boolean,
    hasActivePlayer: Boolean
  ): Boolean = isRecovery && hasMediaSession && hasActivePlayer
}

internal object Media3PodcastCacheKey {
  fun resolve(episodeId: String?, fallbackUriKey: String): String =
    episodeId?.takeIf { it.isNotBlank() }?.let { "podcast_episode:$it" }
      ?: fallbackUriKey
}

internal object Media3NetworkPolicy {
  const val CONNECT_TIMEOUT_MS = 15_000
  const val READ_TIMEOUT_MS = 45_000
}

internal data class Media3PlaybackFailureClassification(
  val category: String,
  val recoverable: Boolean
)

internal object Media3PlaybackErrorClassifier {
  fun classify(errorCode: Int): Media3PlaybackFailureClassification = when (errorCode) {
    PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ->
      Media3PlaybackFailureClassification("network_timeout", true)
    PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ->
      Media3PlaybackFailureClassification("network_unavailable", true)
    PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ->
      Media3PlaybackFailureClassification("http_status", true)
    PlaybackException.ERROR_CODE_DECODING_FAILED,
    PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
    PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
    PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
    PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED ->
      Media3PlaybackFailureClassification("decoder", false)
    PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
    PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE,
    PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
    PlaybackException.ERROR_CODE_IO_NO_PERMISSION ->
      Media3PlaybackFailureClassification(
        "source",
        Media3PlaybackRecoveryPolicy.isRetriable(errorCode)
      )
    else -> Media3PlaybackFailureClassification("unknown", false)
  }
}

private data class Media3AudioRecoverySnapshot(
  val mediaItems: List<MediaItem>,
  val mediaItemIndex: Int,
  val positionMs: Long,
  val playbackRate: Float,
  val playWhenReady: Boolean,
  val queuedStartPositions: Map<String, Long>
)

private data class Media3TerminalPlaybackState(
  val snapshot: Media3AudioRecoverySnapshot?,
  val recoverable: Boolean
)

internal data class Media3AudioQueueParseResult(
  val suppliedCount: Int,
  val items: List<Media3AudioQueueItem>
)

internal data class Media3AudioQueueItem(
  val episodeId: String?,
  val uri: String,
  val title: String?,
  val artist: String?,
  val artworkUrl: String?,
  val durationMs: Long?,
  val startPositionMs: Long?
)

internal data class Media3AudioPlaybackCallbacks(
  val emitChunk: (Map<String, Any?>) -> Unit,
  val emitProbeEvent: (String, Map<String, Any?>) -> Unit,
  val emitStatus: (Map<String, Any?>) -> Unit
)

private object Media3PodcastPlaybackCache {
  private const val CACHE_SIZE_BYTES = 512L * 1024L * 1024L
  private const val CACHE_DIRECTORY_NAME = "media3/podcast-playback-cache"

  @Volatile private var cache: SimpleCache? = null

  @OptIn(markerClass = [UnstableApi::class])
  fun getOrCreate(context: Context): SimpleCache? {
    cache?.let { return it }
    return synchronized(this) {
      cache?.let { return it }
      try {
        val directory = File(context.cacheDir, CACHE_DIRECTORY_NAME)
        if (!directory.exists()) {
          directory.mkdirs()
        }
        SimpleCache(
          directory,
          LeastRecentlyUsedCacheEvictor(CACHE_SIZE_BYTES),
          StandaloneDatabaseProvider(context)
        ).also { cache = it }
      } catch (_: Throwable) {
        null
      }
    }
  }

  fun cacheKeyForUri(uri: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(uri.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { byte ->
      (byte.toInt() and 0xff).toString(16).padStart(2, '0')
    }
  }

  fun info(context: Context): Map<String, Any?> {
    val directory = File(context.cacheDir, CACHE_DIRECTORY_NAME)
    val activeCache = cache
    val sizeBytes = try {
      activeCache?.cacheSpace ?: directorySizeBytes(directory)
    } catch (_: Throwable) {
      directorySizeBytes(directory)
    }
    return mapOf(
      "available" to true,
      "cacheInitialized" to (activeCache != null),
      "directoryName" to CACHE_DIRECTORY_NAME,
      "maxSizeBytes" to CACHE_SIZE_BYTES,
      "sizeBytes" to max(0L, sizeBytes)
    )
  }

  @OptIn(markerClass = [UnstableApi::class])
  fun clear(context: Context): Map<String, Any?> {
    synchronized(this) {
      val directory = File(context.cacheDir, CACHE_DIRECTORY_NAME)
      val activeCache = cache
      if (activeCache != null) {
        return try {
          activeCache.keys.toList().forEach { key -> activeCache.removeResource(key) }
          info(context).plus("cleared" to true)
        } catch (error: Throwable) {
          info(context).plus(
            mapOf(
              "cleared" to false,
              "error" to (error.message ?: "Failed to clear playback cache.")
            )
          )
        }
      }

      return try {
        if (directory.exists()) {
          try {
            SimpleCache.delete(directory, StandaloneDatabaseProvider(context))
          } catch (_: Throwable) {
            directory.deleteRecursively()
          }
        }
        directory.mkdirs()
        info(context).plus("cleared" to true)
      } catch (error: Throwable) {
        info(context).plus(
          mapOf(
            "cleared" to false,
            "error" to (error.message ?: "Failed to clear playback cache.")
          )
        )
      }
    }
  }

  private fun directorySizeBytes(file: File): Long {
    if (!file.exists()) return 0L
    if (file.isFile) return file.length()
    return file.listFiles()?.sumOf { child -> directorySizeBytes(child) } ?: 0L
  }
}

private object Media3PlaybackLedger {
  private const val KEY_EVENTS = "events"
  private const val KEY_NEXT_SEQ = "next_seq"
  private const val MAX_EVENTS = 200
  private const val PREFS_NAME = "lumora_media3_playback_ledger"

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

private object PodcastProgressSnapshotStore {
  private const val KEY_NEXT_SEQ = "next_snapshot_seq"
  private const val KEY_SNAPSHOTS = "snapshots"
  private const val KEY_SCHEMA_VERSION = "schema_version"
  private const val MAX_SNAPSHOTS = 128
  private const val PREFS_NAME = "lumora_media3_podcast_progress_snapshots"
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
    durable: Boolean = false
  ): Map<String, Any?>? {
    val scope = syncScopeId?.takeIf { it.isNotBlank() } ?: return null
    val episodeId = parsePodcastEpisodeId(mediaId) ?: return null
    val prefs = prefs(context)
    val seq = prefs.getLong(KEY_NEXT_SEQ, 0L) + 1L
    val snapshots = readSnapshots(prefs)
    val snapshot = findOrCreateSnapshot(snapshots, scope, episodeId)
    val fact = JSONObject()
    fact.put("fact", "progress")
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
    playbackRate: Float?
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

internal class Media3CallbackRegistry<T> {
  @Volatile private var callback: T? = null

  fun attach(callback: T) {
    this.callback = callback
  }

  fun detach() {
    callback = null
  }

  fun current(): T? = callback
}

private object LumoraMedia3AudioPlaybackBridge {
  const val ACTION_START_SERVICE = "expo.modules.lumoramedia3audio.START_SERVICE"

  private val callbackRegistry = Media3CallbackRegistry<Media3AudioPlaybackCallbacks>()
  private var currentService: LumoraMedia3AudioPlaybackService? = null
  private var nextSourceGeneration = 0
  private var pendingRequest: Media3AudioPlaybackRequest? = null

  fun start(
    context: Context,
    request: Media3AudioPlaybackRequest,
    callbacks: Media3AudioPlaybackCallbacks
  ) {
    callbackRegistry.attach(callbacks)
    pendingRequest = request.copy(sourceGeneration = ++nextSourceGeneration)
    ensureServiceStarted(context, request.isPlaying)
    currentService?.setCallbacks(callbacks)
    currentService?.consumePendingRequest()
  }

  fun attachService(service: LumoraMedia3AudioPlaybackService) {
    currentService = service
    service.setCallbacks(callbackRegistry.current())
    service.consumePendingRequest()
  }

  fun detachCallbacks() {
    callbackRegistry.detach()
    currentService?.setCallbacks(null)
  }

  fun detachService(service: LumoraMedia3AudioPlaybackService) {
    if (currentService === service) {
      currentService = null
    }
  }

  fun takePendingRequest(): Media3AudioPlaybackRequest? {
    val request = pendingRequest
    pendingRequest = null
    return request
  }

  fun pause() {
    currentService?.pausePlayback()
  }

  fun resume() {
    currentService?.resumePlayback()
  }

  fun seekTo(positionMs: Long) {
    currentService?.seekTo(positionMs)
  }

  fun setPlaybackRate(rate: Float) {
    currentService?.setPlaybackRate(rate)
  }

  fun setPcmEnabled(enabled: Boolean) {
    currentService?.setPcmEnabled(enabled)
  }

  fun appendQueue(items: List<Media3AudioQueueItem>): Map<String, Any?> {
    val service = currentService ?: return mapOf(
      "appended" to false,
      "reason" to "service_missing"
    )
    return service.appendQueue(items)
  }

  fun getStats(): Map<String, Any> = currentService?.snapshotStats() ?: emptyStats()

  fun stop(context: Context) {
    callbackRegistry.detach()
    pendingRequest = null
    currentService?.stopFromBridge()
    currentService = null
    context.stopService(Intent(context, LumoraMedia3AudioPlaybackService::class.java))
  }

  private fun ensureServiceStarted(context: Context, shouldPlay: Boolean) {
    val intent = Intent(context, LumoraMedia3AudioPlaybackService::class.java)
      .setAction(ACTION_START_SERVICE)
    if (shouldPlay && Build.VERSION.SDK_INT >= 26) {
      context.startForegroundService(intent)
    } else {
      context.startService(intent)
    }
  }
}

class LumoraMedia3AudioPlaybackService : MediaSessionService() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val statusRunnable = object : Runnable {
    override fun run() {
      emitPlaybackStatus("tick")
      player?.let { activePlayer -> maybeRecordProgressCheckpoint(activePlayer) }
      if (player != null) {
        mainHandler.postDelayed(this, STATUS_UPDATE_INTERVAL_MS)
      }
    }
  }
  @Volatile private var callbacks: Media3AudioPlaybackCallbacks? = null
  private var listener: Player.Listener? = null
  private var mediaSession: MediaSession? = null
  private var nativeRunId = ""
  private var player: ExoPlayer? = null
  private var currentSyncScopeId: String? = null
  private var currentReplayRunId: String? = null
  private var currentStartedFromFinished = false
  private var sourceGeneration = 0
  private var activeRequest: Media3AudioPlaybackRequest? = null
  private var recoveryPolicy: Media3PlaybackRecoveryPolicy? = null
  private var terminalPlaybackState: Media3TerminalPlaybackState? = null
  private var lastProgressLedgerAtElapsedMs = 0L
  private var lastKnownMediaId: String? = null
  private var tap: Media3PcmTap? = null
  private val queuedStartPositionMsByMediaId = mutableMapOf<String, Long>()

  override fun onCreate() {
    super.onCreate()
    LumoraMedia3AudioPlaybackBridge.attachService(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == LumoraMedia3AudioPlaybackBridge.ACTION_START_SERVICE) {
      consumePendingRequest()
      return START_STICKY
    }
    return super.onStartCommand(intent, flags, startId)
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
    return mediaSession
  }

  internal fun setCallbacks(callbacks: Media3AudioPlaybackCallbacks?) {
    this.callbacks = callbacks
  }

  internal fun consumePendingRequest() {
    val request = LumoraMedia3AudioPlaybackBridge.takePendingRequest() ?: return
    startPlayback(request)
  }

  @OptIn(markerClass = [UnstableApi::class])
  private fun startPlayback(
    request: Media3AudioPlaybackRequest,
    recoverySnapshot: Media3AudioRecoverySnapshot? = null
  ) {
    val isRecovery = recoverySnapshot != null
    val reuseExistingSession = Media3RecoverySessionPolicy.shouldReuseExistingSession(
      isRecovery = isRecovery,
      hasMediaSession = mediaSession != null,
      hasActivePlayer = player != null
    )
    val previousPlayer = player.takeIf { reuseExistingSession }
    val previousListener = listener.takeIf { reuseExistingSession }
    val previousSession = mediaSession.takeIf { reuseExistingSession }
    val previousTap = tap.takeIf { reuseExistingSession }
    val previousQueuedStartPositions = if (reuseExistingSession) {
      queuedStartPositionMsByMediaId.toMap()
    } else {
      emptyMap<String, Long>()
    }
    val previousLastKnownMediaId = lastKnownMediaId.takeIf { reuseExistingSession }
    if (!reuseExistingSession) {
      releasePlayback(emitStopped = false, clearRecoveryState = !isRecovery)
    }
    if (!isRecovery) {
      recoveryPolicy = Media3PlaybackRecoveryPolicy()
      terminalPlaybackState = null
    }
    activeRequest = request

    val serviceContext = applicationContext
    sourceGeneration = request.sourceGeneration
    nativeRunId = "${request.sourceGeneration}:${SystemClock.elapsedRealtime()}"
    currentSyncScopeId = request.syncScopeId?.takeIf { it.isNotBlank() }
    currentReplayRunId = request.replayRunId?.takeIf { it.isNotBlank() }
    currentStartedFromFinished = request.startedFromFinished
    lastProgressLedgerAtElapsedMs = 0L
    val activeTap = Media3PcmTap(
      sourceGeneration = request.sourceGeneration,
      emitPcm = request.emitPcm,
      emitChunk = { payload -> callbacks?.emitChunk?.invoke(payload) },
      emitProbeEvent = { type, payload -> callbacks?.emitProbeEvent?.invoke(type, payload) }
    )

    val renderersFactory = TappedRenderersFactory(serviceContext, activeTap)
    val audioAttributes = AudioAttributes.Builder()
      .setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
      .build()
    val activePlayer = ExoPlayer.Builder(
      serviceContext,
      renderersFactory,
      buildMediaSourceFactory(serviceContext, request)
    )
      .setAudioAttributes(audioAttributes, true)
      .setHandleAudioBecomingNoisy(true)
      .build()
    activePlayer.setWakeMode(C.WAKE_MODE_NETWORK)
    val activeListener = createPlayerListener(activePlayer, activeTap, request.sourceGeneration)
    activePlayer.addListener(activeListener)
    val playbackRate = recoverySnapshot?.playbackRate ?: request.playbackRate.toFloat()
    activePlayer.setPlaybackParameters(PlaybackParameters(playbackRate, 1f))
    val queueItems = request.queue.ifEmpty {
      listOf(
        Media3AudioQueueItem(
          episodeId = request.episodeId,
          uri = request.uri,
          title = request.title,
          artist = request.artist,
          artworkUrl = request.artworkUrl,
          durationMs = request.durationMs,
          startPositionMs = request.startPositionMs.takeIf { it > 0 }
        )
      )
    }
    val candidateQueuedStartPositions = recoverySnapshot?.queuedStartPositions
      ?: queuedStartPositionsFor(queueItems)
    val mediaItems = recoverySnapshot?.mediaItems ?: queueItems.map { buildMediaItem(it) }
    val mediaItemIndex = recoverySnapshot?.mediaItemIndex ?: 0
    val startPositionMs = recoverySnapshot?.positionMs ?: request.startPositionMs
    activePlayer.setMediaItems(mediaItems, mediaItemIndex, startPositionMs)
    val candidateLastKnownMediaId =
      activePlayer.currentMediaItem?.mediaId ?: queueItems.firstOrNull()?.episodeId
    recordPlaybackLedgerEvent(
      "queue_seeded",
      activePlayer,
      mapOf(
        "suppliedQueueCount" to request.suppliedQueueCount,
        "parsedQueueCount" to request.queue.size,
        "mediaIds" to queueItems.map { queueItem -> queueItem.episodeId ?: queueItem.uri }.take(25),
        "nextMediaItemIndex" to activePlayer.nextMediaItemIndex
      ),
      request.sourceGeneration
    )
    callbacks?.emitProbeEvent?.invoke(
      "queue_seeded",
      mapOf(
        "suppliedQueueCount" to request.suppliedQueueCount,
        "parsedQueueCount" to request.queue.size,
        "mediaItemCount" to activePlayer.mediaItemCount,
        "mediaIds" to queueItems.map { queueItem -> queueItem.episodeId ?: queueItem.uri }.take(5),
        "currentMediaItemIndex" to activePlayer.currentMediaItemIndex,
        "nextMediaItemIndex" to activePlayer.nextMediaItemIndex,
        "sourceGeneration" to request.sourceGeneration
      )
    )

    var activeSession = previousSession
    var createdSession = false
    try {
      if (activeSession == null) {
        val newSession = buildPlaybackSession(activePlayer)
        activeSession = newSession
        createdSession = true
        addSession(newSession)
      } else {
        activeSession.setPlayer(activePlayer)
      }
    } catch (error: Throwable) {
      if (createdSession) {
        activeSession?.let { failedSession ->
          if (isSessionAdded(failedSession)) removeSession(failedSession)
          failedSession.release()
        }
      }
      releasePlayerResources(activePlayer, activeListener, activeTap)
      throw error
    }

    val committedSession = checkNotNull(activeSession)
    player = activePlayer
    listener = activeListener
    mediaSession = committedSession
    tap = activeTap
    queuedStartPositionMsByMediaId.clear()
    queuedStartPositionMsByMediaId.putAll(candidateQueuedStartPositions)
    lastKnownMediaId = candidateLastKnownMediaId

    try {
      activePlayer.prepare()
      activePlayer.playWhenReady = recoverySnapshot?.playWhenReady ?: request.isPlaying
    } catch (error: Throwable) {
      if (reuseExistingSession && previousPlayer != null && previousSession != null) {
        runCatching { previousSession.setPlayer(previousPlayer) }
      }
      player = previousPlayer
      listener = previousListener
      mediaSession = previousSession
      tap = previousTap
      queuedStartPositionMsByMediaId.clear()
      queuedStartPositionMsByMediaId.putAll(previousQueuedStartPositions)
      lastKnownMediaId = previousLastKnownMediaId
      if (createdSession) {
        if (isSessionAdded(committedSession)) removeSession(committedSession)
        committedSession.release()
      }
      releasePlayerResources(activePlayer, activeListener, activeTap)
      throw error
    }

    if (reuseExistingSession && previousPlayer != null) {
      releasePlayerResources(previousPlayer, previousListener, previousTap)
    }
    startStatusUpdates()
    callbacks?.emitProbeEvent?.invoke(
      "started",
      mapOf(
        "positionMs" to startPositionMs,
        "isRecovery" to isRecovery,
        "syncScopeId" to currentSyncScopeId,
        "sourceGeneration" to request.sourceGeneration,
        "tapGeneration" to activeTap.tapGeneration
      )
    )
  }

  private fun buildPlaybackSession(activePlayer: ExoPlayer): MediaSession =
    MediaSession.Builder(this, activePlayer)
      .setId("lumora-media3-audio")
      .setCallback(object : MediaSession.Callback {
        override fun onConnect(
          session: MediaSession,
          controller: MediaSession.ControllerInfo
        ): MediaSession.ConnectionResult {
          recordPlaybackLedgerEvent(
            "session_controller_connected",
            session.player as? ExoPlayer,
            mapOf(
              "packageName" to controller.packageName,
              "uid" to controller.uid
            ),
            sourceGeneration
          )
          return super.onConnect(session, controller)
        }

        override fun onPlayerCommandRequest(
          session: MediaSession,
          controller: MediaSession.ControllerInfo,
          playerCommand: Int
        ): Int {
          recordPlaybackLedgerEvent(
            "session_player_command",
            session.player as? ExoPlayer,
            mapOf(
              "packageName" to controller.packageName,
              "playerCommand" to playerCommand,
              "uid" to controller.uid
            ),
            sourceGeneration
          )
          if (
            playerCommand == Player.COMMAND_PLAY_PAUSE &&
            terminalPlaybackState != null
          ) {
            if (canResumeTerminalFailure()) {
              mainHandler.post { resumePlaybackAfterTerminalFailure() }
            }
            return SessionResult.RESULT_ERROR_INVALID_STATE
          }
          return super.onPlayerCommandRequest(session, controller, playerCommand)
        }
      })
      .build()

  private fun releasePlayerResources(
    activePlayer: ExoPlayer?,
    activeListener: Player.Listener?,
    activeTap: Media3PcmTap?
  ) {
    if (activePlayer != null && activeListener != null) {
      runCatching { activePlayer.removeListener(activeListener) }
    }
    runCatching { activePlayer?.release() }
    runCatching { activeTap?.stop() }
  }

  internal fun pausePlayback() {
    tap?.markDiscontinuity("pause")
    recordPodcastProgressSnapshot("pause", durable = true)
    player?.pause()
  }

  internal fun resumePlayback() {
    tap?.markDiscontinuity("resume")
    if (resumePlaybackAfterTerminalFailure()) return
    player?.let { activePlayer ->
      if (activePlayer.playbackState == Player.STATE_IDLE) {
        activePlayer.prepare()
      }
      activePlayer.play()
    }
  }

  internal fun seekTo(positionMs: Long) {
    tap?.markDiscontinuity("seek")
    player?.seekTo(max(0L, positionMs))
  }

  internal fun setPlaybackRate(rate: Float) {
    tap?.markDiscontinuity("playback_rate")
    player?.setPlaybackParameters(PlaybackParameters(rate, 1f))
    activeRequest = activeRequest?.copy(playbackRate = rate.toDouble())
  }

  internal fun setPcmEnabled(enabled: Boolean) {
    tap?.setEmitPcmEnabled(enabled)
    activeRequest = activeRequest?.copy(emitPcm = enabled)
  }

  internal fun appendQueue(items: List<Media3AudioQueueItem>): Map<String, Any?> {
    val activePlayer = player ?: return mapOf(
      "appended" to false,
      "reason" to "player_missing"
    )
    if (items.isEmpty()) {
      return mapOf(
        "appended" to false,
        "reason" to "empty",
        "mediaItemCount" to activePlayer.mediaItemCount
      )
    }

    return try {
      activePlayer.addMediaItems(items.map { buildMediaItem(it) })
      registerQueuedStartPositions(items)
      if (activePlayer.playbackState == Player.STATE_ENDED) {
        activePlayer.prepare()
        activePlayer.play()
      }
      val mediaIds = items.map { item -> item.episodeId ?: item.uri }.take(25)
      val payload = mapOf(
        "appendedCount" to items.size,
        "mediaIds" to mediaIds,
        "mediaItemCount" to activePlayer.mediaItemCount,
        "currentMediaItemIndex" to activePlayer.currentMediaItemIndex,
        "nextMediaItemIndex" to activePlayer.nextMediaItemIndex,
        "sourceGeneration" to sourceGeneration
      )
      recordPlaybackLedgerEvent("queue_appended", activePlayer, payload)
      callbacks?.emitProbeEvent?.invoke("queue_appended", payload)
      emitPlaybackStatus("queue_appended")
      mapOf(
        "appended" to true,
        "mediaItemCount" to activePlayer.mediaItemCount
      )
    } catch (error: Throwable) {
      val payload = mapOf(
        "appendedCount" to items.size,
        "message" to (error.message ?: "Failed to append Media3 queue items."),
        "reason" to "error",
        "sourceGeneration" to sourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke("queue_append_failed", payload)
      mapOf(
        "appended" to false,
        "mediaItemCount" to activePlayer.mediaItemCount,
        "reason" to "error"
      )
    }
  }

  internal fun snapshotStats(): Map<String, Any> = tap?.snapshotStats() ?: emptyStats()

  internal fun stopFromBridge() {
    recordPlaybackLedgerEvent("stop_from_bridge", player)
    releasePlayback(emitStopped = true)
    stopSelf()
  }

  override fun onDestroy() {
    recordPlaybackLedgerEvent("service_destroyed", player)
    releasePlayback(emitStopped = false)
    LumoraMedia3AudioPlaybackBridge.detachService(this)
    super.onDestroy()
  }

  private fun createPlayerListener(
    player: ExoPlayer,
    tap: Media3PcmTap,
    sourceGeneration: Int
  ) = object : Player.Listener {
    override fun onTimelineChanged(timeline: Timeline, reason: Int) {
      callbacks?.emitProbeEvent?.invoke(
        "timeline_changed",
        mapOf(
          "mediaItemCount" to player.mediaItemCount,
          "currentMediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "reason" to reason,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
      emitPlaybackStatus("playback_state")
      recordPlaybackLedgerEvent(
        "playback_state_changed",
        player,
        mapOf("newPlaybackState" to playbackState),
        sourceGeneration
      )
      if (playbackState == Player.STATE_ENDED) {
        recordPlaybackLedgerEvent(
          "playback_state",
          player,
          mapOf("reason" to "ended"),
          sourceGeneration
        )
        recordMediaItemCompleted(
          player,
          player.currentMediaItem?.mediaId,
          player.currentMediaItemIndex,
          player.currentPosition,
          player.duration,
          "playlist_ended",
          sourceGeneration
        )
      }
      callbacks?.emitProbeEvent?.invoke(
        "playback_state",
        mapOf(
          "mediaId" to player.currentMediaItem?.mediaId,
          "mediaItemCount" to player.mediaItemCount,
          "currentMediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "playbackState" to playbackState,
          "positionMs" to player.currentPosition,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onIsPlayingChanged(isPlayingNow: Boolean) {
      emitPlaybackStatus("is_playing_changed")
      recordPlaybackLedgerEvent(
        "is_playing_changed",
        player,
        mapOf("isPlaying" to isPlayingNow),
        sourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke(
        "is_playing_changed",
        mapOf(
          "mediaId" to player.currentMediaItem?.mediaId,
          "mediaItemCount" to player.mediaItemCount,
          "currentMediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "isPlaying" to isPlayingNow,
          "positionMs" to player.currentPosition,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
      emitPlaybackStatus("play_when_ready_changed")
      recordPlaybackLedgerEvent(
        "play_when_ready_changed",
        player,
        mapOf(
          "playWhenReady" to playWhenReady,
          "reason" to reason
        ),
        sourceGeneration
      )
      if (!playWhenReady) {
        recordPodcastProgressSnapshot("pause", player, durable = true)
      }
      callbacks?.emitProbeEvent?.invoke(
        "play_when_ready_changed",
        mapOf(
          "mediaId" to player.currentMediaItem?.mediaId,
          "mediaItemCount" to player.mediaItemCount,
          "currentMediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "playWhenReady" to playWhenReady,
          "positionMs" to player.currentPosition,
          "reason" to reason,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) {
      emitPlaybackStatus("playback_suppression_reason_changed")
      recordPlaybackLedgerEvent(
        "playback_suppression_reason_changed",
        player,
        mapOf("playbackSuppressionReason" to playbackSuppressionReason),
        sourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke(
        "playback_suppression_reason_changed",
        mapOf(
          "mediaId" to player.currentMediaItem?.mediaId,
          "mediaItemCount" to player.mediaItemCount,
          "currentMediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "playbackSuppressionReason" to playbackSuppressionReason,
          "positionMs" to player.currentPosition,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
      val previousMediaId = lastKnownMediaId.takeIf { it != mediaItem?.mediaId }
      lastKnownMediaId = mediaItem?.mediaId
      tap.markDiscontinuity("media_item_transition:$reason")
      if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
        seekToQueuedStartPosition(
          player,
          mediaItem?.mediaId,
          "media_item_transition",
          sourceGeneration
        )
      }
      emitPlaybackStatus("media_item_transition")
      recordPlaybackLedgerEvent(
        "media_item_transition",
        player,
        mapOf(
          "currentMediaId" to mediaItem?.mediaId,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "previousMediaId" to previousMediaId,
          "reason" to reason
        ),
        sourceGeneration
      )
      val startedPayload = mapOf(
        "currentMediaId" to mediaItem?.mediaId,
        "currentIndex" to player.currentMediaItemIndex,
        "durationMs" to player.duration.takeIf { it != C.TIME_UNSET },
        "positionMs" to max(0L, player.currentPosition),
        "reason" to reason,
        "sourceGeneration" to sourceGeneration
      )
      recordPlaybackLedgerEvent("item_started", player, startedPayload, sourceGeneration)
      callbacks?.emitProbeEvent?.invoke("item_started", startedPayload)
      callbacks?.emitProbeEvent?.invoke(
        "media_item_transition",
        mapOf(
          "mediaId" to mediaItem?.mediaId,
          "mediaItemCount" to player.mediaItemCount,
          "mediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "positionMs" to player.currentPosition,
          "reason" to reason,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onPlaybackParametersChanged(playbackParameters: PlaybackParameters) {
      tap.markDiscontinuity("playback_parameters_changed")
    }

    override fun onPositionDiscontinuity(
      oldPosition: Player.PositionInfo,
      newPosition: Player.PositionInfo,
      reason: Int
    ) {
      tap.markDiscontinuity("position_discontinuity:$reason")
      if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
        recordMediaItemCompleted(
          player,
          oldPosition.mediaItem?.mediaId,
          oldPosition.mediaItemIndex,
          oldPosition.positionMs,
          oldPosition.mediaItem?.mediaMetadata?.durationMs ?: C.TIME_UNSET,
          "auto_transition",
          sourceGeneration
        )
        seekToQueuedStartPosition(
          player,
          newPosition.mediaItem?.mediaId,
          "position_discontinuity",
          sourceGeneration
        )
      } else if (reason == Player.DISCONTINUITY_REASON_SEEK) {
        recordPodcastProgressSnapshot(
          "seek",
          player,
          mediaId = newPosition.mediaItem?.mediaId,
          positionMs = newPosition.positionMs,
          durationMs = newPosition.mediaItem?.mediaMetadata?.durationMs ?: C.TIME_UNSET,
          durable = true
        )
      }
      recordPlaybackLedgerEvent(
        "position_discontinuity",
        player,
        mapOf(
          "oldMediaId" to oldPosition.mediaItem?.mediaId,
          "oldMediaItemIndex" to oldPosition.mediaItemIndex,
          "oldPositionMs" to oldPosition.positionMs,
          "newMediaId" to newPosition.mediaItem?.mediaId,
          "newMediaItemIndex" to newPosition.mediaItemIndex,
          "newPositionMs" to newPosition.positionMs,
          "reason" to reason
        ),
        sourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke(
        "position_discontinuity",
        mapOf(
          "oldMediaId" to oldPosition.mediaItem?.mediaId,
          "oldMediaItemIndex" to oldPosition.mediaItemIndex,
          "oldPositionMs" to oldPosition.positionMs,
          "newMediaId" to newPosition.mediaItem?.mediaId,
          "newMediaItemIndex" to newPosition.mediaItemIndex,
          "newPositionMs" to newPosition.positionMs,
          "reason" to reason,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
    }

    override fun onPlayerError(error: PlaybackException) {
      val isActivePlayer = this@LumoraMedia3AudioPlaybackService.player === player
      val isRetriable = Media3PlaybackRecoveryPolicy.isRetriable(error.errorCode)
      val recoveryOutcome = if (isActivePlayer) {
        recoveryPolicy?.onPlayerError(error.errorCode)
          ?: Media3PlaybackRecoveryOutcome.EMIT_TERMINAL
      } else {
        null
      }
      val recoveryScheduled =
        recoveryOutcome == Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY
      Log.e(
        LOG_TAG,
        "Media3 player error code=${error.errorCodeName} index=${player.currentMediaItemIndex} " +
          "sourceGeneration=$sourceGeneration recoveryScheduled=$recoveryScheduled"
      )
      emitPlaybackStatus("player_error")
      recordPlaybackLedgerEvent(
        "player_error",
        player,
        mapOf(
          "errorCode" to error.errorCode,
          "errorCodeName" to error.errorCodeName,
          "errorCauseClass" to error.cause?.javaClass?.name,
          "errorClass" to error::class.java.name,
          "recoveryScheduled" to recoveryScheduled
        ),
        sourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke(
        "player_error",
        mapOf(
          "errorCode" to error.errorCode,
          "errorCodeName" to error.errorCodeName,
          "errorCauseClass" to error.cause?.javaClass?.name,
          "mediaId" to player.currentMediaItem?.mediaId,
          "mediaItemCount" to player.mediaItemCount,
          "currentMediaItemIndex" to player.currentMediaItemIndex,
          "nextMediaItemIndex" to player.nextMediaItemIndex,
          "recoveryScheduled" to recoveryScheduled,
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tap.tapGeneration
        )
      )
      if (recoveryScheduled) {
        val payload = mapOf(
          "errorCode" to error.errorCode,
          "errorCodeName" to error.errorCodeName,
          "mediaId" to player.currentMediaItem?.mediaId,
          "positionMs" to max(0L, player.currentPosition),
          "sourceGeneration" to sourceGeneration
        )
        recordPlaybackLedgerEvent("player_recovery_scheduled", player, payload, sourceGeneration)
        callbacks?.emitProbeEvent?.invoke("player_recovery_scheduled", payload)
        mainHandler.post {
          recoverPlaybackAfterError(
            player,
            sourceGeneration,
            error.errorCode,
            error.errorCodeName
          )
        }
      } else {
        val reason = when {
          !isActivePlayer -> "stale_player"
          !isRetriable -> "non_retriable"
          recoveryPolicy == null -> "policy_unavailable"
          else -> "attempt_exhausted"
        }
        val payload = mapOf(
          "errorCode" to error.errorCode,
          "errorCodeName" to error.errorCodeName,
          "reason" to reason,
          "sourceGeneration" to sourceGeneration
        )
        recordPlaybackLedgerEvent("player_recovery_skipped", player, payload, sourceGeneration)
        callbacks?.emitProbeEvent?.invoke("player_recovery_skipped", payload)
        if (isActivePlayer && recoveryOutcome == Media3PlaybackRecoveryOutcome.EMIT_TERMINAL) {
          emitTerminalPlaybackFailure(
            activePlayer = player,
            errorCode = error.errorCode,
            errorCodeName = error.errorCodeName
          )
        }
      }
    }
  }

  private fun recoverPlaybackAfterError(
    failedPlayer: ExoPlayer,
    failedSourceGeneration: Int,
    errorCode: Int,
    errorCodeName: String
  ) {
    if (player !== failedPlayer || sourceGeneration != failedSourceGeneration) {
      callbacks?.emitProbeEvent?.invoke(
        "player_recovery_skipped",
        mapOf(
          "errorCodeName" to errorCodeName,
          "reason" to "stale_player",
          "sourceGeneration" to failedSourceGeneration
        )
      )
      return
    }
    val request = activeRequest
    if (request == null || failedPlayer.mediaItemCount == 0) {
      val payload = mapOf(
        "errorCodeName" to errorCodeName,
        "reason" to if (request == null) "request_missing" else "queue_empty",
        "sourceGeneration" to failedSourceGeneration
      )
      recordPlaybackLedgerEvent("player_recovery_skipped", failedPlayer, payload, failedSourceGeneration)
      callbacks?.emitProbeEvent?.invoke("player_recovery_skipped", payload)
      finishFailedRecovery(
        activePlayer = failedPlayer,
        errorCode = errorCode,
        errorCodeName = errorCodeName
      )
      return
    }

    val snapshot = snapshotForRecovery(failedPlayer)
    if (snapshot == null) {
      finishFailedRecovery(
        activePlayer = failedPlayer,
        errorCode = errorCode,
        errorCodeName = errorCodeName
      )
      return
    }
    val currentIndex = snapshot.mediaItemIndex
    val startedPayload = mapOf(
      "errorCodeName" to errorCodeName,
      "mediaId" to failedPlayer.currentMediaItem?.mediaId,
      "mediaItemIndex" to currentIndex,
      "positionMs" to snapshot.positionMs,
      "sourceGeneration" to failedSourceGeneration
    )
    recordPlaybackLedgerEvent(
      "player_recovery_started",
      failedPlayer,
      startedPayload,
      failedSourceGeneration
    )
    callbacks?.emitProbeEvent?.invoke("player_recovery_started", startedPayload)

    try {
      startPlayback(request, snapshot)
      val recoveryOutcome = recoveryPolicy?.onRecoveryRebuildFinished(true)
        ?: Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED
      val recoveredPlayer = player
      val completedPayload = mapOf(
        "mediaId" to recoveredPlayer?.currentMediaItem?.mediaId,
        "mediaItemCount" to (recoveredPlayer?.mediaItemCount ?: 0),
        "mediaItemIndex" to (recoveredPlayer?.currentMediaItemIndex ?: currentIndex),
        "positionMs" to (recoveredPlayer?.currentPosition ?: snapshot.positionMs),
        "sourceGeneration" to failedSourceGeneration
      )
      if (recoveryOutcome == Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED) {
        recordPlaybackLedgerEvent(
          "player_recovery_completed",
          recoveredPlayer,
          completedPayload,
          failedSourceGeneration
        )
        callbacks?.emitProbeEvent?.invoke("player_recovery_completed", completedPayload)
      }
    } catch (recoveryError: Throwable) {
      Log.e(
        LOG_TAG,
        "Media3 player recovery failed errorClass=${recoveryError.javaClass.name} " +
          "sourceGeneration=$failedSourceGeneration"
      )
      val failedPayload = mapOf(
        "errorClass" to recoveryError.javaClass.name,
        "sourceGeneration" to failedSourceGeneration
      )
      recordPlaybackLedgerEvent("player_recovery_failed", player, failedPayload, failedSourceGeneration)
      callbacks?.emitProbeEvent?.invoke("player_recovery_failed", failedPayload)
      finishFailedRecovery(
        activePlayer = player,
        errorCode = errorCode,
        errorCodeName = errorCodeName,
        fallbackSnapshot = snapshot
      )
    }
  }

  private fun finishFailedRecovery(
    activePlayer: ExoPlayer?,
    errorCode: Int,
    errorCodeName: String,
    fallbackSnapshot: Media3AudioRecoverySnapshot? = null
  ) {
    val recoveryOutcome = recoveryPolicy?.onRecoveryRebuildFinished(false)
      ?: Media3PlaybackRecoveryOutcome.EMIT_TERMINAL
    if (recoveryOutcome == Media3PlaybackRecoveryOutcome.EMIT_TERMINAL) {
      emitTerminalPlaybackFailure(
        activePlayer = activePlayer,
        errorCode = errorCode,
        errorCodeName = errorCodeName,
        fallbackSnapshot = fallbackSnapshot
      )
    }
  }

  private fun snapshotForRecovery(activePlayer: ExoPlayer): Media3AudioRecoverySnapshot? {
    if (activePlayer.mediaItemCount <= 0) return null
    val currentIndex = activePlayer.currentMediaItemIndex
      .coerceIn(0, activePlayer.mediaItemCount - 1)
    return Media3AudioRecoverySnapshot(
      mediaItems = List(activePlayer.mediaItemCount) { index -> activePlayer.getMediaItemAt(index) },
      mediaItemIndex = currentIndex,
      positionMs = max(0L, activePlayer.currentPosition),
      playbackRate = activePlayer.playbackParameters.speed,
      playWhenReady = activePlayer.playWhenReady,
      queuedStartPositions = queuedStartPositionMsByMediaId.toMap()
    )
  }

  private fun emitTerminalPlaybackFailure(
    activePlayer: ExoPlayer?,
    errorCode: Int,
    errorCodeName: String,
    fallbackSnapshot: Media3AudioRecoverySnapshot? = null
  ) {
    if (terminalPlaybackState != null) return
    val snapshot = activePlayer?.let(::snapshotForRecovery) ?: fallbackSnapshot
    val classification = Media3PlaybackErrorClassifier.classify(errorCode)
    terminalPlaybackState = Media3TerminalPlaybackState(
      snapshot = snapshot,
      recoverable = classification.recoverable
    )
    val payload = mapOf(
      "category" to classification.category,
      "recoverable" to classification.recoverable,
      "positionMs" to (snapshot?.positionMs ?: max(0L, activePlayer?.currentPosition ?: 0L)),
      "mediaId" to activePlayer?.currentMediaItem?.mediaId,
      "errorCode" to errorCode,
      "errorCodeName" to errorCodeName,
      "sourceGeneration" to sourceGeneration
    )
    recordPlaybackLedgerEvent("playback_failed", activePlayer, payload, sourceGeneration)
    callbacks?.emitProbeEvent?.invoke("playback_failed", payload)
  }

  private fun canResumeTerminalFailure(): Boolean {
    val terminalState = terminalPlaybackState
    return Media3TerminalResumePolicy.shouldRebuild(
      hasActiveRequest = activeRequest != null,
      hasTerminalSnapshot = terminalState?.snapshot != null,
      isRecoverable = terminalState?.recoverable == true,
      hasMediaSession = mediaSession != null
    )
  }

  private fun resumePlaybackAfterTerminalFailure(): Boolean {
    val terminalState = terminalPlaybackState ?: return false
    if (!canResumeTerminalFailure()) return true
    val request = activeRequest ?: return false
    val snapshot = terminalState.snapshot ?: return true
    terminalPlaybackState = null
    recoveryPolicy = Media3PlaybackRecoveryPolicy()
    val retrySnapshot = snapshot.copy(playWhenReady = true)
    callbacks?.emitProbeEvent?.invoke(
      "player_manual_retry_started",
      mapOf(
        "mediaId" to retrySnapshot.mediaItems.getOrNull(retrySnapshot.mediaItemIndex)?.mediaId,
        "positionMs" to retrySnapshot.positionMs,
        "sourceGeneration" to request.sourceGeneration
      )
    )
    return try {
      startPlayback(request, retrySnapshot)
      callbacks?.emitProbeEvent?.invoke(
        "player_manual_retry_completed",
        mapOf(
          "mediaId" to player?.currentMediaItem?.mediaId,
          "positionMs" to (player?.currentPosition ?: retrySnapshot.positionMs),
          "sourceGeneration" to request.sourceGeneration
        )
      )
      true
    } catch (error: Throwable) {
      terminalPlaybackState = terminalState
      callbacks?.emitProbeEvent?.invoke(
        "player_manual_retry_failed",
        mapOf(
          "errorClass" to error.javaClass.name,
          "positionMs" to snapshot.positionMs,
          "sourceGeneration" to request.sourceGeneration
        )
      )
      true
    }
  }

  private fun isRemoteUri(uri: String): Boolean {
    val scheme = Uri.parse(uri).scheme ?: return false
    return scheme.equals("http", ignoreCase = true) ||
      scheme.equals("https", ignoreCase = true)
  }

  @OptIn(markerClass = [UnstableApi::class])
  private fun buildMediaSourceFactory(
    context: Context,
    request: Media3AudioPlaybackRequest
  ): DefaultMediaSourceFactory {
    val httpFactory = DefaultHttpDataSource.Factory()
      .setConnectTimeoutMs(Media3NetworkPolicy.CONNECT_TIMEOUT_MS)
      .setReadTimeoutMs(Media3NetworkPolicy.READ_TIMEOUT_MS)
    val upstreamFactory = DefaultDataSource.Factory(context, httpFactory)
    if (!isRemoteUri(request.uri)) {
      callbacks?.emitProbeEvent?.invoke(
        "cache_bypassed",
        mapOf("sourceGeneration" to request.sourceGeneration)
      )
      return DefaultMediaSourceFactory(upstreamFactory)
    }

    val cache = Media3PodcastPlaybackCache.getOrCreate(context)
    if (cache == null) {
      callbacks?.emitProbeEvent?.invoke(
        "cache_unavailable",
        mapOf("sourceGeneration" to request.sourceGeneration)
      )
      return DefaultMediaSourceFactory(upstreamFactory)
    }

    callbacks?.emitProbeEvent?.invoke(
      "cache_enabled",
      mapOf("sourceGeneration" to request.sourceGeneration)
    )

    val cacheDataSourceFactory = CacheDataSource.Factory()
      .setCache(cache)
      .setUpstreamDataSourceFactory(upstreamFactory)
      .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    return DefaultMediaSourceFactory(cacheDataSourceFactory)
  }

  private fun buildMediaItem(item: Media3AudioQueueItem): MediaItem {
    val metadataBuilder = MediaMetadata.Builder()
      .setTitle(item.title?.takeIf { it.isNotBlank() } ?: "Podcast Episode")
      .setArtist(item.artist?.takeIf { it.isNotBlank() } ?: "LumoraLingo Podcast")
      .setMediaType(MediaMetadata.MEDIA_TYPE_PODCAST_EPISODE)

    item.artworkUrl
      ?.takeIf { it.isNotBlank() }
      ?.let { metadataBuilder.setArtworkUri(Uri.parse(it)) }
    item.durationMs?.let { metadataBuilder.setDurationMs(it) }

    val mediaItemBuilder = MediaItem.Builder()
      .setMediaId(item.episodeId?.takeIf { it.isNotBlank() } ?: item.uri)
      .setUri(item.uri)
      .setMediaMetadata(metadataBuilder.build())

    if (isRemoteUri(item.uri)) {
      mediaItemBuilder.setCustomCacheKey(
        Media3PodcastCacheKey.resolve(
          item.episodeId,
          Media3PodcastPlaybackCache.cacheKeyForUri(item.uri)
        )
      )
    }

    return mediaItemBuilder.build()
  }

  private fun mediaItemIdForQueueItem(item: Media3AudioQueueItem): String {
    return item.episodeId?.takeIf { it.isNotBlank() } ?: item.uri
  }

  private fun queuedStartPositionsFor(
    items: List<Media3AudioQueueItem>
  ): Map<String, Long> {
    val positions = mutableMapOf<String, Long>()
    items.forEach { item ->
      val startPositionMs = item.startPositionMs?.takeIf { it > 0 } ?: return@forEach
      positions[mediaItemIdForQueueItem(item)] = startPositionMs
    }
    return positions
  }

  private fun registerQueuedStartPositions(items: List<Media3AudioQueueItem>) {
    queuedStartPositionMsByMediaId.putAll(queuedStartPositionsFor(items))
  }

  private fun seekToQueuedStartPosition(
    activePlayer: ExoPlayer,
    mediaId: String?,
    reason: String,
    eventSourceGeneration: Int
  ) {
    val safeMediaId = mediaId?.takeIf { it.isNotBlank() } ?: return
    val startPositionMs = queuedStartPositionMsByMediaId[safeMediaId]?.takeIf { it > 0 }
      ?: return
    queuedStartPositionMsByMediaId.remove(safeMediaId)

    val currentPositionMs = max(0L, activePlayer.currentPosition.takeIf { it != C.TIME_UNSET } ?: 0L)
    if (currentPositionMs >= startPositionMs - QUEUED_RESUME_SEEK_TOLERANCE_MS) {
      return
    }

    activePlayer.seekTo(activePlayer.currentMediaItemIndex, startPositionMs)
    val payload = mapOf(
      "mediaId" to safeMediaId,
      "mediaItemIndex" to activePlayer.currentMediaItemIndex,
      "positionMs" to currentPositionMs,
      "resumePositionMs" to startPositionMs,
      "reason" to reason,
      "sourceGeneration" to eventSourceGeneration
    )
    recordPlaybackLedgerEvent("queued_resume_seek", activePlayer, payload, eventSourceGeneration)
    callbacks?.emitProbeEvent?.invoke("queued_resume_seek", payload)
  }

  private fun startStatusUpdates() {
    mainHandler.removeCallbacks(statusRunnable)
    emitPlaybackStatus("started")
    mainHandler.postDelayed(statusRunnable, STATUS_UPDATE_INTERVAL_MS)
  }

  private fun stopStatusUpdates() {
    mainHandler.removeCallbacks(statusRunnable)
  }

  private fun maybeRecordProgressCheckpoint(activePlayer: ExoPlayer) {
    if (!activePlayer.isPlaying) return
    val now = SystemClock.elapsedRealtime()
    if (now - lastProgressLedgerAtElapsedMs < PROGRESS_LEDGER_INTERVAL_MS) return
    lastProgressLedgerAtElapsedMs = now
    recordPlaybackLedgerEvent("progress_checkpoint", activePlayer)
    recordPodcastProgressSnapshot("playing_checkpoint", activePlayer)
  }

  private fun recordMediaItemCompleted(
    activePlayer: ExoPlayer,
    mediaId: String?,
    mediaItemIndex: Int,
    positionMs: Long,
    durationMs: Long,
    reason: String,
    eventSourceGeneration: Int
  ) {
    if (mediaId.isNullOrBlank()) return
    val safePositionMs = max(0L, positionMs.takeIf { it != C.TIME_UNSET } ?: 0L)
    val safeDurationMs = durationMs.takeIf { it != C.TIME_UNSET && it >= 0L }
      ?: activePlayer.duration.takeIf { it != C.TIME_UNSET && it >= 0L }
    val payload = mapOf(
      "currentMediaId" to mediaId,
      "currentIndex" to mediaItemIndex,
      "durationMs" to safeDurationMs,
      "positionMs" to safePositionMs,
      "reason" to reason,
      "sourceGeneration" to eventSourceGeneration
    )
    PodcastProgressSnapshotStore.recordCompletion(
      applicationContext,
      currentSyncScopeId,
      mediaId,
      reason,
      safePositionMs,
      safeDurationMs,
      nativeRunId,
      eventSourceGeneration,
      activePlayer.playbackParameters.speed
    )
    recordPlaybackLedgerEvent("item_completed", activePlayer, payload, eventSourceGeneration)
    callbacks?.emitProbeEvent?.invoke("item_completed", payload)
  }

  private fun recordPodcastProgressSnapshot(
    reason: String,
    activePlayer: ExoPlayer? = player,
    mediaId: String? = activePlayer?.currentMediaItem?.mediaId,
    positionMs: Long = activePlayer?.currentPosition ?: 0L,
    durationMs: Long? = activePlayer?.duration,
    durable: Boolean = false
  ) {
    if (nativeRunId.isBlank() || sourceGeneration <= 0) return
    PodcastProgressSnapshotStore.recordProgress(
      applicationContext,
      currentSyncScopeId,
      mediaId,
      reason,
      activePlayer?.isPlaying == true,
      max(0L, positionMs.takeIf { it != C.TIME_UNSET } ?: 0L),
      durationMs?.takeIf { it != C.TIME_UNSET && it >= 0L },
      nativeRunId,
      sourceGeneration,
      activePlayer?.playbackParameters?.speed,
      currentStartedFromFinished,
      currentReplayRunId,
      durable
    )
  }

  private fun recordPlaybackLedgerEvent(
    type: String,
    activePlayer: ExoPlayer? = player,
    payload: Map<String, Any?> = emptyMap(),
    eventSourceGeneration: Int = sourceGeneration
  ) {
    if (nativeRunId.isBlank() || eventSourceGeneration <= 0) return
    val durationMs = activePlayer?.duration?.takeIf { it != C.TIME_UNSET }
    val eventPayload = mutableMapOf<String, Any?>()
    eventPayload["syncScopeId"] = currentSyncScopeId
    if (activePlayer != null) {
      eventPayload["currentIndex"] = activePlayer.currentMediaItemIndex
      eventPayload["currentMediaId"] = activePlayer.currentMediaItem?.mediaId
      eventPayload["durationMs"] = durationMs
      eventPayload["isPlaying"] = activePlayer.isPlaying
      eventPayload["mediaItemCount"] = activePlayer.mediaItemCount
      eventPayload["playbackState"] = activePlayer.playbackState
      eventPayload["playWhenReady"] = activePlayer.playWhenReady
      eventPayload["positionMs"] = max(0L, activePlayer.currentPosition)
    }
    eventPayload.putAll(payload)
    Media3PlaybackLedger.record(
      applicationContext,
      nativeRunId,
      eventSourceGeneration,
      type,
      eventPayload
    )
  }

  private fun emitPlaybackStatus(reason: String) {
    val activePlayer = player ?: return
    val durationMs = activePlayer.duration.takeIf { it != C.TIME_UNSET } ?: 0L
    val positionMs = max(0L, activePlayer.currentPosition)
    val playbackState = activePlayer.playbackState
    val currentMediaItem = activePlayer.currentMediaItem
    callbacks?.emitStatus?.invoke(
      mapOf(
        "duration" to (durationMs.toDouble() / 1000.0),
        "durationMillis" to durationMs,
        "isBuffering" to (playbackState == Player.STATE_BUFFERING),
        "isLoaded" to true,
        "mediaId" to currentMediaItem?.mediaId,
        "mediaItemIndex" to activePlayer.currentMediaItemIndex,
        "playbackState" to playbackState,
        "playing" to activePlayer.isPlaying,
        "positionMillis" to positionMs,
        "reason" to reason,
        "syncScopeId" to currentSyncScopeId,
        "sourceGeneration" to sourceGeneration,
        "currentTime" to (positionMs.toDouble() / 1000.0),
        "didJustFinish" to (playbackState == Player.STATE_ENDED)
      )
    )
  }

  private fun releasePlayback(
    emitStopped: Boolean,
    clearRecoveryState: Boolean = true
  ) {
    val activePlayer = player
    val activeListener = listener
    val activeSession = mediaSession
    val activeTap = tap
    val stoppedSourceGeneration = sourceGeneration
    recordPodcastProgressSnapshot("release", activePlayer, durable = true)

    player = null
    listener = null
    mediaSession = null
    tap = null
    sourceGeneration = 0
    nativeRunId = ""
    currentSyncScopeId = null
    currentReplayRunId = null
    currentStartedFromFinished = false
    lastProgressLedgerAtElapsedMs = 0L
    lastKnownMediaId = null
    queuedStartPositionMsByMediaId.clear()
    if (clearRecoveryState) {
      activeRequest = null
      recoveryPolicy = null
      terminalPlaybackState = null
    }
    stopStatusUpdates()

    if (activePlayer != null && activeListener != null) {
      activePlayer.removeListener(activeListener)
    }
    if (activeSession != null) {
      if (isSessionAdded(activeSession)) {
        removeSession(activeSession)
      }
      activeSession.release()
    }
    activePlayer?.release()
    activeTap?.stop()

    if (emitStopped && stoppedSourceGeneration > 0) {
      callbacks?.emitProbeEvent?.invoke(
        "stopped",
        mapOf("sourceGeneration" to stoppedSourceGeneration)
      )
    }
  }

  companion object {
    private const val LOG_TAG = "LumoraMedia3Audio"
    private const val PROGRESS_LEDGER_INTERVAL_MS = 30_000L
    private const val QUEUED_RESUME_SEEK_TOLERANCE_MS = 500L
    private const val STATUS_UPDATE_INTERVAL_MS = 500L
  }
}

@OptIn(markerClass = [UnstableApi::class])
private class TappedRenderersFactory(
  context: Context,
  private val tap: Media3PcmTap
) : DefaultRenderersFactory(context) {
  override fun buildAudioSink(
    context: Context,
    enableFloatOutput: Boolean,
    enableAudioTrackPlaybackParams: Boolean
  ): AudioSink? {
    val delegate = DefaultAudioSink.Builder(context)
      .setEnableFloatOutput(false)
      .setEnableAudioTrackPlaybackParams(false)
      .build()
    return TappedAudioSink(delegate, tap)
  }
}

@OptIn(markerClass = [UnstableApi::class])
private class TappedAudioSink(
  sink: AudioSink,
  private val tap: Media3PcmTap
) : ForwardingAudioSink(sink) {
  override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
    super.configure(inputFormat, specifiedBufferSize, outputChannels)
    tap.configure(inputFormat)
  }

  override fun handleBuffer(
    buffer: ByteBuffer,
    presentationTimeUs: Long,
    encodedAccessUnitCount: Int
  ): Boolean {
    val beforePosition = buffer.position()
    val handledFully = super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
    val afterPosition = buffer.position()
    tap.captureConsumed(buffer, presentationTimeUs, beforePosition, afterPosition)
    return handledFully
  }

  override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
    tap.setOutputStreamOffsetUs(outputStreamOffsetUs)
    super.setOutputStreamOffsetUs(outputStreamOffsetUs)
  }

  override fun handleDiscontinuity() {
    tap.markDiscontinuity("audio_sink_discontinuity")
    super.handleDiscontinuity()
  }

  override fun flush() {
    tap.markDiscontinuity("audio_sink_flush")
    super.flush()
  }

  override fun reset() {
    tap.markDiscontinuity("audio_sink_reset")
    super.reset()
  }

  override fun release() {
    tap.markDiscontinuity("audio_sink_release")
    super.release()
  }

  override fun supportsFormat(format: Format): Boolean {
    if (isEncodedAudio(format)) return false
    return super.supportsFormat(format)
  }

  override fun getFormatSupport(format: Format): Int {
    if (isEncodedAudio(format)) return AudioSink.SINK_FORMAT_UNSUPPORTED
    return super.getFormatSupport(format)
  }

  override fun getFormatOffloadSupport(format: Format): AudioOffloadSupport {
    return AudioOffloadSupport.DEFAULT_UNSUPPORTED
  }

  override fun enableTunnelingV21() {
    tap.markDiscontinuity("tunneling_blocked")
    super.disableTunneling()
  }

  @RequiresApi(29)
  override fun setOffloadMode(offloadMode: Int) {
    super.setOffloadMode(AudioSink.OFFLOAD_MODE_DISABLED)
  }

  private fun isEncodedAudio(format: Format): Boolean {
    val mimeType = format.sampleMimeType ?: return false
    return mimeType.startsWith("audio/") && mimeType != MimeTypes.AUDIO_RAW
  }
}

@OptIn(markerClass = [UnstableApi::class])
private class Media3PcmTap(
  val sourceGeneration: Int,
  emitPcm: Boolean,
  private val emitChunk: (Map<String, Any?>) -> Unit,
  private val emitProbeEvent: (String, Map<String, Any?>) -> Unit
) {
  private val queue = LinkedBlockingDeque<TapWorkItem>(MAX_QUEUE_PACKETS)
  private val queueLock = Any()
  private val worker = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "LumoraMedia3PcmTap").apply { isDaemon = true }
  }
  private val workerFuture: Future<*>
  private val formatLock = Any()
  private val bufferLock = Any()
  private val tapGenerationCounter = AtomicInteger(0)
  private val copiedByteCount = AtomicLong(0)
  private val droppedPacketCount = AtomicLong(0)
  private val emittedChunkCount = AtomicLong(0)
  private val emittedFrameCount = AtomicLong(0)
  private val packetSequence = AtomicLong(0)
  private val chunkSequence = AtomicLong(0)
  private val unsupportedPacketCount = AtomicLong(0)
  @Volatile private var emitPcm = emitPcm
  @Volatile private var running = true
  @Volatile private var outputStreamOffsetUs = 0L
  @Volatile private var tapFormat: TapFormat? = null
  private var bufferKey: BufferKey? = null
  private var bufferFirstPosition = 0
  private val chunkAccumulator = Media3PcmChunkAccumulator(
    maxFrames = MAX_OUTPUT_CHUNK_FRAMES,
    sampleRate = TARGET_SAMPLE_RATE,
    emit = emit@ { chunk ->
      if (!running) return@emit
      val frameCount = chunk.pcm16Mono.size / BYTES_PER_PCM_16_SAMPLE
      emittedChunkCount.incrementAndGet()
      emittedFrameCount.addAndGet(frameCount.toLong())
      emitChunk(
        mapOf(
          "byteLength" to chunk.pcm16Mono.size,
          "channelCount" to 1,
          "droppedPacketCount" to droppedPacketCount.get(),
          "frameCount" to frameCount,
          "mediaEndTime" to (chunk.mediaEndUs.toDouble() / MICROS_PER_SECOND),
          "mediaStartTime" to (chunk.mediaStartUs.toDouble() / MICROS_PER_SECOND),
          "pcm16Base64" to Base64.encodeToString(chunk.pcm16Mono, Base64.NO_WRAP),
          "sampleRate" to TARGET_SAMPLE_RATE,
          "sequence" to chunkSequence.getAndIncrement(),
          "sourceGeneration" to chunk.sourceGeneration,
          "tapGeneration" to chunk.tapGeneration
        )
      )
    }
  )

  val tapGeneration: Int
    get() = tapGenerationCounter.get()

  init {
    workerFuture = worker.submit { drainQueue() }
  }

  fun configure(format: Format) {
    val sampleRate = if (format.sampleRate == Format.NO_VALUE) 0 else format.sampleRate
    val channelCount = if (format.channelCount == Format.NO_VALUE) 0 else format.channelCount
    val pcmEncoding = format.pcmEncoding
    val nextFormat = if (
      format.sampleMimeType == MimeTypes.AUDIO_RAW &&
      pcmEncoding == C.ENCODING_PCM_16BIT &&
      sampleRate > 0 &&
      channelCount > 0
    ) {
      TapFormat(sampleRate = sampleRate, channelCount = channelCount, pcmEncoding = pcmEncoding)
    } else {
      null
    }

    synchronized(formatLock) {
      if (tapFormat != nextFormat) {
        tapFormat = nextFormat
        bumpGenerationLocked("format_changed")
      }
    }

    if (nextFormat == null) {
      emitProbeEvent(
        "unsupported_format",
        mapOf(
          "message" to "Only decoded PCM16 audio/raw is captured in the Phase 0 tap.",
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tapGeneration
        )
      )
    }
  }

  fun markDiscontinuity(reason: String) {
    synchronized(formatLock) {
      bumpGenerationLocked(reason)
    }
  }

  fun setEmitPcmEnabled(enabled: Boolean) {
    synchronized(formatLock) {
      if (emitPcm == enabled) return
      emitPcm = enabled
      bumpGenerationLocked(if (enabled) "pcm_enabled" else "pcm_disabled")
    }
  }

  fun setOutputStreamOffsetUs(offsetUs: Long) {
    outputStreamOffsetUs = offsetUs
    emitProbeEvent(
      "output_stream_offset",
      mapOf(
        "message" to "Media3 output stream offset updated.",
        "positionMs" to (offsetUs / 1000L),
        "sourceGeneration" to sourceGeneration,
        "tapGeneration" to tapGeneration
      )
    )
  }

  fun captureConsumed(
    buffer: ByteBuffer,
    presentationTimeUs: Long,
    beforePosition: Int,
    afterPosition: Int
  ) {
    if (presentationTimeUs == C.TIME_UNSET || afterPosition <= beforePosition) return

    val captureState = synchronized(formatLock) {
      if (!running || !emitPcm) return
      tapFormat?.let { format ->
        TapCaptureState(format = format, tapGeneration = tapGenerationCounter.get())
      }
    } ?: run {
      unsupportedPacketCount.incrementAndGet()
      return
    }
    val format = captureState.format
    val bytesPerInputFrame = format.channelCount * BYTES_PER_PCM_16_SAMPLE
    if (bytesPerInputFrame <= 0) return

    val consumedBytes = afterPosition - beforePosition
    val alignedBytes = consumedBytes - (consumedBytes % bytesPerInputFrame)
    if (alignedBytes <= 0) return

    val mediaPresentationTimeUs = max(0L, presentationTimeUs - outputStreamOffsetUs)
    val mediaStartUs = synchronized(bufferLock) {
      val nextBufferKey = BufferKey(
        identity = System.identityHashCode(buffer),
        limit = buffer.limit(),
        presentationTimeUs = mediaPresentationTimeUs
      )
      if (bufferKey != nextBufferKey || beforePosition < bufferFirstPosition) {
        bufferKey = nextBufferKey
        bufferFirstPosition = beforePosition
      }
      val offsetBytes = max(0, beforePosition - bufferFirstPosition)
      val offsetFrames = offsetBytes / bytesPerInputFrame
      mediaPresentationTimeUs + framesToDurationUs(offsetFrames, format.sampleRate)
    }
    val inputFrameCount = alignedBytes / bytesPerInputFrame
    val mediaEndUs = mediaStartUs + framesToDurationUs(inputFrameCount, format.sampleRate)
    val bytes = ByteArray(alignedBytes)
    val copy = buffer.duplicate()
    copy.position(beforePosition)
    copy.limit(beforePosition + alignedBytes)
    copy.get(bytes)

    copiedByteCount.addAndGet(alignedBytes.toLong())
    offerPacket(
      TapPacket(
        bytes = bytes,
        channelCount = format.channelCount,
        mediaEndUs = mediaEndUs,
        mediaStartUs = mediaStartUs,
        sampleRate = format.sampleRate,
        sequence = packetSequence.getAndIncrement(),
        sourceGeneration = sourceGeneration,
        tapGeneration = captureState.tapGeneration
      )
    )
  }

  fun snapshotStats(): Map<String, Any> = mapOf(
    "copiedByteCount" to copiedByteCount.get(),
    "droppedPacketCount" to droppedPacketCount.get(),
    "emittedChunkCount" to emittedChunkCount.get(),
    "emittedFrameCount" to emittedFrameCount.get(),
    "queuedPacketCount" to queue.count { it is TapPacket },
    "sourceGeneration" to sourceGeneration,
    "tapGeneration" to tapGeneration,
    "unsupportedPacketCount" to unsupportedPacketCount.get()
  )

  fun stop() {
    running = false
    workerFuture.cancel(true)
    worker.shutdownNow()
    synchronized(queueLock) {
      queue.clear()
    }
  }

  private fun bumpGenerationLocked(reason: String) {
    synchronized(bufferLock) {
      bufferKey = null
      bufferFirstPosition = 0
    }
    val nextGeneration = tapGenerationCounter.incrementAndGet()
    synchronized(queueLock) {
      queue.clear()
      check(
        queue.offer(
          TapDiscontinuity(
            reason = reason,
            sourceGeneration = sourceGeneration,
            tapGeneration = nextGeneration
          )
        )
      )
    }
  }

  private fun offerPacket(packet: TapPacket) {
    var dropped = false
    val queued = synchronized(formatLock) {
      if (
        !running ||
        !emitPcm ||
        packet.tapGeneration != tapGenerationCounter.get()
      ) {
        false
      } else {
        synchronized(queueLock) {
          if (queue.offer(packet)) {
            true
          } else {
            val oldestPacket = queue.firstOrNull { it is TapPacket }
            if (oldestPacket == null) {
              false
            } else {
              queue.remove(oldestPacket)
              dropped = true
              queue.offer(packet)
            }
          }
        }
      }
    }
    if (dropped || !queued) {
      droppedPacketCount.incrementAndGet()
    }
  }

  private fun drainQueue() {
    while (running) {
      try {
        val work = queue.poll(250, TimeUnit.MILLISECONDS) ?: continue
        when (work) {
          is TapPacket -> processPacket(work)
          is TapDiscontinuity -> processDiscontinuity(work)
        }
      } catch (_: InterruptedException) {
        if (!running) return
      } catch (error: Throwable) {
        emitProbeEvent(
          "tap_worker_error",
          mapOf(
            "message" to (error.message ?: "PCM tap worker error"),
            "sourceGeneration" to sourceGeneration,
            "tapGeneration" to tapGeneration
          )
        )
      }
    }
  }

  private fun processDiscontinuity(discontinuity: TapDiscontinuity) {
    chunkAccumulator.reset()
    emitProbeEvent(
      "tap_discontinuity",
      mapOf(
        "reason" to discontinuity.reason,
        "sourceGeneration" to discontinuity.sourceGeneration,
        "tapGeneration" to discontinuity.tapGeneration
      )
    )
  }

  private fun processPacket(packet: TapPacket) {
    if (!running) return
    val pcm16Mono = resampleToPcm16Mono(packet)
    if (pcm16Mono.isEmpty()) return

    chunkAccumulator.accept(
      Media3PcmChunkSegment(
        mediaStartUs = packet.mediaStartUs,
        pcm16Mono = pcm16Mono,
        sourceGeneration = packet.sourceGeneration,
        tapGeneration = packet.tapGeneration
      )
    )
  }

  private fun resampleToPcm16Mono(packet: TapPacket): ByteArray {
    val inputFrameSize = packet.channelCount * BYTES_PER_PCM_16_SAMPLE
    val inputFrameCount = packet.bytes.size / inputFrameSize
    if (inputFrameCount <= 0) return ByteArray(0)

    val outputFrameCount = max(
      1,
      ((inputFrameCount.toLong() * TARGET_SAMPLE_RATE) / packet.sampleRate).toInt()
    )
    val output = ByteArray(outputFrameCount * BYTES_PER_PCM_16_SAMPLE)

    for (outputFrame in 0 until outputFrameCount) {
      val inputFrame = min(
        inputFrameCount - 1,
        ((outputFrame.toLong() * packet.sampleRate) / TARGET_SAMPLE_RATE).toInt()
      )
      var sampleSum = 0
      for (channel in 0 until packet.channelCount) {
        val sampleOffset = ((inputFrame * packet.channelCount) + channel) * BYTES_PER_PCM_16_SAMPLE
        sampleSum += readLittleEndianPcm16(packet.bytes, sampleOffset)
      }
      val monoSample = (sampleSum / packet.channelCount).coerceIn(
        Short.MIN_VALUE.toInt(),
        Short.MAX_VALUE.toInt()
      )
      val outputOffset = outputFrame * BYTES_PER_PCM_16_SAMPLE
      output[outputOffset] = (monoSample and 0xff).toByte()
      output[outputOffset + 1] = ((monoSample shr 8) and 0xff).toByte()
    }

    return output
  }

  private fun readLittleEndianPcm16(bytes: ByteArray, offset: Int): Int {
    val low = bytes[offset].toInt() and 0xff
    val high = bytes[offset + 1].toInt()
    return (high shl 8) or low
  }

  private fun framesToDurationUs(frameCount: Int, sampleRate: Int): Long {
    if (frameCount <= 0 || sampleRate <= 0) return 0L
    return (frameCount.toLong() * MICROS_PER_SECOND) / sampleRate
  }

  private data class BufferKey(
    val identity: Int,
    val limit: Int,
    val presentationTimeUs: Long
  )

  private data class TapFormat(
    val channelCount: Int,
    val pcmEncoding: Int,
    val sampleRate: Int
  )

  private data class TapCaptureState(
    val format: TapFormat,
    val tapGeneration: Int
  )

  private sealed interface TapWorkItem

  private data class TapDiscontinuity(
    val reason: String,
    val sourceGeneration: Int,
    val tapGeneration: Int
  ) : TapWorkItem

  private data class TapPacket(
    val bytes: ByteArray,
    val channelCount: Int,
    val mediaEndUs: Long,
    val mediaStartUs: Long,
    val sampleRate: Int,
    val sequence: Long,
    val sourceGeneration: Int,
    val tapGeneration: Int
  ) : TapWorkItem

  companion object {
    private const val BYTES_PER_PCM_16_SAMPLE = 2
    private const val MAX_OUTPUT_CHUNK_FRAMES = 640
    private const val MAX_QUEUE_PACKETS = 24
    private const val MICROS_PER_SECOND = 1_000_000L
    private const val TARGET_SAMPLE_RATE = 16_000
  }
}

private fun emptyStats(): Map<String, Any> = mapOf(
  "copiedByteCount" to 0L,
  "droppedPacketCount" to 0L,
  "emittedChunkCount" to 0L,
  "emittedFrameCount" to 0L,
  "queuedPacketCount" to 0,
  "sourceGeneration" to 0,
  "tapGeneration" to 0,
  "unsupportedPacketCount" to 0L
)
