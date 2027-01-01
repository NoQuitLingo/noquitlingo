package expo.modules.noquitlingomedia3audio

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock
import java.util.UUID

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

internal object NoQuitLingoMedia3AudioPlaybackBridge {
  const val ACTION_START_SERVICE = "expo.modules.noquitlingomedia3audio.START_SERVICE"

  private val callbackRegistry = Media3CallbackRegistry<Media3AudioPlaybackCallbacks>()
  private var currentService: NoQuitLingoMedia3AudioPlaybackService? = null
  private var nextSourceGeneration = 0
  private var pendingRequest: Media3AudioPlaybackRequest? = null
  @Volatile private var actualPlayingTime: Media3ActualPlayingTime? = null
  private val cacheOwner = Media3CacheOwnerLease()

  fun bindCacheOwner(context: Context, scope: String?): Int {
    // Stop the old owner and pending starts before publishing the next lease.
    // No cache, download, ledger, or user-data files are deleted here.
    stop(context)
    return synchronized(cacheOwner) { cacheOwner.bind(scope) }
  }

  // The inline Expo player constructs its data sources off the service thread.
  fun inlineCacheScope(generation: Int): String? = synchronized(cacheOwner) {
    cacheOwner.scope?.takeIf { cacheOwner.generation == generation }
  }

  fun start(
    context: Context,
    request: Media3AudioPlaybackRequest,
    callbacks: Media3AudioPlaybackCallbacks
  ): Map<String, Any> {
    require(cacheOwner.matches(request.cacheOwnerScope, request.cacheOwnerGeneration)) {
      "Media3 playback owner changed."
    }
    actualPlayingTime?.retire()
    val measurement = Media3ActualPlayingTime(UUID.randomUUID().toString(), SystemClock::elapsedRealtime)
    val generation = ++nextSourceGeneration
    actualPlayingTime = measurement
    callbackRegistry.attach(callbacks)
    pendingRequest = request.copy(sourceGeneration = generation, actualPlayingTime = measurement)
    try {
      ensureServiceStarted(context, request.isPlaying)
      currentService?.setCallbacks(callbacks)
      currentService?.consumePendingRequest()
    } catch (error: Throwable) {
      pendingRequest = null
      measurement.retire()
      throw error
    }
    return mapOf("epoch" to measurement.epoch, "sourceGeneration" to generation)
  }

  fun attachService(service: NoQuitLingoMedia3AudioPlaybackService) {
    currentService = service
    service.setCallbacks(callbackRegistry.current())
    service.consumePendingRequest()
  }

  fun detachCallbacks() {
    callbackRegistry.detach()
    currentService?.setCallbacks(null)
  }

  fun detachService(service: NoQuitLingoMedia3AudioPlaybackService) {
    if (currentService === service) {
      currentService = null
    }
  }

  fun takePendingRequest(): Media3AudioPlaybackRequest? {
    val request = pendingRequest
    pendingRequest = null
    return request?.takeIf {
      cacheOwner.matches(it.cacheOwnerScope, it.cacheOwnerGeneration)
    }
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

  fun appendQueue(
    items: List<Media3AudioQueueItem>,
    ownerScope: String?,
    ownerGeneration: Int
  ): Map<String, Any?> {
    if (!cacheOwner.matches(ownerScope, ownerGeneration) || items.any { it.stableMediaId().isNullOrBlank() }) {
      return mapOf("appended" to false, "reason" to "owner_changed")
    }
    val service = currentService ?: return mapOf(
      "appended" to false,
      "reason" to "service_missing"
    )
    return service.appendQueue(items)
  }

  fun updateCurrentMetadata(
    metadata: Media3CurrentMetadataUpdate,
  ): Map<String, Any?> {
    val service = currentService ?: return mapOf(
      "updated" to false,
      "reason" to "player_missing",
    )
    return service.updateCurrentMetadata(metadata)
  }
  fun getStats(): Map<String, Any> = currentService?.snapshotStats() ?: emptyStats()

  fun recentReplayTap(ownerScope: String?, ownerGeneration: Int): Media3PcmTap? =
    if (cacheOwner.matches(ownerScope, ownerGeneration)) currentService?.recentReplayTap() else null

  // No service startup, disk reads or functional-ledger acknowledgment.
  fun getActualPlayingSnapshot(): Map<String, Any>? = actualPlayingTime?.snapshot()

  fun stop(context: Context) {
    callbackRegistry.detach()
    pendingRequest = null
    actualPlayingTime?.retire()
    currentService?.stopFromBridge()
    currentService = null
    context.stopService(Intent(context, NoQuitLingoMedia3AudioPlaybackService::class.java))
  }

  private fun ensureServiceStarted(context: Context, shouldPlay: Boolean) {
    val intent = Intent(context, NoQuitLingoMedia3AudioPlaybackService::class.java)
      .setAction(ACTION_START_SERVICE)
    if (shouldPlay && Build.VERSION.SDK_INT >= 26) {
      context.startForegroundService(intent)
    } else {
      context.startService(intent)
    }
  }
}
