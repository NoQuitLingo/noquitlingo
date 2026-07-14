package expo.modules.lumoramedia3audio

import androidx.media3.common.PlaybackException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
  fun `successful rebuild completes recovery without a terminal outcome`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertEquals(
      Media3PlaybackRecoveryOutcome.SCHEDULE_RECOVERY,
      policy.onPlayerError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT)
    )
    assertEquals(
      Media3PlaybackRecoveryOutcome.RECOVERY_COMPLETED,
      policy.onRecoveryRebuildFinished(succeeded = true)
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
    val first = Media3PodcastCacheKey.resolve(
      "42",
      "hashed-uri-key-first"
    )
    val second = Media3PodcastCacheKey.resolve(
      "42",
      "hashed-uri-key-second"
    )

    assertEquals("podcast_episode:42", first)
    assertEquals(first, second)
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
