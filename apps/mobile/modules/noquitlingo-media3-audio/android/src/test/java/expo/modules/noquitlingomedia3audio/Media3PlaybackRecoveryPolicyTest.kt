package expo.modules.noquitlingomedia3audio

import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class Media3PlaybackRecoveryPolicyTest {
  @Test
  fun `remote playback uses the explicit outer network timeout budget`() {
    assertEquals(15_000, Media3NetworkPolicy.CONNECT_TIMEOUT_MS)
    assertEquals(45_000, Media3NetworkPolicy.READ_TIMEOUT_MS)
  }

  @Test
  fun `terminal network timeout remains recoverable for a user retry`() {
    val failure = Media3PlaybackErrorClassifier.classify(
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
    )

    assertEquals("network_timeout", failure.category)
    assertTrue(failure.recoverable)
  }

  @Test
  fun `cleartext failure is terminal without an automatic retry`() {
    val code = PlaybackException.ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED
    val failure = Media3PlaybackErrorClassifier.classify(code)
    assertEquals("insecure_audio_source", failure.category)
    assertFalse(failure.recoverable)
    assertEquals(Media3PlaybackRecoveryOutcome.EMIT_TERMINAL, Media3PlaybackRecoveryPolicy().onPlayerError(code))
  }

  @Test
  fun `nullable status metadata preserves the case insensitive backend policy marker`() {
    val headers = linkedMapOf<String?, List<String>?>(
      null to listOf("HTTP/1.1 403 Forbidden"),
      "Date" to null,
      "x-podcast-error-code" to listOf("insecure_audio_source")
    )
    val failure = Media3PlaybackErrorClassifier.classifyHttpResponse(403, headers, "https")
    assertEquals("insecure_audio_source", failure?.category)
    assertEquals(false, failure?.recoverable)
  }

  @Test
  fun `visible HTTPS downgrade is a terminal policy failure`() {
    val failure = Media3PlaybackErrorClassifier.classifyHttpResponse(
      302,
      mapOf(null to listOf("HTTP/1.1 302 Found"), "location" to listOf("http://audio.example/episode.mp3")),
      "https"
    )
    assertEquals("insecure_audio_source", failure?.category)
    assertEquals(false, failure?.recoverable)
  }

  @Test
  fun `unmarked errors and secure redirects do not invent a policy reason`() {
    assertNull(Media3PlaybackErrorClassifier.classifyHttpResponse(403, mapOf(null to listOf("HTTP/1.1 403 Forbidden")), "https"))
    assertNull(Media3PlaybackErrorClassifier.classifyHttpResponse(302, mapOf("Location" to listOf("https://audio.example/episode.mp3")), "https"))
    assertNull(Media3PlaybackErrorClassifier.classifyHttpResponse(302, mapOf("Location" to listOf("http://localhost/media")), "http"))
  }

  @Test
  fun `decoder failure is reported separately from network failure`() {
    val failure = Media3PlaybackErrorClassifier.classify(
      PlaybackException.ERROR_CODE_DECODING_FAILED
    )

    assertEquals("decoder", failure.category)
    assertFalse(failure.recoverable)
  }

  @Test
  fun `transient io error receives one recovery attempt`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertEquals(
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.EMIT_TERMINAL,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.IGNORE,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
  }

  @Test
  fun `silent startup stall shares the single automatic recovery budget`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertEquals(
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY,
      policy.onStartupStalled()
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.EMIT_TERMINAL,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.IGNORE,
      policy.onStartupStalled()
    )
  }

  @Test
  fun `startup guard recovers only an unexpected idle player with active play intent`() {
    assertTrue(
      Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = true,
        playbackState = Player.STATE_IDLE,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = false,
        playbackState = Player.STATE_IDLE,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = true,
        playbackState = Player.STATE_BUFFERING,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = true,
        playbackState = Player.STATE_IDLE,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverUnexpectedIdle(
        playWhenReady = true,
        playbackState = Player.STATE_IDLE,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = true
      )
    )
  }

  @Test
  fun `native startup hard timeout stays outside the Media3 read timeout`() {
    assertTrue(
      Media3StartupGuardPolicy.HARD_TIMEOUT_MS > Media3NetworkPolicy.READ_TIMEOUT_MS
    )
  }

  @Test
  fun `startup hard timeout recovers only an unconfirmed active play request`() {
    assertTrue(
      Media3StartupGuardPolicy.shouldRecoverAtHardTimeout(
        playWhenReady = true,
        playbackState = Player.STATE_BUFFERING,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverAtHardTimeout(
        playWhenReady = false,
        playbackState = Player.STATE_BUFFERING,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverAtHardTimeout(
        playWhenReady = true,
        playbackState = Player.STATE_BUFFERING,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverAtHardTimeout(
        playWhenReady = true,
        playbackState = Player.STATE_ENDED,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = false
      )
    )
    assertFalse(
      Media3StartupGuardPolicy.shouldRecoverAtHardTimeout(
        playWhenReady = true,
        playbackState = Player.STATE_BUFFERING,
        playbackSuppressionReason = Player.PLAYBACK_SUPPRESSION_REASON_NONE,
        hasConfirmedPlayback = true
      )
    )
  }

  @Test
  fun `silent startup stall is terminally reported as recoverable unknown failure`() {
    val failure = Media3PlaybackErrorClassifier.classifyStartupStall()

    assertEquals("unknown", failure.category)
    assertTrue(failure.recoverable)
  }

  @Test
  fun `initial source fallback is used only before playback has ever succeeded`() {
    assertTrue(
      Media3InitialSourceFallbackPolicy.shouldUseFallback(
        currentUri = "https://proxy.example/episode.mp3",
        fallbackUri = "https://origin.example/episode.mp3",
        hasEverConfirmedPlayback = false,
        fallbackConsumed = false
      )
    )
    assertFalse(
      Media3InitialSourceFallbackPolicy.shouldUseFallback(
        currentUri = "https://proxy.example/episode.mp3",
        fallbackUri = "https://origin.example/episode.mp3",
        hasEverConfirmedPlayback = true,
        fallbackConsumed = false
      )
    )
    assertFalse(
      Media3InitialSourceFallbackPolicy.shouldUseFallback(
        currentUri = "https://proxy.example/episode.mp3",
        fallbackUri = "https://origin.example/episode.mp3",
        hasEverConfirmedPlayback = false,
        fallbackConsumed = true
      )
    )
  }

  @Test
  fun `initial source fallback rejects missing or identical uris`() {
    assertFalse(
      Media3InitialSourceFallbackPolicy.shouldUseFallback(
        currentUri = "https://origin.example/episode.mp3",
        fallbackUri = "https://origin.example/episode.mp3",
        hasEverConfirmedPlayback = false,
        fallbackConsumed = false
      )
    )
    assertFalse(
      Media3InitialSourceFallbackPolicy.shouldUseFallback(
        currentUri = "https://proxy.example/episode.mp3",
        fallbackUri = " ",
        hasEverConfirmedPlayback = false,
        fallbackConsumed = false
      )
    )
  }

  @Test
  fun `automatic recovery completes only after playback is confirmed`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertEquals(
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED,
      policy.onPlaybackConfirmed()
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.IGNORE,
      policy.onPlaybackConfirmed()
    )
  }

  @Test
  fun `failed rebuild emits the terminal outcome`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertEquals(
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.EMIT_TERMINAL,
      policy.onRecoveryRebuildFinished(succeeded = false)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.IGNORE,
      policy.onRecoveryRebuildFinished(succeeded = false)
    )
  }

  @Test
  fun `terminal outcome never reopens automatic recovery`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertEquals(
      Media3PlaybackRecoveryOutcome.EMIT_TERMINAL,
      policy.onPlayerError(PlaybackException.ERROR_CODE_DECODING_FAILED)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.IGNORE,
      policy.onStartupStalled()
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.IGNORE,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
  }

  @Test
  fun `lock screen resume rebuilds only recoverable failures with a live session`() {
    assertTrue(
      Media3TerminalResumePolicy.shouldRebuild(
        hasActiveRequest = true,
        hasTerminalSnapshot = true,
        isRecoverable = true,
        hasMediaSession = true
      )
    )
    assertFalse(
      Media3TerminalResumePolicy.shouldRebuild(
        hasActiveRequest = true,
        hasTerminalSnapshot = true,
        isRecoverable = false,
        hasMediaSession = true
      )
    )
    assertFalse(
      Media3TerminalResumePolicy.shouldRebuild(
        hasActiveRequest = true,
        hasTerminalSnapshot = true,
        isRecoverable = true,
        hasMediaSession = false
      )
    )
  }

  @Test
  fun `automatic rebuild reuses the live media session`() {
    assertTrue(
      Media3RecoverySessionPolicy.shouldReuseExistingSession(
        isRecovery = true,
        hasMediaSession = true,
        hasActivePlayer = true
      )
    )
    assertFalse(
      Media3RecoverySessionPolicy.shouldReuseExistingSession(
        isRecovery = true,
        hasMediaSession = false,
        hasActivePlayer = true
      )
    )
  }

  @Test
  fun `episode cache key remains stable when signed uri rotates`() {
    val owner = "[\"https://api.example/tenant-a\",\"account-a\"]"
    val first = Media3PodcastCacheKey.resolve(
      owner,
      "42"
    )
    val second = Media3PodcastCacheKey.resolve(
      owner,
      "42"
    )

    assertTrue(first!!.startsWith("podcast_episode:v2:"))
    assertFalse(first.contains("account-a"))
    assertFalse(first.contains("https://"))
    assertEquals(first, second)
  }

  @Test
  fun `episode cache key isolates full backend basepath and account`() {
    val owners = listOf(
      "[\"https://api.example/tenant-a\",\"account-a\"]",
      "[\"https://api.example/tenant-b\",\"account-a\"]",
      "[\"https://api.example/tenant-a\",\"account-b\"]",
      "[\"https://other.example/tenant-a\",\"account-a\"]"
    )
    val keys = owners.map { Media3PodcastCacheKey.resolve(it, "42") }
    assertEquals(owners.size, keys.toSet().size)
    assertFalse(keys.contains("podcast_episode:42"))
    assertFalse(keys.first() == Media3PodcastCacheKey.resolve(owners.first(), "43"))
    assertEquals(null, Media3PodcastCacheKey.resolve(null, "42"))
    assertEquals(null, Media3PodcastCacheKey.resolve("", "42"))
    assertEquals(null, Media3PodcastCacheKey.resolve(owners.first(), null))
  }

  @Test
  fun `opaque audiobook chapter cache identity is domain and account scoped`() {
    val owner = "[\"https://api.example/tenant-a\",\"account-a\"]"
    val chapter = Media3PlaybackCacheKey.resolve(
      owner,
      "audiobook_chapter",
      "atrk_opaque_chapter",
      "sha256-a"
    )
    val podcast = Media3PlaybackCacheKey.resolve(
      owner,
      "podcast_episode",
      "atrk_opaque_chapter"
    )

    assertFalse(chapter == podcast)
    assertFalse(
      chapter == Media3PlaybackCacheKey.resolve(
        "[\"https://api.example/tenant-a\",\"account-b\"]",
        "audiobook_chapter",
        "atrk_opaque_chapter",
        "sha256-a"
      )
    )
    assertFalse(
      chapter == Media3PlaybackCacheKey.resolve(
        owner,
        "audiobook_chapter",
        "atrk_opaque_chapter",
        "sha256-b"
      )
    )
    assertEquals(
      null,
      Media3PlaybackCacheKey.resolve(
        owner,
        "audiobook_chapter",
        "atrk_opaque_chapter"
      )
    )
    assertEquals(
      "atrk_opaque_chapter",
      Media3AudioQueueItem(
        mediaKind = "audiobook_chapter",
        mediaId = "atrk_opaque_chapter",
        episodeId = null,
        uri = "file:///chapter.mp3",
        title = null,
        artist = null,
        artworkUrl = null,
        durationMs = null,
        startPositionMs = null
      ).stableMediaId()
    )
  }

  @Test
  fun `native owner lease rejects stale starts and appends including ABA`() {
    val lease = Media3CacheOwnerLease()
    assertFalse(lease.matches(null, 0))
    val firstA = lease.bind("account-a")
    assertTrue(lease.matches("account-a", firstA))
    lease.bind(null)
    assertFalse(lease.matches("account-a", firstA))
    val accountB = lease.bind("account-b")
    assertTrue(lease.matches("account-b", accountB))
    val secondA = lease.bind("account-a")
    assertFalse(lease.matches("account-a", firstA))
    assertTrue(lease.matches("account-a", secondA))
  }

  @Test
  fun `recovery supports source errors that a fresh request can repair`() {
    val retriableCodes = listOf(
      PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE
    )

    retriableCodes.forEach { errorCode ->
      assertTrue("Expected $errorCode to be retriable", Media3PlaybackRecoveryPolicy().claimRecovery(errorCode))
    }
  }

  @Test
  fun `permanent media errors do not consume the recovery attempt`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertFalse(policy.claimRecovery(PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED))
    assertFalse(policy.claimRecovery(PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND))
    assertFalse(policy.claimRecovery(PlaybackException.ERROR_CODE_IO_NO_PERMISSION))
    assertTrue(policy.claimRecovery(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED))
  }
}
