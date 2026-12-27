package expo.modules.noquitlingomedia3audio

import java.io.ByteArrayOutputStream
import kotlin.math.min

internal data class Media3PcmChunkSegment(
  val mediaStartUs: Long,
  val pcm16Mono: ByteArray,
  val sourceGeneration: Int,
  val tapGeneration: Int
)

internal data class Media3PcmChunk(
  val mediaEndUs: Long,
  val mediaStartUs: Long,
  val pcm16Mono: ByteArray,
  val sourceGeneration: Int,
  val tapGeneration: Int
)

internal class Media3PcmChunkAccumulator(
  private val maxFrames: Int,
  private val sampleRate: Int,
  private val emit: (Media3PcmChunk) -> Unit
) {
  private val pendingBytes = ByteArrayOutputStream(maxFrames * BYTES_PER_PCM_16_SAMPLE)
  private var pendingEndUs = 0L
  private var pendingFrameCount = 0
  private var pendingSourceGeneration = 0
  private var pendingStartUs = 0L
  private var pendingTapGeneration = 0

  init {
    require(maxFrames > 0) { "maxFrames must be positive" }
    require(sampleRate > 0) { "sampleRate must be positive" }
  }

  fun accept(segment: Media3PcmChunkSegment) {
    val totalFrames = segment.pcm16Mono.size / BYTES_PER_PCM_16_SAMPLE
    if (totalFrames <= 0) return

    if (
      pendingFrameCount > 0 &&
      (pendingSourceGeneration != segment.sourceGeneration ||
        pendingTapGeneration != segment.tapGeneration)
    ) {
      reset()
    }

    var offsetFrames = 0
    while (offsetFrames < totalFrames) {
      if (pendingFrameCount == 0) {
        pendingStartUs = segment.mediaStartUs + framesToDurationUs(offsetFrames)
        pendingEndUs = pendingStartUs
        pendingSourceGeneration = segment.sourceGeneration
        pendingTapGeneration = segment.tapGeneration
      }

      val copiedFrames = min(maxFrames - pendingFrameCount, totalFrames - offsetFrames)
      val startByte = offsetFrames * BYTES_PER_PCM_16_SAMPLE
      val copiedBytes = copiedFrames * BYTES_PER_PCM_16_SAMPLE
      pendingBytes.write(segment.pcm16Mono, startByte, copiedBytes)
      pendingFrameCount += copiedFrames
      pendingEndUs = segment.mediaStartUs + framesToDurationUs(offsetFrames + copiedFrames)

      if (pendingFrameCount == maxFrames) {
        emitPending()
      }
      offsetFrames += copiedFrames
    }
  }

  fun reset() {
    pendingBytes.reset()
    pendingEndUs = 0L
    pendingFrameCount = 0
    pendingStartUs = 0L
  }

  private fun emitPending() {
    if (pendingFrameCount <= 0) return

    val chunk = Media3PcmChunk(
      mediaEndUs = pendingEndUs,
      mediaStartUs = pendingStartUs,
      pcm16Mono = pendingBytes.toByteArray(),
      sourceGeneration = pendingSourceGeneration,
      tapGeneration = pendingTapGeneration
    )
    reset()
    emit(chunk)
  }

  private fun framesToDurationUs(frameCount: Int): Long =
    (frameCount.toLong() * MICROS_PER_SECOND) / sampleRate

  private companion object {
    const val BYTES_PER_PCM_16_SAMPLE = 2
    const val MICROS_PER_SECOND = 1_000_000L
  }
}
