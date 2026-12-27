package expo.modules.noquitlingomedia3audio

import androidx.media3.common.Player

internal data class Media3QueueAppendRecoveryPlan(
  val mediaItemIndex: Int,
  val positionMs: Long
)

internal object Media3QueueAppendRecoveryPolicy {
  fun plan(
    playbackStateBeforeAppend: Int,
    playWhenReadyBeforeAppend: Boolean,
    mediaItemCountBeforeAppend: Int,
    appendedItems: List<Media3AudioQueueItem>
  ): Media3QueueAppendRecoveryPlan? {
    if (playbackStateBeforeAppend != Player.STATE_ENDED) return null
    if (!playWhenReadyBeforeAppend) return null
    val firstAppendedItem = appendedItems.firstOrNull() ?: return null

    return Media3QueueAppendRecoveryPlan(
      mediaItemIndex = mediaItemCountBeforeAppend.coerceAtLeast(0),
      positionMs = (firstAppendedItem.startPositionMs ?: 0L).coerceAtLeast(0L)
    )
  }
}
