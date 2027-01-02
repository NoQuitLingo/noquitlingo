package expo.modules.noquitlingomedia3audio

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.ContentMetadata
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionResult
import kotlin.math.max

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

private data class Media3PlaybackFailure(
  val errorCode: Int?,
  val errorCodeName: String,
  val classification: Media3PlaybackFailureClassification
)

private data class Media3AudiobookOfflineHandoff(
  val successorId: String,
  val completedId: String,
  val completedIndex: Int,
  val positionMs: Long,
  val durationMs: Long
)

class NoQuitLingoMedia3AudioPlaybackService : MediaSessionService() {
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
  private var playbackCache: Cache? = null
  private var connectivityManager: ConnectivityManager? = null
  private var defaultNetworkCallback: ConnectivityManager.NetworkCallback? = null
  private var offlineHandoff: Media3AudiobookOfflineHandoff? = null
  private var actualPlayingTime: Media3ActualPlayingTime? = null
  private var currentSyncScopeId: String? = null
  private var currentReplayRunId: String? = null
  private var currentStartedFromFinished = false
  private var sourceGeneration = 0
  private var clientPlaybackGeneration: Int? = null
  private var activeRequest: Media3AudioPlaybackRequest? = null
  private var recoveryPolicy: Media3PlaybackRecoveryPolicy? = null
  private var terminalPlaybackState: Media3TerminalPlaybackState? = null
  private var activePlayerPlaybackConfirmed = false
  private var hasEverConfirmedPlayback = false
  private var initialFallbackConsumed = false
  private var manualRetryAwaitingConfirmation = false
  private var startupIdleRunnable: Runnable? = null
  private var startupHardRunnable: Runnable? = null
  private var lastProgressLedgerAtElapsedMs = 0L
  private var lastKnownMediaId: String? = null
  private var tap: Media3PcmTap? = null
  private val queuedStartPositionMsByMediaId = mutableMapOf<String, Long>()

