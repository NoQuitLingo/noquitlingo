package expo.modules.noquitlingomedia3audio

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class Media3PcmChunkAccumulatorTest {
  @Test
  fun `generation changes never combine audio from different generations`() {
    val emitted = mutableListOf<Media3PcmChunk>()
    val accumulator = Media3PcmChunkAccumulator(
      maxFrames = 4,
      sampleRate = 4,
      emit = emitted::add
    )

    accumulator.accept(segment(sample = 1, frames = 2, tapGeneration = 1))
    accumulator.accept(segment(sample = 2, frames = 2, tapGeneration = 2))
    accumulator.accept(
      segment(sample = 2, frames = 2, mediaStartUs = 500_000, tapGeneration = 2)
    )

    assertEquals(1, emitted.size)
    assertEquals(2, emitted.single().tapGeneration)
    assertArrayEquals(samples(sample = 2, frames = 4), emitted.single().pcm16Mono)
  }

  @Test
  fun `serialized discontinuity drops a pending partial chunk`() {
    val emitted = mutableListOf<Media3PcmChunk>()
    val accumulator = Media3PcmChunkAccumulator(
      maxFrames = 4,
      sampleRate = 4,
      emit = emitted::add
    )

    accumulator.accept(segment(sample = 1, frames = 2, tapGeneration = 1))
    accumulator.reset()
    accumulator.accept(segment(sample = 3, frames = 2, tapGeneration = 1))
    accumulator.accept(
      segment(sample = 3, frames = 2, mediaStartUs = 500_000, tapGeneration = 1)
    )

    assertEquals(1, emitted.size)
    assertArrayEquals(samples(sample = 3, frames = 4), emitted.single().pcm16Mono)
  }

  private fun segment(
    sample: Int,
    frames: Int,
    mediaStartUs: Long = 0,
    tapGeneration: Int
  ) = Media3PcmChunkSegment(
    mediaStartUs = mediaStartUs,
    pcm16Mono = samples(sample, frames),
    sourceGeneration = 7,
    tapGeneration = tapGeneration
  )

  private fun samples(sample: Int, frames: Int): ByteArray = ByteArray(frames * 2).also { bytes ->
    repeat(frames) { frame ->
      bytes[frame * 2] = (sample and 0xff).toByte()
      bytes[(frame * 2) + 1] = ((sample shr 8) and 0xff).toByte()
    }
  }
}
