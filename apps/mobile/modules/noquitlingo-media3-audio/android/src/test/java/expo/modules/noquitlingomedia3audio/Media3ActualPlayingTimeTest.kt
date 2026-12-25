package expo.modules.noquitlingomedia3audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class Media3ActualPlayingTimeTest {
  @Test
  fun accumulatesActualElapsedTimeAcrossSuspensionWithoutTicks() {
    var now = 1_000L
    val time = Media3ActualPlayingTime("run-a") { now }
    val player = Any()
    time.bind(player)
    now += 2_000 // Loading/play intent is not actual playing.
    time.setPlaying(player, true)
    now += 3_600_000 // JS suspended: no snapshots or timer callbacks required.
    time.setPlaying(player, false)
    now += 90_000 // Buffering, suppression or pause.
    time.setPlaying(player, true)
    now += 2_500 // Position/seek and playback rate never enter this API.
    assertEquals(
      mapOf("epoch" to "run-a", "sampledAtMs" to 3_695_500L, "actualPlayingMs" to 3_602_500L),
      time.snapshot(),
    )
    assertEquals(3_602_500L, time.snapshot()?.get("actualPlayingMs"))
  }

  @Test
  fun recoveryPreservesTotalAndRejectsRetiredPlayerCallbacks() {
    var now = 0L
    val time = Media3ActualPlayingTime("run-a") { now }
    val old = Any()
    val replacement = Any()
    time.bind(old)
    time.setPlaying(old, true)
    now = 2_000
    time.setPlaying(old, false) // Error, before recovery.
    now = 7_000
    time.bind(replacement)
    time.setPlaying(old, true)
    now = 8_000
    time.setPlaying(replacement, true)
    time.unbind(old)
    time.setPlaying(old, false)
    now = 9_500
    assertEquals(3_500L, time.snapshot()?.get("actualPlayingMs"))
    time.unbind(replacement) // Service teardown retains a final scalar.
    now = 12_000
    time.setPlaying(replacement, true)
    assertEquals(3_500L, time.snapshot()?.get("actualPlayingMs"))
  }

  @Test
  fun replacementStartRetiresOldRunEvenIfItsServiceCallbacksArriveLater() {
    var now = 0L
    val old = Media3ActualPlayingTime("run-a") { now }
    val player = Any()
    old.bind(player)
    old.setPlaying(player, true)
    now = 1_000
    old.retire()
    val next = Media3ActualPlayingTime("run-b") { now }
    next.bind(player)
    old.bind(player)
    old.setPlaying(player, true)
    now = 9_000
    assertEquals(1_000L, old.snapshot()?.get("actualPlayingMs"))
    assertEquals(mapOf("epoch" to "run-b", "sampledAtMs" to 9_000L, "actualPlayingMs" to 0L), next.snapshot())
  }

  @Test
  fun invalidClockCannotPublishOrResumeAWindow() {
    var now = 10L
    val time = Media3ActualPlayingTime("run-a") { now }
    val player = Any()
    time.bind(player)
    time.setPlaying(player, true)
    now = 5
    assertNull(time.snapshot())
    now = 100
    time.setPlaying(player, true)
    assertNull(time.snapshot())
  }
}
