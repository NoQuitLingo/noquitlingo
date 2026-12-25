package expo.modules.noquitlingomedia3audio

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.sin
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class Media3ReplayPcmHistoryTest {
  @Test
  fun cropsOriginalStereoPcmWithoutDownsamplingOrIncludingDecodedFuture() {
    val rate = 48_000
    val input = ByteBuffer.allocate(17 * rate * 4).order(ByteOrder.LITTLE_ENDIAN)
    repeat(17 * rate) { frame ->
      // The 10 kHz channel must survive: a 16 kHz speech copy cannot contain it.
      input.putShort((8192 * sin(2 * Math.PI * 10000 * frame / rate)).toInt().toShort())
      input.putShort((4096 * sin(2 * Math.PI * 1000 * frame / rate)).toInt().toShort())
    }
    val history = Media3ReplayPcmHistory()
    val packetBytes = rate
    repeat(17 * 4) { packet ->
      history.append(
        input.array().copyOfRange(packet * packetBytes, (packet + 1) * packetBytes),
        100_000_000L + packet * 250_000L, rate, 2, 4, packet.toLong()
      )
    }

    val replay = requireNotNull(history.snapshot(101.125, 116.125, 4))
    val startBytes = 54_000 * 4
    assertEquals(48_000, replay.sampleRate)
    assertEquals(2, replay.channelCount)
    assertArrayEquals(input.array().copyOfRange(startBytes, startBytes + 2_880_000), replay.bytes)
    assertNull(history.snapshot(102.125, 117.125, 4))
  }

  @Test
  fun doesNotStitchOverAMissingPacketOrReuseAnOldTap() {
    val history = Media3ReplayPcmHistory()
    val pcm = ByteArray(16000 * 2)
    repeat(16) { second ->
      history.append(pcm, second * 1_000_000L, 16000, 1, 9, second.toLong())
    }
    assertNull(history.snapshot(0.0, 15.0, 8))
    history.append(pcm, 16_000_000L, 16000, 1, 9, 17)
    assertNull(history.snapshot(2.0, 17.0, 9))
  }
}
