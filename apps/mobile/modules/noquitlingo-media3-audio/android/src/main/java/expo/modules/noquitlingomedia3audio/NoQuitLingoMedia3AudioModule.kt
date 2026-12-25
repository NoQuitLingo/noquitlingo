package expo.modules.noquitlingomedia3audio

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.HttpDataSource
import expo.modules.core.arguments.ReadableArguments
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.security.MessageDigest
import kotlin.math.max

class NoQuitLingoMedia3AudioModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("NoQuitLingoMedia3Audio")

    Events("onPcmChunk", "onProbeEvent", "onPlaybackStatus")

    Function("isAvailable") {
      true
    }

    Function("bindCacheOwner") { options: ReadableArguments ->
      runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.bindCacheOwner(
          resolveContext().applicationContext,
          options.getString("scope", null)?.takeIf { it.isNotBlank() }
        )
      }
    }

    AsyncFunction("start") { options: ReadableArguments ->
      val uri = options.getString("uri", "") ?: ""
      require(uri.isNotBlank()) { "An audio URI is required." }

      val startPositionSeconds = max(0.0, options.getDouble("startPositionSeconds", 0.0))
      val playbackRate = options.getDouble("playbackRate", 1.0).coerceIn(0.25, 4.0)
      val isPlaying = options.getBoolean("isPlaying", true)
      val emitPcm = options.getBoolean("emitPcm", true)
      val queueParse = parseQueue(options)

      runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.start(
          context = resolveContext().applicationContext,
          request = Media3AudioPlaybackRequest(
            uri = uri,
            initialFallbackUri = options.getString("initialFallbackUri", null)
              ?.trim()
              ?.takeIf { it.isNotEmpty() && it != uri },
            startPositionMs = (startPositionSeconds * MILLIS_PER_SECOND).toLong(),
            playbackRate = playbackRate,
            clientPlaybackGeneration = options.getDouble("playbackGeneration", 0.0)
              .toInt()
              .takeIf { it > 0 },
            isPlaying = isPlaying,
            emitPcm = emitPcm,
            localActivityTracking = options.getBoolean("localActivityTracking", false),
            mediaKind = options.getString("mediaKind", "podcast_episode")
              ?: "podcast_episode",
            mediaId = options.getString("mediaId", null),
            episodeId = options.getString("episodeId", null),
            bookId = options.getString("bookId", null),
            trackId = options.getString("trackId", null),
            trackIndex = options.getDouble("trackIndex", -1.0).toInt().takeIf { it >= 0 },
            mediaRevision = options.getString("mediaRevision", null),
            origin = options.getString("origin", null),
            startTimeMs = (options.getDouble("startTimeSeconds", 0.0) * MILLIS_PER_SECOND)
              .toLong()
              .takeIf { it > 0 },
            endTimeMs = (options.getDouble("endTimeSeconds", 0.0) * MILLIS_PER_SECOND)
              .toLong()
              .takeIf { it > 0 },
            syncScopeId = options.getString("syncScopeId", null),
            cacheOwnerScope = options.getString("cacheOwnerScope", null),
            cacheOwnerGeneration = options.getDouble("cacheOwnerGeneration", 0.0).toInt(),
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
        NoQuitLingoMedia3AudioPlaybackBridge.appendQueue(
          queueParse.items,
          options.getString("cacheOwnerScope", null),
          options.getDouble("cacheOwnerGeneration", 0.0).toInt()
        )
      }
    }

    AsyncFunction("updateCurrentMetadata") { options: ReadableArguments ->
      val episodeId = options.getString("episodeId", "") ?: ""
      require(episodeId.isNotBlank()) { "An episode ID is required for metadata updates." }
      val durationSeconds = options.getDouble("durationSeconds", 0.0)
      val playbackGeneration = options.getDouble("playbackGeneration", 0.0)
        .toInt()
        .takeIf { it > 0 }
      runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.updateCurrentMetadata(
          Media3CurrentMetadataUpdate(
            episodeId = episodeId,
            title = options.getString("title", null),
            artist = options.getString("artist", null),
            artworkUrl = options.getString("artworkUrl", null),
            durationMs = (durationSeconds * MILLIS_PER_SECOND)
              .toLong()
              .takeIf { it > 0 },
            clientPlaybackGeneration = playbackGeneration,
          ),
        )
      }
    }

    Function("pause") {
      runOnMain {
        NoQuitLingoMedia3AudioPlaybackBridge.pause()
      }
    }

    Function("resume") {
      runOnMain {
        NoQuitLingoMedia3AudioPlaybackBridge.resume()
      }
    }

    Function("seekTo") { seconds: Double ->
      val positionMs = (max(0.0, seconds) * MILLIS_PER_SECOND).toLong()
      runOnMain {
        NoQuitLingoMedia3AudioPlaybackBridge.seekTo(positionMs)
      }
    }

    Function("setPlaybackRate") { rate: Double ->
      val clampedRate = rate.coerceIn(0.25, 4.0).toFloat()
      runOnMain {
        NoQuitLingoMedia3AudioPlaybackBridge.setPlaybackRate(clampedRate)
      }
    }

    Function("setPcmEnabled") { enabled: Boolean ->
      runOnMain {
        NoQuitLingoMedia3AudioPlaybackBridge.setPcmEnabled(enabled)
      }
    }

    AsyncFunction("snapshotRecentReplayAudio") { options: ReadableArguments ->
      // Capture the service reference on its owner thread; copying and
      // encoding the frozen slice must not run on the player/main thread.
      val tap = runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.recentReplayTap(
          options.getString("cacheOwnerScope", null),
          options.getDouble("cacheOwnerGeneration", 0.0).toInt()
        )
      }
      tap?.snapshotRecentReplayAudio(
        options.getDouble("startSeconds", -1.0),
        options.getDouble("endSeconds", -1.0),
        options.getDouble("sourceGeneration", -1.0).toInt(),
        options.getDouble("tapGeneration", -1.0).toInt()
      )
    }

    Function("getStats") {
      runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.getStats()
      }
    }

    Function("getActualPlayingSnapshot") {
      // Only synchronized process-local scalars, never AV/ExoPlayer state. An
      // optional checkpoint must not block JS on the main-looper work queue.
      NoQuitLingoMedia3AudioPlaybackBridge.getActualPlayingSnapshot()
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

    AsyncFunction("getPendingMedia3AudiobookProgressSnapshots") {
      AudiobookProgressSnapshotStore.getPending(resolveContext().applicationContext)
    }

    AsyncFunction("ackMedia3AudiobookProgressSnapshots") { options: ReadableArguments ->
      val rawAcks = options.getList("acks", emptyList<Any>()) ?: emptyList<Any>()
      AudiobookProgressSnapshotStore.ack(resolveContext().applicationContext, rawAcks)
    }

    AsyncFunction("getPendingMedia3PodcastProgressSnapshots") {
      PodcastProgressSnapshotStore.getPending(resolveContext().applicationContext)
    }

    AsyncFunction("ackMedia3PodcastProgressSnapshots") { options: ReadableArguments ->
      val rawAcks = options.getList("acks", emptyList<Any>()) ?: emptyList<Any>()
      PodcastProgressSnapshotStore.ack(resolveContext().applicationContext, rawAcks)
    }

    AsyncFunction("getPendingPodcastActivity") { scope: String ->
      PodcastActivityStore.pending(resolveContext().applicationContext, scope)
    }

    AsyncFunction("ackPodcastActivity") { scope: String, ids: List<String> ->
      PodcastActivityStore.acknowledge(resolveContext().applicationContext, scope, ids)
    }

    AsyncFunction("getPlaybackCacheInfo") {
      Media3PodcastPlaybackCache.info(resolveContext().applicationContext)
    }

    AsyncFunction("clearPlaybackCache") {
      Media3PodcastPlaybackCache.clear(resolveContext().applicationContext)
    }

    AsyncFunction("exportPodcastClip") { options: ReadableArguments, promise: Promise ->
      val clipId = options.getDouble("clipId", 0.0).toLong()
      val sourceUri = options.getString("sourceUri", "") ?: ""
      val startSeconds = options.getDouble("startSeconds", -1.0)
      val endSeconds = options.getDouble("endSeconds", -1.0)
      PodcastClipExporter.export(
        context = resolveContext().applicationContext,
        clipId = clipId,
        sourceUri = sourceUri,
        startSeconds = startSeconds,
        endSeconds = endSeconds,
        promise = promise,
      )
    }

    AsyncFunction("stop") {
      runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.stop(resolveContext().applicationContext)
      }
    }

    OnDestroy {
      runOnMainForResult {
        NoQuitLingoMedia3AudioPlaybackBridge.detachCallbacks()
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
        mediaKind = readQueueString(item, "mediaKind") ?: "podcast_episode",
        mediaId = readQueueString(item, "mediaId"),
        episodeId = readQueueString(item, "episodeId"),
        bookId = readQueueString(item, "bookId"),
        trackId = readQueueString(item, "trackId"),
        trackIndex = (item["trackIndex"] as? Number)?.toInt()?.takeIf { it >= 0 },
        mediaRevision = readQueueString(item, "mediaRevision"),
        origin = readQueueString(item, "origin"),
        uri = uri,
        title = item["title"] as? String,
        artist = item["artist"] as? String,
        artworkUrl = item["artworkUrl"] as? String,
        durationMs = (durationSeconds * MILLIS_PER_SECOND).toLong().takeIf { it > 0 },
        startPositionMs = (max(0.0, startPositionSeconds) * MILLIS_PER_SECOND)
          .toLong()
          .takeIf { it > 0 },
        startTimeMs = ((item["startTimeSeconds"] as? Number)?.toDouble() ?: 0.0)
          .let { max(0.0, it) * MILLIS_PER_SECOND }
          .toLong()
          .takeIf { it > 0 },
        endTimeMs = ((item["endTimeSeconds"] as? Number)?.toDouble() ?: 0.0)
          .let { max(0.0, it) * MILLIS_PER_SECOND }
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
  val initialFallbackUri: String?,
  val startPositionMs: Long,
  val playbackRate: Double,
  val clientPlaybackGeneration: Int?,
  val isPlaying: Boolean,
  val emitPcm: Boolean,
  val localActivityTracking: Boolean = false,
  val mediaKind: String = "podcast_episode",
  val mediaId: String?,
  val episodeId: String?,
  val bookId: String?,
  val trackId: String?,
  val trackIndex: Int?,
  val mediaRevision: String?,
  val origin: String?,
  val startTimeMs: Long?,
  val endTimeMs: Long?,
  val syncScopeId: String?,
  val replayRunId: String?,
  val startedFromFinished: Boolean,
  val title: String?,
  val artist: String?,
  val artworkUrl: String?,
  val durationMs: Long?,
  val cacheOwnerScope: String? = null,
  val cacheOwnerGeneration: Int = 0,
  val queue: List<Media3AudioQueueItem> = emptyList(),
  val suppliedQueueCount: Int = 0,
  val sourceGeneration: Int = 0,
  val actualPlayingTime: Media3ActualPlayingTime? = null,
)

internal data class Media3CurrentMetadataUpdate(
  val episodeId: String,
  val title: String?,
  val artist: String?,
  val artworkUrl: String?,
  val durationMs: Long?,
  val clientPlaybackGeneration: Int?,
)

internal class Media3PlaybackRecoveryPolicy(
  private val maxAttempts: Int = 1
) {
  private var claimedAttempts = 0
  private var recoveryAwaitingConfirmation = false
  private var terminalOutcomeClaimed = false

  fun claimRecovery(errorCode: Int): Boolean {
    if (!isRetriable(errorCode)) return false
    return claimRecoveryAttempt()
  }

  private fun claimRecoveryAttempt(): Boolean {
    if (terminalOutcomeClaimed || claimedAttempts >= maxAttempts) return false
    claimedAttempts += 1
    recoveryAwaitingConfirmation = true
    return true
  }

  fun onPlayerError(errorCode: Int): Media3PlaybackRecoveryOutcome =
    if (claimRecovery(errorCode)) {
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY
    } else {
      claimTerminalOutcome()
    }

  fun onStartupStalled(): Media3PlaybackRecoveryOutcome =
    if (claimRecoveryAttempt()) {
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY
    } else {
      claimTerminalOutcome()
    }

  fun onPlaybackConfirmed(): Media3PlaybackRecoveryOutcome {
    if (!recoveryAwaitingConfirmation || terminalOutcomeClaimed) {
      return Media3PlaybackRecoveryOutcome.IGNORE
    }
    recoveryAwaitingConfirmation = false
    return Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED
  }

  fun onRecoveryRebuildFinished(
    succeeded: Boolean
  ): Media3PlaybackRecoveryOutcome = if (succeeded) {
    Media3PlaybackRecoveryOutcome.IGNORE
  } else {
    claimTerminalOutcome()
  }

  private fun claimTerminalOutcome(): Media3PlaybackRecoveryOutcome {
    if (terminalOutcomeClaimed) return Media3PlaybackRecoveryOutcome.IGNORE
    recoveryAwaitingConfirmation = false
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

internal object Media3PlaybackCacheKey {
  fun resolve(
    ownerScope: String?,
    mediaKind: String,
    mediaId: String?,
    mediaRevision: String? = null
  ): String? {
    val owner = ownerScope?.takeIf { it.isNotBlank() } ?: return null
    val stableMediaId = mediaId?.takeIf { it.isNotBlank() } ?: return null
    val normalizedKind = if (mediaKind == "audiobook_chapter") {
      "audiobook_chapter"
    } else {
      "podcast_episode"
    }
    // Keep the Podcast v2 identity byte-for-byte compatible. Audiobook cache
    // entries also carry exact byte revision so changed media can never reuse
    // bytes retained for the same stable chapter identity.
    val identity = if (normalizedKind == "podcast_episode") {
      "${owner.length}:$owner:${stableMediaId.length}:$stableMediaId"
    } else {
      val revision = mediaRevision?.takeIf { it.isNotBlank() } ?: return null
      "${owner.length}:$owner:${normalizedKind.length}:$normalizedKind:" +
        "${stableMediaId.length}:$stableMediaId:${revision.length}:$revision"
    }
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(identity.toByteArray(Charsets.UTF_8))
      .joinToString("") { byte -> (byte.toInt() and 0xff).toString(16).padStart(2, '0') }
    val version = if (normalizedKind == "podcast_episode") "v2" else "v1"
    return "$normalizedKind:$version:$digest"
  }
}

internal object Media3PodcastCacheKey {
  fun resolve(ownerScope: String?, episodeId: String?): String? =
    Media3PlaybackCacheKey.resolve(ownerScope, "podcast_episode", episodeId)
}

internal class Media3CacheOwnerLease {
  var scope: String? = null
    private set
  var generation: Int = 0
    private set

  fun bind(nextScope: String?): Int {
    scope = nextScope
    generation += 1
    return generation
  }

  fun matches(expectedScope: String?, expectedGeneration: Int): Boolean =
    generation > 0 && expectedGeneration == generation && expectedScope == scope
}

internal object Media3NetworkPolicy {
  const val CONNECT_TIMEOUT_MS = 15_000
  const val READ_TIMEOUT_MS = 45_000
}

internal object Media3StartupGuardPolicy {
  const val IDLE_GRACE_MS = 1_000L
  const val HARD_TIMEOUT_MS = Media3NetworkPolicy.READ_TIMEOUT_MS + 5_000L

  fun shouldRecoverUnexpectedIdle(
    playWhenReady: Boolean,
    playbackState: Int,
    playbackSuppressionReason: Int,
    hasConfirmedPlayback: Boolean
  ): Boolean =
    playWhenReady &&
      playbackState == Player.STATE_IDLE &&
      playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
      !hasConfirmedPlayback

  fun shouldRecoverAtHardTimeout(
    playWhenReady: Boolean,
    playbackState: Int,
    playbackSuppressionReason: Int,
    hasConfirmedPlayback: Boolean
  ): Boolean =
    playWhenReady &&
      playbackState != Player.STATE_ENDED &&
      playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
      !hasConfirmedPlayback
}

internal object Media3InitialSourceFallbackPolicy {
  fun shouldUseFallback(
    currentUri: String,
    fallbackUri: String?,
    hasEverConfirmedPlayback: Boolean,
    fallbackConsumed: Boolean
  ): Boolean {
    val candidate = fallbackUri?.trim().orEmpty()
    return !hasEverConfirmedPlayback &&
      !fallbackConsumed &&
      candidate.isNotEmpty() &&
      candidate != currentUri
  }
}

internal data class Media3PlaybackFailureClassification(
  val category: String,
  val recoverable: Boolean
)

internal object Media3PlaybackErrorClassifier {
  fun classifyStartupStall() = Media3PlaybackFailureClassification(
    category = "unknown",
    recoverable = true
  )

  @OptIn(markerClass = [UnstableApi::class])
  fun classify(error: PlaybackException): Media3PlaybackFailureClassification {
    var cause: Throwable? = error
    repeat(8) {
      val current = cause ?: return classify(error.errorCode)
      if (current is HttpDataSource.InvalidResponseCodeException) {
        classifyHttpResponse(
          current.responseCode,
          current.headerFields,
          current.dataSpec.uri.scheme
        )?.let { return it }
      }
      cause = current.cause
    }
    return classify(error.errorCode)
  }

  fun classifyHttpResponse(
    responseCode: Int,
    headers: Map<*, *>,
    requestScheme: String?
  ): Media3PlaybackFailureClassification? {
    // HttpURLConnection includes a null-key status line despite Media3's
    // non-null Java generic signature. Treat transport metadata as nullable.
    val markedInsecure = headers.any { (name, values) ->
      name is String &&
        name.equals("X-Podcast-Error-Code", ignoreCase = true) &&
        values is List<*> && values.contains("insecure_audio_source")
    }
    val downgrade = requestScheme.equals("https", ignoreCase = true) &&
      responseCode in setOf(301, 302, 303, 307, 308) &&
      headers.any { (name, values) ->
        name is String && name.equals("Location", ignoreCase = true) &&
          values is List<*> && values.any { location ->
            location is String && runCatching {
              java.net.URI(location.trim()).scheme.equals("http", ignoreCase = true)
            }.getOrDefault(false)
          }
      }
    return if (markedInsecure || downgrade)
      Media3PlaybackFailureClassification("insecure_audio_source", false)
    else null
  }

  fun classify(errorCode: Int): Media3PlaybackFailureClassification = when (errorCode) {
    PlaybackException.ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED ->
      Media3PlaybackFailureClassification("insecure_audio_source", false)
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

internal data class Media3AudioQueueParseResult(
  val suppliedCount: Int,
  val items: List<Media3AudioQueueItem>
)

internal data class Media3AudioQueueItem(
  val mediaKind: String = "podcast_episode",
  val mediaId: String? = null,
  val episodeId: String?,
  val bookId: String? = null,
  val trackId: String? = null,
  val trackIndex: Int? = null,
  val mediaRevision: String? = null,
  val origin: String? = null,
  val uri: String,
  val title: String?,
  val artist: String?,
  val artworkUrl: String?,
  val durationMs: Long?,
  val startPositionMs: Long?,
  val startTimeMs: Long? = null,
  val endTimeMs: Long? = null
) {
  fun stableMediaId(): String? =
    mediaId?.takeIf { it.isNotBlank() } ?: episodeId?.takeIf { it.isNotBlank() }

  fun normalizedMediaKind(): String =
    if (mediaKind == "audiobook_chapter") "audiobook_chapter" else "podcast_episode"
}

internal data class Media3AudioPlaybackCallbacks(
  val emitChunk: (Map<String, Any?>) -> Unit,
  val emitProbeEvent: (String, Map<String, Any?>) -> Unit,
  val emitStatus: (Map<String, Any?>) -> Unit
)
