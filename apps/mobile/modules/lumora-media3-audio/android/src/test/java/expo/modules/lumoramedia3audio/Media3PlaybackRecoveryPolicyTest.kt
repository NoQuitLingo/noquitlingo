package expo.modules.lumoramedia3audio

import androidx.media3.common.PlaybackException
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Media3PlaybackRecoveryPolicyTest {
  @Test
  fun `transient io error receives one recovery attempt`() {
    val policy = Media3PlaybackRecoveryPolicy()

    assertTrue(policy.claimRecovery(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED))
    assertFalse(policy.claimRecovery(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT))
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
