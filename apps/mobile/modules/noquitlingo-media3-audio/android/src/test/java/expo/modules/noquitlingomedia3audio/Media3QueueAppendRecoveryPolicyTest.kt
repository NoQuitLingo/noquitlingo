package expo.modules.noquitlingomedia3audio

import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class Media3QueueAppendRecoveryPolicyTest {
  @Test
  fun `ended queue resumes the first appended item instead of replaying the completed item`() {
    val plan = Media3QueueAppendRecoveryPolicy.plan(
      playbackStateBeforeAppend = Player.STATE_ENDED,
      playWhenReadyBeforeAppend = true,
      mediaItemCountBeforeAppend = 14,
      appendedItems = listOf(queueItem("15", startPositionMs = 42_000L), queueItem("16"))
    )

    assertEquals(
      Media3QueueAppendRecoveryPlan(mediaItemIndex = 14, positionMs = 42_000L),
      plan
    )
  }

  @Test
  fun `active queue append leaves current playback untouched`() {
    val plan = Media3QueueAppendRecoveryPolicy.plan(
      playbackStateBeforeAppend = Player.STATE_READY,
      playWhenReadyBeforeAppend = true,
      mediaItemCountBeforeAppend = 14,
      appendedItems = listOf(queueItem("15"))
    )

    assertNull(plan)
  }

  @Test
  fun `explicitly paused ended queue stays paused when items are appended`() {
    val plan = Media3QueueAppendRecoveryPolicy.plan(
      playbackStateBeforeAppend = Player.STATE_ENDED,
      playWhenReadyBeforeAppend = false,
      mediaItemCountBeforeAppend = 14,
      appendedItems = listOf(queueItem("15"))
    )

    assertNull(plan)
  }

  @Test
  fun `empty append cannot create an ended queue recovery plan`() {
    val plan = Media3QueueAppendRecoveryPolicy.plan(
      playbackStateBeforeAppend = Player.STATE_ENDED,
      playWhenReadyBeforeAppend = true,
      mediaItemCountBeforeAppend = 14,
      appendedItems = emptyList()
    )

    assertNull(plan)
  }

  private fun queueItem(
    episodeId: String,
    startPositionMs: Long? = null
  ) = Media3AudioQueueItem(
    episodeId = episodeId,
    uri = "https://example.com/$episodeId.mp3",
    title = null,
    artist = null,
    artworkUrl = null,
    durationMs = null,
    startPositionMs = startPositionMs
  )
}
