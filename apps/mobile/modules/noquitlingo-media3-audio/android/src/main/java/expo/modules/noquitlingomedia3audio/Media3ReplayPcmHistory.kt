package expo.modules.noquitlingomedia3audio

import kotlin.math.abs
import kotlin.math.roundToLong

/** Holds already-owned decoded packets, off the audio callback and JS bridge. */
internal class Media3ReplayPcmHistory {
  data class Snapshot(val bytes: ByteArray, val sampleRate: Int, val channelCount: Int)

  private data class Packet(val firstFrame: Long, val bytes: ByteArray)
  private data class Slice(
    val packets: List<Packet>,
    val firstFrame: Long,
    val frameCount: Int,
    val sampleRate: Int,
    val channelCount: Int
  )

  private val packets = ArrayDeque<Packet>()
  private var originUs = 0L
  private var nextFrame = 0L
  private var sampleRate = 0
  private var channelCount = 0
  private var generation = -1
  private var sequence = -1L

  @Synchronized
  fun clear() {
    packets.clear()
    nextFrame = 0
  }

  @Synchronized
  fun append(
    bytes: ByteArray,
    startUs: Long,
    sampleRate: Int,
    channelCount: Int,
    generation: Int,
    sequence: Long
  ) {
    if (sampleRate !in 8_000..96_000 || channelCount !in 1..2) {
      clear()
      return
    }
    val frameBytes = 2 * channelCount
    val frameCount = bytes.size / frameBytes
    val maxFrames = sampleRate * HISTORY_SECONDS
    if (frameCount !in 1..maxFrames || bytes.size % frameBytes != 0) {
      clear()
      return
    }
    // Allow timestamp rounding, not seeks or lost packets. Clock each window
    // at its original sample count, independent of speech packet rounding.
    if (generation != this.generation || sequence != this.sequence + 1 ||
      sampleRate != this.sampleRate || channelCount != this.channelCount ||
      abs(frameAt(startUs.toDouble()) - nextFrame) > 2
    ) clear()
    if (packets.isEmpty()) originUs = startUs
    this.sampleRate = sampleRate
    this.channelCount = channelCount
    this.generation = generation
    this.sequence = sequence
    packets.addLast(Packet(nextFrame, bytes))
    nextFrame += frameCount
    while (packets.size > MAX_PACKETS || nextFrame - packets.first().firstFrame > maxFrames) {
      packets.removeFirst()
    }
  }

  fun snapshot(startSeconds: Double, endSeconds: Double, generation: Int): Snapshot? {
    if (!startSeconds.isFinite() || !endSeconds.isFinite() || startSeconds < 0 ||
      abs(endSeconds - startSeconds - CLIP_SECONDS) > 0.001
    ) return null
    val slice = synchronized(this) {
      if (this.generation != generation || packets.isEmpty()) return null
      val first = frameAt(startSeconds * US_PER_SECOND)
      val frames = CLIP_SECONDS * sampleRate
      if (first < packets.first().firstFrame || first > nextFrame - frames) return null
      Slice(packets.toList(), first, frames, sampleRate, channelCount)
    }
    // Packet bytes are immutable and retained by the slice even as the history
    // moves on. Copy only the requested range without holding the worker lock.
    val frameBytes = 2 * slice.channelCount
    val bytes = ByteArray(slice.frameCount * frameBytes)
    val end = slice.firstFrame + slice.frameCount
    for (packet in slice.packets) {
      val first = maxOf(packet.firstFrame, slice.firstFrame)
      val stop = minOf(packet.firstFrame + packet.bytes.size / frameBytes, end)
      if (first >= stop) continue
      packet.bytes.copyInto(
        bytes,
        (first - slice.firstFrame).toInt() * frameBytes,
        (first - packet.firstFrame).toInt() * frameBytes,
        (stop - packet.firstFrame).toInt() * frameBytes
      )
    }
    return Snapshot(bytes, slice.sampleRate, slice.channelCount)
  }

  private fun frameAt(timeUs: Double) = ((timeUs - originUs) * sampleRate / US_PER_SECOND).roundToLong()

  private companion object {
    const val CLIP_SECONDS = 15
    const val HISTORY_SECONDS = 30
    const val MAX_PACKETS = 4096
    const val US_PER_SECOND = 1_000_000.0
  }
}