  override fun onCreate() {
    super.onCreate()
    val manager = getSystemService(ConnectivityManager::class.java)
    connectivityManager = manager
    if (manager != null) {
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = refreshOnPlayerThread()
        override fun onLost(network: Network) = refreshOnPlayerThread()
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
          refreshOnPlayerThread()

        private fun refreshOnPlayerThread() {
          mainHandler.post {
            if (defaultNetworkCallback === this) player?.let(::updateAudiobookEndPause)
          }
        }
      }
      defaultNetworkCallback = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          manager.registerDefaultNetworkCallback(callback, mainHandler)
        } else {
          manager.registerDefaultNetworkCallback(callback)
        }
        callback
      }.onFailure { Log.w(LOG_TAG, "Default network callback unavailable", it) }.getOrNull()
    }
    NoQuitLingoMedia3AudioPlaybackBridge.attachService(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == NoQuitLingoMedia3AudioPlaybackBridge.ACTION_START_SERVICE) {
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
    val request = NoQuitLingoMedia3AudioPlaybackBridge.takePendingRequest() ?: return
    startPlayback(request)
  }

  @OptIn(markerClass = [UnstableApi::class])
  private fun startPlayback(
    request: Media3AudioPlaybackRequest,
    recoverySnapshot: Media3AudioRecoverySnapshot? = null
  ) {
    val isRecovery = recoverySnapshot != null
    cancelStartupGuard()
    val reuseExistingSession = Media3RecoverySessionPolicy.shouldReuseExistingSession(
      isRecovery = isRecovery,
      hasMediaSession = mediaSession != null,
      hasActivePlayer = player != null
    )
    val previousPlayer = player.takeIf { reuseExistingSession }
    val previousPlaybackCache = playbackCache.takeIf { reuseExistingSession }
    val previousListener = listener.takeIf { reuseExistingSession }
    val previousSession = mediaSession.takeIf { reuseExistingSession }
    val previousTap = tap.takeIf { reuseExistingSession }
    val previousQueuedStartPositions = if (reuseExistingSession) {
      queuedStartPositionMsByMediaId.toMap()
    } else {
      emptyMap<String, Long>()
    }
    val previousLastKnownMediaId = lastKnownMediaId.takeIf { reuseExistingSession }
    val previousPlaybackConfirmed = activePlayerPlaybackConfirmed
    if (!reuseExistingSession) {
      releasePlayback(emitStopped = false, clearRecoveryState = !isRecovery)
    }
    if (!isRecovery) {
      recoveryPolicy = Media3PlaybackRecoveryPolicy()
      terminalPlaybackState = null
      activePlayerPlaybackConfirmed = false
      hasEverConfirmedPlayback = false
      initialFallbackConsumed = false
      manualRetryAwaitingConfirmation = false
    }
    activeRequest = request
    clientPlaybackGeneration = request.clientPlaybackGeneration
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
      retainRecentReplay = request.mediaKind == "podcast_episode",
      emitChunk = { payload -> callbacks?.emitChunk?.invoke(payload) },
      emitProbeEvent = { type, payload -> callbacks?.emitProbeEvent?.invoke(type, payload) }
    )

    val renderersFactory = TappedRenderersFactory(serviceContext, activeTap)
    val audioAttributes = AudioAttributes.Builder()
      .setUsage(C.USAGE_MEDIA)
      .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
      .build()
    val (mediaSourceFactory, activePlaybackCache) = buildMediaSourceFactory(serviceContext, request)
    val activePlayer = ExoPlayer.Builder(
      serviceContext,
      renderersFactory,
      mediaSourceFactory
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
          mediaKind = request.mediaKind,
          mediaId = request.mediaId,
          episodeId = request.episodeId,
          bookId = request.bookId,
          trackId = request.trackId,
          trackIndex = request.trackIndex,
          mediaRevision = request.mediaRevision,
          origin = request.origin,
          uri = request.uri,
          title = request.title,
          artist = request.artist,
          artworkUrl = request.artworkUrl,
          durationMs = request.durationMs,
          startPositionMs = request.startPositionMs.takeIf { it > 0 },
          startTimeMs = request.startTimeMs,
          endTimeMs = request.endTimeMs
        )
      )
    }
    activeRequest = request.copy(queue = queueItems)
    val candidateQueuedStartPositions = recoverySnapshot?.queuedStartPositions
      ?: queuedStartPositionsFor(queueItems)
    val mediaItems = recoverySnapshot?.mediaItems ?: queueItems.map { buildMediaItem(it) }
    val mediaItemIndex = recoverySnapshot?.mediaItemIndex ?: 0
    val startPositionMs = recoverySnapshot?.positionMs ?: request.startPositionMs
    activePlayer.setMediaItems(mediaItems, mediaItemIndex, startPositionMs)
    val candidateLastKnownMediaId =
      activePlayer.currentMediaItem?.mediaId ?: queueItems.firstOrNull()?.stableMediaId()
    recordPlaybackLedgerEvent(
      "queue_seeded",
      activePlayer,
      mapOf(
        "suppliedQueueCount" to request.suppliedQueueCount,
        "parsedQueueCount" to request.queue.size,
        "mediaIds" to queueItems.map { queueItem -> queueItem.stableMediaId() ?: queueItem.uri }.take(25),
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
        "mediaIds" to queueItems.map { queueItem -> queueItem.stableMediaId() ?: queueItem.uri }.take(5),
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
    actualPlayingTime = request.actualPlayingTime
    actualPlayingTime?.bind(activePlayer)
    player = activePlayer
    playbackCache = activePlaybackCache
    listener = activeListener
    mediaSession = committedSession
    tap = activeTap
    activePlayerPlaybackConfirmed = false
    queuedStartPositionMsByMediaId.clear()
    queuedStartPositionMsByMediaId.putAll(candidateQueuedStartPositions)
    lastKnownMediaId = candidateLastKnownMediaId

    try {
      updateAudiobookEndPause(activePlayer)
      activePlayer.prepare()
      activePlayer.playWhenReady = recoverySnapshot?.playWhenReady ?: request.isPlaying
    } catch (error: Throwable) {
      cancelStartupGuard()
      if (reuseExistingSession && previousPlayer != null && previousSession != null) {
        runCatching { previousSession.setPlayer(previousPlayer) }
      }
      actualPlayingTime?.unbind(activePlayer)
      previousPlayer?.let {
        actualPlayingTime?.bind(it)
        actualPlayingTime?.setPlaying(it, it.isPlaying)
      }
      player = previousPlayer
      playbackCache = previousPlaybackCache
      listener = previousListener
      mediaSession = previousSession
      tap = previousTap
      queuedStartPositionMsByMediaId.clear()
      queuedStartPositionMsByMediaId.putAll(previousQueuedStartPositions)
      lastKnownMediaId = previousLastKnownMediaId
      activePlayerPlaybackConfirmed = previousPlaybackConfirmed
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
    armStartupGuard(activePlayer, request.sourceGeneration)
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
      .setId("noquitlingo-media3-audio")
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
          // MediaSession combines Play and Pause here; don't treat either raw
          // command as permission to bypass the exact-successor resume bridge.
          if (
            session === mediaSession && offlineHandoff != null &&
            (playerCommand == Player.COMMAND_PLAY_PAUSE || playerCommand == Player.COMMAND_PREPARE)
          ) return SessionResult.RESULT_ERROR_INVALID_STATE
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

  private fun armStartupGuard(activePlayer: ExoPlayer, expectedSourceGeneration: Int) {
    if (player !== activePlayer || sourceGeneration != expectedSourceGeneration) return
    if (
      terminalPlaybackState != null ||
      offlineHandoff != null ||
      activePlayerPlaybackConfirmed ||
      !activePlayer.playWhenReady ||
      activePlayer.playbackState == Player.STATE_ENDED ||
      activePlayer.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE
    ) {
      cancelStartupGuard()
      return
    }

    scheduleUnexpectedIdleCheck(activePlayer, expectedSourceGeneration)
    if (startupHardRunnable == null) {
      val hardTimeout = Runnable {
        startupHardRunnable = null
        handleStartupStall(
          activePlayer = activePlayer,
          expectedSourceGeneration = expectedSourceGeneration,
          reason = "hard_timeout",
          hardTimeout = true
        )
      }
      startupHardRunnable = hardTimeout
      mainHandler.postDelayed(hardTimeout, Media3StartupGuardPolicy.HARD_TIMEOUT_MS)
    }
  }

  private fun scheduleUnexpectedIdleCheck(
    activePlayer: ExoPlayer,
    expectedSourceGeneration: Int
  ) {
    cancelStartupIdleCheck()
    if (
      !Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = activePlayer.playWhenReady,
        playbackState = activePlayer.playbackState,
        playbackSuppressionReason = activePlayer.playbackSuppressionReason,
        hasConfirmedPlayback = activePlayerPlaybackConfirmed
      )
    ) return

    val idleCheck = Runnable {
      startupIdleRunnable = null
      handleStartupStall(
        activePlayer = activePlayer,
        expectedSourceGeneration = expectedSourceGeneration,
        reason = "unexpected_idle",
        hardTimeout = false
      )
    }
    startupIdleRunnable = idleCheck
    mainHandler.postDelayed(idleCheck, Media3StartupGuardPolicy.IDLE_GRACE_MS)
  }

  private fun handleStartupStall(
    activePlayer: ExoPlayer,
    expectedSourceGeneration: Int,
    reason: String,
    hardTimeout: Boolean
  ) {
    if (
      player !== activePlayer || sourceGeneration != expectedSourceGeneration ||
      offlineHandoff != null
    ) return
    val shouldRecover = if (hardTimeout) {
      Media3StartupGuardPolicy.shouldRecoverAtHardTimeout(
        playWhenReady = activePlayer.playWhenReady,
        playbackState = activePlayer.playbackState,
        playbackSuppressionReason = activePlayer.playbackSuppressionReason,
        hasConfirmedPlayback = activePlayerPlaybackConfirmed
      )
    } else {
      Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = activePlayer.playWhenReady,
        playbackState = activePlayer.playbackState,
        playbackSuppressionReason = activePlayer.playbackSuppressionReason,
        hasConfirmedPlayback = activePlayerPlaybackConfirmed
      )
    }
    if (!shouldRecover) return

    cancelStartupGuard()
    val failure = Media3PlaybackFailure(
      errorCode = null,
      errorCodeName = if (hardTimeout) "INITIAL_PLAYBACK_TIMEOUT" else "INITIAL_PLAYBACK_IDLE",
      classification = Media3PlaybackErrorClassifier.classifyStartupStall()
    )
    val recoveryOutcome = recoveryPolicy?.onStartupStalled()
      ?: Media3PlaybackRecoveryOutcome.EMIT_TERMINAL
    val recoveryScheduled = recoveryOutcome == Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY
    val stalledPayload = mapOf(
      "errorCodeName" to failure.errorCodeName,
      "mediaId" to activePlayer.currentMediaItem?.mediaId,
      "playbackState" to activePlayer.playbackState,
      "positionMs" to max(0L, activePlayer.currentPosition),
      "reason" to reason,
      "recoveryScheduled" to recoveryScheduled,
      "sourceGeneration" to expectedSourceGeneration
    )
    recordPlaybackLedgerEvent(
      "startup_stalled",
      activePlayer,
      stalledPayload,
      expectedSourceGeneration
    )
    callbacks?.emitProbeEvent?.invoke("startup_stalled", stalledPayload)

    when (recoveryOutcome) {
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY -> {
        val scheduledPayload = mapOf(
          "errorCodeName" to failure.errorCodeName,
          "mediaId" to activePlayer.currentMediaItem?.mediaId,
          "positionMs" to max(0L, activePlayer.currentPosition),
          "reason" to reason,
          "sourceGeneration" to expectedSourceGeneration
        )
        recordPlaybackLedgerEvent(
          "player_recovery_scheduled",
          activePlayer,
          scheduledPayload,
          expectedSourceGeneration
        )
        callbacks?.emitProbeEvent?.invoke("player_recovery_scheduled", scheduledPayload)
        recoverPlaybackAfterFailure(activePlayer, expectedSourceGeneration, failure)
      }
      Media3PlaybackRecoveryOutcome.EMIT_TERMINAL ->
        emitTerminalPlaybackFailure(activePlayer, failure)
      else -> Unit
    }
  }

  private fun confirmPlayback(
    activePlayer: ExoPlayer,
    expectedSourceGeneration: Int
  ) {
    if (player !== activePlayer || sourceGeneration != expectedSourceGeneration) return
    if (terminalPlaybackState != null) {
      cancelStartupGuard()
      runCatching { activePlayer.pause() }
      return
    }
    activePlayerPlaybackConfirmed = true
    hasEverConfirmedPlayback = true
    cancelStartupGuard()

    if (
      recoveryPolicy?.onPlaybackConfirmed() ==
      Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED
    ) {
      val payload = mapOf(
        "mediaId" to activePlayer.currentMediaItem?.mediaId,
        "mediaItemCount" to activePlayer.mediaItemCount,
        "mediaItemIndex" to activePlayer.currentMediaItemIndex,
        "positionMs" to max(0L, activePlayer.currentPosition),
        "sourceGeneration" to expectedSourceGeneration
      )
      recordPlaybackLedgerEvent(
        "player_recovery_completed",
        activePlayer,
        payload,
        expectedSourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke("player_recovery_completed", payload)
    }

    if (manualRetryAwaitingConfirmation) {
      manualRetryAwaitingConfirmation = false
      val payload = mapOf(
        "mediaId" to activePlayer.currentMediaItem?.mediaId,
        "positionMs" to max(0L, activePlayer.currentPosition),
        "sourceGeneration" to expectedSourceGeneration
      )
      recordPlaybackLedgerEvent(
        "player_manual_retry_completed",
        activePlayer,
        payload,
        expectedSourceGeneration
      )
      callbacks?.emitProbeEvent?.invoke("player_manual_retry_completed", payload)
    }
  }

  private fun cancelStartupIdleCheck() {
    startupIdleRunnable?.let(mainHandler::removeCallbacks)
    startupIdleRunnable = null
  }

  private fun cancelStartupGuard() {
    cancelStartupIdleCheck()
    startupHardRunnable?.let(mainHandler::removeCallbacks)
    startupHardRunnable = null
  }

  internal fun recentReplayTap(): Media3PcmTap? =
    tap.takeIf { activeRequest?.mediaKind == "podcast_episode" }

  internal fun pausePlayback() {
    tap?.markDiscontinuity("pause")
    recordProgressSnapshot("pause", durable = true)
    cancelStartupGuard()
    player?.pause()
  }

  internal fun resumePlayback() {
    tap?.markDiscontinuity("resume")
    val activePlayer = player ?: return
    val held = offlineHandoff
    if (held != null) {
      val index = (0 until activePlayer.mediaItemCount).firstOrNull {
        activePlayer.getMediaItemAt(it).mediaId == held.successorId
      }
      if (index == null || isOfflineAudiobookItem(activePlayer.getMediaItemAt(index))) {
        emitPlaybackStatus("next_chapter_offline")
        return
      }
      offlineHandoff = null
      activePlayerPlaybackConfirmed = false
      val positionMs = queuedStartPositionMsByMediaId.remove(held.successorId) ?: 0L
      activePlayer.seekTo(index, positionMs)
      updateAudiobookEndPause(activePlayer)
    } else if (resumePlaybackAfterTerminalFailure()) {
      return
    }
    if (activePlayer.playbackState == Player.STATE_IDLE) {
      activePlayer.prepare()
    }
    activePlayer.play()
    armStartupGuard(activePlayer, sourceGeneration)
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

  internal fun updateCurrentMetadata(
    metadata: Media3CurrentMetadataUpdate,
  ): Map<String, Any?> {
    val activePlayer = player ?: return mapOf(
      "updated" to false,
      "reason" to "player_missing",
    )
    val requestedGeneration = metadata.clientPlaybackGeneration
    if (
      requestedGeneration != null &&
      requestedGeneration != clientPlaybackGeneration
    ) {
      return mapOf(
        "updated" to false,
        "reason" to "not_current",
      )
    }

    val currentIndex = activePlayer.currentMediaItemIndex
    val currentItem = activePlayer.currentMediaItem
    if (
      currentItem == null ||
      currentIndex < 0 ||
      currentIndex >= activePlayer.mediaItemCount ||
      currentItem.mediaId != metadata.episodeId
    ) {
      return mapOf(
        "updated" to false,
        "reason" to "not_current",
      )
    }

    return try {
      val metadataBuilder = currentItem.mediaMetadata.buildUpon()
      metadata.title?.takeIf { it.isNotBlank() }?.let {
        metadataBuilder.setTitle(it)
      }
      metadata.artist?.takeIf { it.isNotBlank() }?.let {
        metadataBuilder.setArtist(it)
      }
      metadata.artworkUrl?.trim()?.let { artwork ->
        if (currentItem.mediaMetadata.mediaType == MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER) {
          metadataBuilder.setArtworkUri(audiobookArtworkUri(artwork))
        } else if (isRemoteUri(artwork)) {
          metadataBuilder.setArtworkUri(Uri.parse(artwork))
        }
      }
      metadata.durationMs?.takeIf { it > 0 }?.let {
        metadataBuilder.setDurationMs(it)
      }
      val updatedItem = currentItem.buildUpon()
        .setMediaMetadata(metadataBuilder.build())
        .build()
      val positionBefore = max(0L, activePlayer.currentPosition)
      activePlayer.replaceMediaItem(currentIndex, updatedItem)
      val payload = mapOf(
        "mediaId" to currentItem.mediaId,
        "mediaItemIndex" to currentIndex,
        "mediaItemCount" to activePlayer.mediaItemCount,
        "positionMsBefore" to positionBefore,
        "sourceGeneration" to sourceGeneration,
      )
      recordPlaybackLedgerEvent("media_metadata_updated", activePlayer, payload)
      callbacks?.emitProbeEvent?.invoke("media_metadata_updated", payload)
      emitPlaybackStatus("metadata_updated")
      mapOf(
        "updated" to true,
        "reason" to "updated",
      )
    } catch (error: Throwable) {
      callbacks?.emitProbeEvent?.invoke(
        "media_metadata_update_failed",
        mapOf(
          "mediaId" to currentItem.mediaId,
          "message" to (error.message ?: "Failed to update Media3 metadata."),
          "sourceGeneration" to sourceGeneration,
        ),
      )
      mapOf(
        "updated" to false,
        "reason" to "player_missing",
      )
    }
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
      val recoveryPlan = Media3QueueAppendRecoveryPolicy.plan(
        playbackStateBeforeAppend = activePlayer.playbackState,
        playWhenReadyBeforeAppend = activePlayer.playWhenReady,
        mediaItemCountBeforeAppend = activePlayer.mediaItemCount,
        appendedItems = items
      )
      val appendedMediaItems = items.map(::buildMediaItem)
      activePlayer.addMediaItems(appendedMediaItems)
      registerQueuedStartPositions(items)
      activeRequest = activeRequest?.let { request ->
        request.copy(queue = request.queue + items)
      }
      val resumePlan = recoveryPlan?.takeIf {
        offlineHandoff == null && !holdOfflineAudiobookSuccessor(
          activePlayer,
          appendedMediaItems.first(),
          // The previous item already completed before this late append.
          recordCompletion = false
        )
      }
      if (resumePlan != null) {
        queuedStartPositionMsByMediaId.remove(mediaItemIdForQueueItem(items.first()))
        tap?.markDiscontinuity("queue_append_recovery")
        activePlayer.seekTo(resumePlan.mediaItemIndex, resumePlan.positionMs)
        activePlayer.prepare()
        activePlayer.play()
      }
      val mediaIds = items.map { item -> item.stableMediaId() ?: item.uri }.take(25)
      val payload = mapOf(
        "appendedCount" to items.size,
        "mediaIds" to mediaIds,
        "mediaItemCount" to activePlayer.mediaItemCount,
        "currentMediaItemIndex" to activePlayer.currentMediaItemIndex,
        "nextMediaItemIndex" to activePlayer.nextMediaItemIndex,
        "resumedAfterEnded" to (resumePlan != null),
        "resumeMediaItemIndex" to resumePlan?.mediaItemIndex,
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
    val callback = defaultNetworkCallback
    defaultNetworkCallback = null
    if (callback != null) {
      runCatching { connectivityManager?.unregisterNetworkCallback(callback) }
    }
    connectivityManager = null
    recordPlaybackLedgerEvent("service_destroyed", player)
    releasePlayback(emitStopped = false)
    NoQuitLingoMedia3AudioPlaybackBridge.detachService(this)
    super.onDestroy()
  }

  private fun createPlayerListener(
    player: ExoPlayer,
    tap: Media3PcmTap,
    sourceGeneration: Int
  ) = object : Player.Listener {
    override fun onTimelineChanged(timeline: Timeline, reason: Int) {
      updateAudiobookEndPause(player)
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
      if (isHeldPlayer(player)) return
      emitPlaybackStatus("playback_state")
      recordPlaybackLedgerEvent(
        "playback_state_changed",
        player,
        mapOf("newPlaybackState" to playbackState),
        sourceGeneration
      )
      if (this@NoQuitLingoMedia3AudioPlaybackService.player === player) {
        if (playbackState == Player.STATE_ENDED) {
          cancelStartupGuard()
        } else {
          armStartupGuard(player, sourceGeneration)
        }
      }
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
      if (isHeldPlayer(player)) {
        actualPlayingTime?.setPlaying(player, false)
        if (player.playWhenReady) player.pause()
        return
      }
      actualPlayingTime?.setPlaying(player, isPlayingNow && terminalPlaybackState == null)
      if (
        isPlayingNow &&
        this@NoQuitLingoMedia3AudioPlaybackService.player === player &&
        terminalPlaybackState != null
      ) {
        runCatching { player.pause() }
        emitPlaybackStatus("terminal_playback_quiesced")
        return
      }
      emitPlaybackStatus("is_playing_changed")
      recordProgressSnapshot("playing_checkpoint", player)
      recordPlaybackLedgerEvent(
        "is_playing_changed",
        player,
        mapOf("isPlaying" to isPlayingNow),
        sourceGeneration
      )
      if (isPlayingNow) {
        confirmPlayback(player, sourceGeneration)
      } else {
        armStartupGuard(player, sourceGeneration)
      }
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
      if (isHeldPlayer(player)) return
      if (
        !playWhenReady && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM &&
        isActiveAudiobookPlayer(player) && terminalPlaybackState == null
      ) {
        val successor = nextMediaItem(player)
        if (holdOfflineAudiobookSuccessor(player, successor)) return
        if (successor != null) {
          // The route or full cache arrived before this boundary was handled.
          player.pauseAtEndOfMediaItems = false
          player.play()
          return
        }
      }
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
        if (this@NoQuitLingoMedia3AudioPlaybackService.player === player) {
          cancelStartupGuard()
        }
        recordProgressSnapshot("pause", player, durable = true)
      } else {
        armStartupGuard(player, sourceGeneration)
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
      if (playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE) {
        armStartupGuard(player, sourceGeneration)
      } else if (this@NoQuitLingoMedia3AudioPlaybackService.player === player) {
        cancelStartupGuard()
      }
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
      if (isHeldPlayer(player)) return
      updateAudiobookEndPause(player)
      if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) {
        seekToQueuedStartPosition(
          player,
          mediaItem?.mediaId,
          "media_item_transition",
          sourceGeneration
        )
        recordProgressSnapshot(
          "auto_transition",
          player,
          mediaId = mediaItem?.mediaId,
          durable = true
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
      if (isHeldPlayer(player)) return
      if (reason == Player.DISCONTINUITY_REASON_AUTO_TRANSITION) {
        // Media3 dispatches this before the transition and state callbacks.
        // Catch a route loss that raced with arming the end-of-item pause.
        if (
          holdOfflineAudiobookSuccessor(
            player,
            newPosition.mediaItem,
            completedId = oldPosition.mediaItem?.mediaId,
            completedIndex = oldPosition.mediaItemIndex,
            positionMs = oldPosition.positionMs,
            durationMs = oldPosition.mediaItem?.mediaMetadata?.durationMs ?: oldPosition.positionMs
          )
        ) return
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
        recordProgressSnapshot(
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
      if (isHeldPlayer(player)) return
      actualPlayingTime?.setPlaying(player, false)
      val isActivePlayer = this@NoQuitLingoMedia3AudioPlaybackService.player === player
      if (isActivePlayer) cancelStartupGuard()
      val classification = Media3PlaybackErrorClassifier.classify(error)
      val effectiveCode = if (classification.category == "insecure_audio_source")
        PlaybackException.ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED else error.errorCode
      val isRetriable = Media3PlaybackRecoveryPolicy.isRetriable(effectiveCode)
      val failure = Media3PlaybackFailure(
        errorCode = error.errorCode,
        errorCodeName = error.errorCodeName,
        classification = classification
      )
      val recoveryOutcome = if (isActivePlayer) {
        recoveryPolicy?.onPlayerError(effectiveCode)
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
        val scheduledPolicy = recoveryPolicy
        mainHandler.post {
          if (recoveryPolicy === scheduledPolicy) {
            recoverPlaybackAfterFailure(player, sourceGeneration, failure)
          }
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
            failure = failure
          )
        }
      }
    }
  }

  private fun recoverPlaybackAfterFailure(
    failedPlayer: ExoPlayer,
    failedSourceGeneration: Int,
    failure: Media3PlaybackFailure
  ) {
    if (player !== failedPlayer || sourceGeneration != failedSourceGeneration) {
      callbacks?.emitProbeEvent?.invoke(
        "player_recovery_skipped",
        mapOf(
          "errorCodeName" to failure.errorCodeName,
          "reason" to "stale_player",
          "sourceGeneration" to failedSourceGeneration
        )
      )
      return
    }
    if (offlineHandoff != null) return
    val request = activeRequest
    if (request == null || failedPlayer.mediaItemCount == 0) {
      val payload = mapOf(
        "errorCodeName" to failure.errorCodeName,
        "reason" to if (request == null) "request_missing" else "queue_empty",
        "sourceGeneration" to failedSourceGeneration
      )
      recordPlaybackLedgerEvent("player_recovery_skipped", failedPlayer, payload, failedSourceGeneration)
      callbacks?.emitProbeEvent?.invoke("player_recovery_skipped", payload)
      finishFailedRecovery(
        activePlayer = failedPlayer,
        failure = failure
      )
      return
    }

    val snapshot = snapshotForRecovery(failedPlayer)
    if (snapshot == null) {
      finishFailedRecovery(
        activePlayer = failedPlayer,
        failure = failure
      )
      return
    }
    val (recoveryRequest, recoverySnapshot) = applyInitialSourceFallback(
      request = request,
      snapshot = snapshot,
      activePlayer = failedPlayer,
      expectedSourceGeneration = failedSourceGeneration
    )
    val currentIndex = recoverySnapshot.mediaItemIndex
    val startedPayload = mapOf(
      "errorCodeName" to failure.errorCodeName,
      "mediaId" to failedPlayer.currentMediaItem?.mediaId,
      "mediaItemIndex" to currentIndex,
      "positionMs" to recoverySnapshot.positionMs,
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
      startPlayback(recoveryRequest, recoverySnapshot)
      recoveryPolicy?.onRecoveryRebuildFinished(true)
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
        failure = failure,
        fallbackSnapshot = recoverySnapshot
      )
    }
  }

  @OptIn(markerClass = [UnstableApi::class])
  private fun applyInitialSourceFallback(
    request: Media3AudioPlaybackRequest,
    snapshot: Media3AudioRecoverySnapshot,
    activePlayer: ExoPlayer,
    expectedSourceGeneration: Int
  ): Pair<Media3AudioPlaybackRequest, Media3AudioRecoverySnapshot> {
    val currentIndex = snapshot.mediaItemIndex
    val currentItem = snapshot.mediaItems.getOrNull(currentIndex)
      ?: return request to snapshot
    val currentUri = currentItem.localConfiguration?.uri?.toString() ?: request.uri
    val fallbackUri = request.initialFallbackUri?.trim()
    if (
      !Media3InitialSourceFallbackPolicy.shouldUseFallback(
        currentUri = currentUri,
        fallbackUri = fallbackUri,
        hasEverConfirmedPlayback = hasEverConfirmedPlayback,
        fallbackConsumed = initialFallbackConsumed
      )
    ) return request to snapshot

    val candidateUri = checkNotNull(fallbackUri)
    initialFallbackConsumed = true
    val fallbackItemBuilder = currentItem.buildUpon().setUri(candidateUri)
    if (isRemoteUri(candidateUri)) {
      fallbackItemBuilder.setCustomCacheKey(
        Media3PlaybackCacheKey.resolve(
          request.cacheOwnerScope,
          request.mediaKind,
          currentItem.mediaId,
          request.mediaRevision
        )
      )
    } else {
      fallbackItemBuilder.setCustomCacheKey(null)
    }
    val fallbackItems = snapshot.mediaItems.toMutableList().apply {
      this[currentIndex] = fallbackItemBuilder.build()
    }
    val fallbackQueue = request.queue.mapIndexed { index, item ->
      if (index == currentIndex) item.copy(uri = candidateUri) else item
    }
    val payload = mapOf(
      "mediaId" to currentItem.mediaId,
      "mediaItemIndex" to currentIndex,
      "positionMs" to snapshot.positionMs,
      "reason" to "initial_recovery",
      "sourceGeneration" to expectedSourceGeneration
    )
    recordPlaybackLedgerEvent(
      "initial_source_fallback",
      activePlayer,
      payload,
      expectedSourceGeneration
    )
    callbacks?.emitProbeEvent?.invoke("initial_source_fallback", payload)
    return request.copy(
      uri = candidateUri,
      initialFallbackUri = null,
      queue = fallbackQueue
    ) to snapshot.copy(mediaItems = fallbackItems)
  }

  private fun finishFailedRecovery(
    activePlayer: ExoPlayer?,
    failure: Media3PlaybackFailure,
    fallbackSnapshot: Media3AudioRecoverySnapshot? = null
  ) {
    val recoveryOutcome = recoveryPolicy?.onRecoveryRebuildFinished(false)
      ?: Media3PlaybackRecoveryOutcome.EMIT_TERMINAL
    if (recoveryOutcome == Media3PlaybackRecoveryOutcome.EMIT_TERMINAL) {
      emitTerminalPlaybackFailure(
        activePlayer = activePlayer,
        failure = failure,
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
    failure: Media3PlaybackFailure,
    fallbackSnapshot: Media3AudioRecoverySnapshot? = null
  ) {
    if (terminalPlaybackState != null) return
    cancelStartupGuard()
    manualRetryAwaitingConfirmation = false
    val snapshot = activePlayer?.let(::snapshotForRecovery) ?: fallbackSnapshot
    terminalPlaybackState = Media3TerminalPlaybackState(
      snapshot = snapshot,
      recoverable = failure.classification.recoverable
    )
    runCatching { activePlayer?.pause() }
    val payload = mutableMapOf<String, Any?>(
      "category" to failure.classification.category,
      "recoverable" to failure.classification.recoverable,
      "positionMs" to (snapshot?.positionMs ?: max(0L, activePlayer?.currentPosition ?: 0L)),
      "mediaId" to activePlayer?.currentMediaItem?.mediaId,
      "errorCodeName" to failure.errorCodeName,
      "sourceGeneration" to sourceGeneration
    )
    failure.errorCode?.let { payload["errorCode"] = it }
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
    manualRetryAwaitingConfirmation = true
    val startedPayload = mapOf(
      "mediaId" to retrySnapshot.mediaItems.getOrNull(retrySnapshot.mediaItemIndex)?.mediaId,
      "positionMs" to retrySnapshot.positionMs,
      "sourceGeneration" to request.sourceGeneration
    )
    recordPlaybackLedgerEvent(
      "player_manual_retry_started",
      player,
      startedPayload,
      request.sourceGeneration
    )
    callbacks?.emitProbeEvent?.invoke("player_manual_retry_started", startedPayload)
    return try {
      startPlayback(request, retrySnapshot)
      true
    } catch (error: Throwable) {
      manualRetryAwaitingConfirmation = false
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

  // The app resolves authenticated covers; the notification service must
  // never fetch a protected URL itself or read an arbitrary file.
  private fun audiobookArtworkUri(value: String?): Uri? {
    if (value.isNullOrBlank()) return null
    val uri = Uri.parse(value)
    if (uri.scheme != "file" || !uri.authority.isNullOrEmpty()) return null
    val path = uri.path ?: return null
    return runCatching {
      val file = java.io.File(path).canonicalFile
      if (file.startsWith(cacheDir.canonicalFile) || file.startsWith(filesDir.canonicalFile)) {
        Uri.fromFile(file)
      } else null
    }.getOrNull()
  }

  private fun isRemoteUri(uri: String): Boolean {
    val scheme = Uri.parse(uri).scheme ?: return false
    return scheme.equals("http", ignoreCase = true) ||
      scheme.equals("https", ignoreCase = true)
  }

  private fun isActiveAudiobookPlayer(activePlayer: ExoPlayer): Boolean =
    player === activePlayer && activeRequest?.mediaKind == "audiobook_chapter"

  private fun isHeldPlayer(activePlayer: ExoPlayer): Boolean =
    player === activePlayer && offlineHandoff != null

  private fun nextMediaItem(activePlayer: ExoPlayer): MediaItem? =
    activePlayer.nextMediaItemIndex
      .takeIf { it in 0 until activePlayer.mediaItemCount && it != activePlayer.currentMediaItemIndex }
      ?.let(activePlayer::getMediaItemAt)

  @OptIn(markerClass = [UnstableApi::class])
  private fun updateAudiobookEndPause(activePlayer: ExoPlayer) {
    if (!isActiveAudiobookPlayer(activePlayer)) return
    activePlayer.pauseAtEndOfMediaItems =
      offlineHandoff == null && nextMediaItem(activePlayer)?.let(::isOfflineAudiobookItem) == true
  }

  @Suppress("DEPRECATION") // Synchronous snapshot: the VPN callback can lag the underlying route change.
  private fun isMissingNetworkRoute(): Boolean {
    val manager = connectivityManager ?: return false
    return runCatching {
      val active = manager.activeNetwork ?: return@runCatching true
      val capabilities = manager.getNetworkCapabilities(active) ?: return@runCatching false
      if (!capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return@runCatching false
      // A VPN may stay the app's default network, even marked validated, after
      // the last underlying Internet-capable network has gone away.
      manager.allNetworks.none { network ->
        manager.getNetworkCapabilities(network)?.let {
          it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
            it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } == true
      }
    }.getOrDefault(false)
  }

  @OptIn(markerClass = [UnstableApi::class])
  private fun isOfflineAudiobookItem(item: MediaItem): Boolean {
    if (item.mediaMetadata.mediaType != MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER) return false
    val config = item.localConfiguration ?: return false
    if (!isRemoteUri(config.uri.toString()) || !isMissingNetworkRoute()) return false

    // The scoped key alone isn't evidence: local-first sessions may have an
    // upstream-only factory, and only progressive sources read this key.
    val cache = playbackCache ?: return true
    val key = config.customCacheKey ?: return true
    if (Util.inferContentTypeForUriAndMimeType(config.uri, config.mimeType) != C.CONTENT_TYPE_OTHER) {
      return true
    }
    return !runCatching {
      val length = ContentMetadata.getContentLength(cache.getContentMetadata(key))
      length > 0 && cache.isCached(key, 0L, length)
    }.getOrDefault(false)
  }

  private fun holdOfflineAudiobookSuccessor(
    activePlayer: ExoPlayer,
    successor: MediaItem?,
    completedId: String? = activePlayer.currentMediaItem?.mediaId,
    completedIndex: Int = activePlayer.currentMediaItemIndex,
    positionMs: Long = activePlayer.currentPosition,
    durationMs: Long = activePlayer.duration,
    recordCompletion: Boolean = true
  ): Boolean {
    if (
      !isActiveAudiobookPlayer(activePlayer) || offlineHandoff != null ||
      terminalPlaybackState != null || successor == null || completedId.isNullOrBlank() ||
      successor.mediaId == completedId || !isOfflineAudiobookItem(successor)
    ) return false

    val held = Media3AudiobookOfflineHandoff(
      successor.mediaId,
      completedId,
      completedIndex,
      max(0L, positionMs),
      durationMs.takeIf { it >= 0 } ?: max(0L, positionMs)
    )
    offlineHandoff = held
    cancelStartupGuard()
    recoveryPolicy = Media3PlaybackRecoveryPolicy()
    actualPlayingTime?.setPlaying(activePlayer, false)
    activePlayer.pause()
    // Cancel a load that may already have started. stop() retains the queue.
    activePlayer.stop()
    if (recordCompletion) {
      recordMediaItemCompleted(
        activePlayer, held.completedId, held.completedIndex,
        held.positionMs, held.durationMs, "item_completed", sourceGeneration
      )
    }
    emitPlaybackStatus("next_chapter_offline")
    return true
  }

  @OptIn(markerClass = [UnstableApi::class])
  private fun buildMediaSourceFactory(
    context: Context,
    request: Media3AudioPlaybackRequest
  ): Pair<DefaultMediaSourceFactory, Cache?> {
    val httpFactory = DefaultHttpDataSource.Factory()
      .setAllowCrossProtocolRedirects(false)
      .setConnectTimeoutMs(Media3NetworkPolicy.CONNECT_TIMEOUT_MS)
      .setReadTimeoutMs(Media3NetworkPolicy.READ_TIMEOUT_MS)
    val upstreamFactory = DefaultDataSource.Factory(context, httpFactory)
    if (
      !isRemoteUri(request.uri) ||
      Media3PlaybackCacheKey.resolve(
        request.cacheOwnerScope,
        request.mediaKind,
        request.mediaId ?: request.episodeId,
        request.mediaRevision
      ) == null ||
      request.queue.any { it.stableMediaId().isNullOrBlank() }
    ) {
      callbacks?.emitProbeEvent?.invoke(
        "cache_bypassed",
        mapOf("sourceGeneration" to request.sourceGeneration)
      )
      return DefaultMediaSourceFactory(upstreamFactory) to null
    }

    val cache = Media3PodcastPlaybackCache.getOrCreate(context)
    if (cache == null) {
      callbacks?.emitProbeEvent?.invoke(
        "cache_unavailable",
        mapOf("sourceGeneration" to request.sourceGeneration)
      )
      return DefaultMediaSourceFactory(upstreamFactory) to null
    }

    callbacks?.emitProbeEvent?.invoke(
      "cache_enabled",
      mapOf("sourceGeneration" to request.sourceGeneration)
    )

    val cacheDataSourceFactory = CacheDataSource.Factory()
      .setCache(cache)
      .setUpstreamDataSourceFactory(upstreamFactory)
      .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    return DefaultMediaSourceFactory(cacheDataSourceFactory) to cache
  }

  private fun buildMediaItem(item: Media3AudioQueueItem): MediaItem {
    val isAudiobook = item.normalizedMediaKind() == "audiobook_chapter"
    val metadataBuilder = MediaMetadata.Builder()
      .setTitle(
        item.title?.takeIf { it.isNotBlank() }
          ?: if (isAudiobook) "Audiobook Chapter" else "Podcast Episode"
      )
      .setArtist(
        item.artist?.takeIf { it.isNotBlank() }
          ?: if (isAudiobook) "NoQuitLingo Audiobook" else "NoQuitLingo Podcast"
      )
      .setMediaType(
        if (isAudiobook) {
          MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER
        } else {
          MediaMetadata.MEDIA_TYPE_PODCAST_EPISODE
        }
      )

    if (isAudiobook) {
      metadataBuilder.setArtworkUri(audiobookArtworkUri(item.artworkUrl))
    } else {
      item.artworkUrl
        ?.takeIf { it.isNotBlank() }
        ?.let { metadataBuilder.setArtworkUri(Uri.parse(it)) }
    }
    item.durationMs?.let { metadataBuilder.setDurationMs(it) }

    val mediaItemBuilder = MediaItem.Builder()
      .setMediaId(item.stableMediaId() ?: item.uri)
      .setUri(item.uri)
      .setMediaMetadata(metadataBuilder.build())

    val clipStartMs = item.startTimeMs?.takeIf { it > 0 } ?: 0L
    val clipEndMs = item.endTimeMs?.takeIf { it > clipStartMs }
    if (clipStartMs > 0 || clipEndMs != null) {
      val clipping = MediaItem.ClippingConfiguration.Builder()
        .setStartPositionMs(clipStartMs)
        .apply { clipEndMs?.let(::setEndPositionMs) }
        .build()
      mediaItemBuilder.setClippingConfiguration(clipping)
    }

    if (isRemoteUri(item.uri)) {
      mediaItemBuilder.setCustomCacheKey(
        Media3PlaybackCacheKey.resolve(
          activeRequest?.cacheOwnerScope,
          item.normalizedMediaKind(),
          item.stableMediaId(),
          item.mediaRevision
        )
      )
    }

    return mediaItemBuilder.build()
  }

  private fun mediaItemIdForQueueItem(item: Media3AudioQueueItem): String {
    return item.stableMediaId() ?: item.uri
  }

  private fun queueItemForMediaId(mediaId: String?): Media3AudioQueueItem? {
    val stableId = mediaId?.takeIf { it.isNotBlank() } ?: return null
    return activeRequest?.queue?.firstOrNull {
      mediaItemIdForQueueItem(it) == stableId
    }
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
    recordProgressSnapshot("playing_checkpoint", activePlayer)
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
    val queueItem = queueItemForMediaId(mediaId)
    if (
      queueItem?.normalizedMediaKind() == "audiobook_chapter" &&
      reason != "auto_transition"
    ) {
      AudiobookProgressSnapshotStore.record(
        applicationContext,
        currentSyncScopeId,
        queueItem,
        reason,
        safePositionMs,
        safeDurationMs,
        isFinished = true,
        nativeRunId = nativeRunId,
        sourceGeneration = eventSourceGeneration,
        durable = true
      )
    } else if (queueItem?.normalizedMediaKind() != "audiobook_chapter") {
      PodcastActivityStore.sample(applicationContext, activeRequest?.localActivityTracking == true,
        currentSyncScopeId, nativeRunId, mediaId, false)
      PodcastProgressSnapshotStore.recordCompletion(
        applicationContext,
        currentSyncScopeId,
        mediaId,
        reason,
        safePositionMs,
        safeDurationMs,
        nativeRunId,
        eventSourceGeneration,
        activePlayer.playbackParameters.speed,
        activityVersion = if (activeRequest?.localActivityTracking == true) 3 else 2
      )
    }
    recordPlaybackLedgerEvent("item_completed", activePlayer, payload, eventSourceGeneration)
    callbacks?.emitProbeEvent?.invoke("item_completed", payload)
  }

  private fun recordProgressSnapshot(
    reason: String,
    activePlayer: ExoPlayer? = player,
    mediaId: String? = activePlayer?.currentMediaItem?.mediaId,
    positionMs: Long = activePlayer?.currentPosition ?: 0L,
    durationMs: Long? = activePlayer?.duration,
    durable: Boolean = false
  ) {
    // While held, neither a pause nor a late transition may overwrite the
    // finished chapter with an unfinished cursor for either item.
    if (nativeRunId.isBlank() || sourceGeneration <= 0 || offlineHandoff != null) return
    val safePositionMs = max(0L, positionMs.takeIf { it != C.TIME_UNSET } ?: 0L)
    val safeDurationMs = durationMs?.takeIf { it != C.TIME_UNSET && it >= 0L }
    val queueItem = queueItemForMediaId(mediaId)
    if (queueItem?.normalizedMediaKind() == "audiobook_chapter") {
      PodcastActivityStore.sample(applicationContext, false, currentSyncScopeId, nativeRunId, null, false)
      AudiobookProgressSnapshotStore.record(
        applicationContext,
        currentSyncScopeId,
        queueItem,
        reason,
        safePositionMs,
        safeDurationMs,
        isFinished = false,
        nativeRunId = nativeRunId,
        sourceGeneration = sourceGeneration,
        durable = durable
      )
      return
    }
    PodcastActivityStore.sample(applicationContext, activeRequest?.localActivityTracking == true,
      currentSyncScopeId, nativeRunId, mediaId, activePlayer?.isPlaying == true)
    PodcastProgressSnapshotStore.recordProgress(
      applicationContext,
      currentSyncScopeId,
      mediaId,
      reason,
      activePlayer?.isPlaying == true,
      safePositionMs,
      safeDurationMs,
      nativeRunId,
      sourceGeneration,
      activePlayer?.playbackParameters?.speed,
      currentStartedFromFinished,
      currentReplayRunId,
      durable,
      activityVersion = if (activeRequest?.localActivityTracking == true) 3 else 2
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
    val held = offlineHandoff
    val durationMs = held?.durationMs ?: activePlayer.duration.takeIf { it != C.TIME_UNSET } ?: 0L
    val positionMs = held?.positionMs ?: max(0L, activePlayer.currentPosition)
    val playbackState = if (held != null) Player.STATE_IDLE else activePlayer.playbackState
    val mediaId = held?.completedId ?: activePlayer.currentMediaItem?.mediaId
    val currentQueueItem = queueItemForMediaId(mediaId)
    val status = mutableMapOf<String, Any?>(
      "duration" to (durationMs.toDouble() / 1000.0),
      "durationMillis" to durationMs,
      "isBuffering" to (playbackState == Player.STATE_BUFFERING),
      "isLoaded" to true,
      "mediaId" to mediaId,
      "mediaItemIndex" to (held?.completedIndex ?: activePlayer.currentMediaItemIndex),
      "mediaKind" to currentQueueItem?.normalizedMediaKind(),
      "playbackState" to playbackState,
      "playing" to (held == null && activePlayer.isPlaying),
      "positionMillis" to positionMs,
      "reason" to (if (held != null) "next_chapter_offline" else reason),
      "syncScopeId" to currentSyncScopeId,
      "sourceGeneration" to sourceGeneration,
      "currentTime" to (positionMs.toDouble() / 1000.0),
      "didJustFinish" to (playbackState == Player.STATE_ENDED),
      "actualPlayingSnapshot" to actualPlayingTime?.snapshot(),
    )
    if (held != null) status["blockedNextChapterId"] = held.successorId
    callbacks?.emitStatus?.invoke(status)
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
    actualPlayingTime?.unbind(activePlayer)
    actualPlayingTime = null
    recordProgressSnapshot("release", activePlayer, durable = true)
    cancelStartupGuard()

    player = null
    playbackCache = null
    offlineHandoff = null
    listener = null
    mediaSession = null
    tap = null
    sourceGeneration = 0
    clientPlaybackGeneration = null
    nativeRunId = ""
    currentSyncScopeId = null
    currentReplayRunId = null
    currentStartedFromFinished = false
    lastProgressLedgerAtElapsedMs = 0L
    lastKnownMediaId = null
    activePlayerPlaybackConfirmed = false
    queuedStartPositionMsByMediaId.clear()
    if (clearRecoveryState) {
      activeRequest = null
      recoveryPolicy = null
      terminalPlaybackState = null
      hasEverConfirmedPlayback = false
      initialFallbackConsumed = false
      manualRetryAwaitingConfirmation = false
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
    private const val LOG_TAG = "NoQuitLingoMedia3Audio"
    private const val PROGRESS_LEDGER_INTERVAL_MS = 30_000L
    private const val QUEUED_RESUME_SEEK_TOLERANCE_MS = 500L
    private const val STATUS_UPDATE_INTERVAL_MS = 500L
  }
}
