package expo.modules.noquitlingomedia3audio

import android.content.Context
import android.util.Base64
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioOffloadSupport
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

@OptIn(markerClass = [UnstableApi::class])
internal class TappedRenderersFactory(
  context: Context,
  private val tap: Media3PcmTap
) : DefaultRenderersFactory(context) {
  override fun buildAudioSink(
    context: Context,
    enableFloatOutput: Boolean,
    enableAudioTrackPlaybackParams: Boolean
  ): AudioSink? {
    val delegate = DefaultAudioSink.Builder(context)
      .setEnableFloatOutput(false)
      .setEnableAudioTrackPlaybackParams(false)
      .build()
    return TappedAudioSink(delegate, tap)
  }
}

@OptIn(markerClass = [UnstableApi::class])
private class TappedAudioSink(
  sink: AudioSink,
  private val tap: Media3PcmTap
) : ForwardingAudioSink(sink) {
  override fun configure(audioSinkConfig: AudioSink.AudioSinkConfig) {
    super.configure(audioSinkConfig)
    tap.configure(audioSinkConfig.format)
  }

  override fun handleBuffer(
    buffer: ByteBuffer,
    presentationTimeUs: Long,
    encodedAccessUnitCount: Int
  ): Boolean {
    val beforePosition = buffer.position()
    val handledFully = super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
    val afterPosition = buffer.position()
    tap.captureConsumed(buffer, presentationTimeUs, beforePosition, afterPosition)
    return handledFully
  }

  override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
    tap.setOutputStreamOffsetUs(outputStreamOffsetUs)
    super.setOutputStreamOffsetUs(outputStreamOffsetUs)
  }

  override fun handleDiscontinuity() {
    tap.markDiscontinuity("audio_sink_discontinuity")
    super.handleDiscontinuity()
  }

  override fun flush() {
    tap.markDiscontinuity("audio_sink_flush")
    super.flush()
  }

  override fun reset() {
    tap.markDiscontinuity("audio_sink_reset")
    super.reset()
  }

  override fun release() {
    tap.markDiscontinuity("audio_sink_release")
    super.release()
  }

  override fun supportsFormat(format: Format): Boolean {
    if (isEncodedAudio(format)) return false
    return super.supportsFormat(format)
  }

  override fun getFormatSupport(format: Format): Int {
    if (isEncodedAudio(format)) return AudioSink.SINK_FORMAT_UNSUPPORTED
    return super.getFormatSupport(format)
  }

  override fun getFormatOffloadSupport(format: Format): AudioOffloadSupport {
    return AudioOffloadSupport.DEFAULT_UNSUPPORTED
  }

  override fun enableTunnelingV21() {
    tap.markDiscontinuity("tunneling_blocked")
    super.disableTunneling()
  }

  @RequiresApi(29)
  override fun setOffloadMode(offloadMode: Int) {
    super.setOffloadMode(AudioSink.OFFLOAD_MODE_DISABLED)
  }

  private fun isEncodedAudio(format: Format): Boolean {
    val mimeType = format.sampleMimeType ?: return false
    return mimeType.startsWith("audio/") && mimeType != MimeTypes.AUDIO_RAW
  }
}

@OptIn(markerClass = [UnstableApi::class])
internal class Media3PcmTap(
  val sourceGeneration: Int,
  emitPcm: Boolean,
  retainRecentReplay: Boolean,
  private val emitChunk: (Map<String, Any?>) -> Unit,
  private val emitProbeEvent: (String, Map<String, Any?>) -> Unit
) {
  private val queue = LinkedBlockingDeque<TapWorkItem>(MAX_QUEUE_PACKETS)
  private val queueLock = Any()
  private val worker = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "NoQuitLingoMedia3PcmTap").apply { isDaemon = true }
  }
  private val workerFuture: Future<*>
  private val formatLock = Any()
  private val bufferLock = Any()
  private val tapGenerationCounter = AtomicInteger(0)
  private val copiedByteCount = AtomicLong(0)
  private val droppedPacketCount = AtomicLong(0)
  private val emittedChunkCount = AtomicLong(0)
  private val emittedFrameCount = AtomicLong(0)
  private val packetSequence = AtomicLong(0)
  private val chunkSequence = AtomicLong(0)
  private val unsupportedPacketCount = AtomicLong(0)
  @Volatile private var emitPcm = emitPcm
  @Volatile private var running = true
  @Volatile private var outputStreamOffsetUs = 0L
  @Volatile private var tapFormat: TapFormat? = null
  private var bufferKey: BufferKey? = null
  private var bufferFirstPosition = 0
  private val replayHistory = if (retainRecentReplay) Media3ReplayPcmHistory() else null
  private val chunkAccumulator = Media3PcmChunkAccumulator(
    maxFrames = MAX_OUTPUT_CHUNK_FRAMES,
    sampleRate = TARGET_SAMPLE_RATE,
    emit = emit@ { chunk ->
      if (!running) return@emit
      val frameCount = chunk.pcm16Mono.size / BYTES_PER_PCM_16_SAMPLE
      emittedChunkCount.incrementAndGet()
      emittedFrameCount.addAndGet(frameCount.toLong())
      emitChunk(
        mapOf(
          "byteLength" to chunk.pcm16Mono.size,
          "channelCount" to 1,
          "droppedPacketCount" to droppedPacketCount.get(),
          "frameCount" to frameCount,
          "mediaEndTime" to (chunk.mediaEndUs.toDouble() / MICROS_PER_SECOND),
          "mediaStartTime" to (chunk.mediaStartUs.toDouble() / MICROS_PER_SECOND),
          "pcm16Base64" to Base64.encodeToString(chunk.pcm16Mono, Base64.NO_WRAP),
          "sampleRate" to TARGET_SAMPLE_RATE,
          "sequence" to chunkSequence.getAndIncrement(),
          "sourceGeneration" to chunk.sourceGeneration,
          "tapGeneration" to chunk.tapGeneration
        )
      )
    }
  )

  val tapGeneration: Int
    get() = tapGenerationCounter.get()

  init {
    workerFuture = worker.submit { drainQueue() }
  }

  fun configure(format: Format) {
    val sampleRate = if (format.sampleRate == Format.NO_VALUE) 0 else format.sampleRate
    val channelCount = if (format.channelCount == Format.NO_VALUE) 0 else format.channelCount
    val pcmEncoding = format.pcmEncoding
    val nextFormat = if (
      format.sampleMimeType == MimeTypes.AUDIO_RAW &&
      pcmEncoding == C.ENCODING_PCM_16BIT &&
      sampleRate > 0 &&
      channelCount > 0
    ) {
      TapFormat(sampleRate = sampleRate, channelCount = channelCount, pcmEncoding = pcmEncoding)
    } else {
      null
    }

    synchronized(formatLock) {
      if (tapFormat != nextFormat) {
        tapFormat = nextFormat
        bumpGenerationLocked("format_changed")
      }
    }

    if (nextFormat == null) {
      emitProbeEvent(
        "unsupported_format",
        mapOf(
          "message" to "Only decoded PCM16 audio/raw is captured in the Phase 0 tap.",
          "sourceGeneration" to sourceGeneration,
          "tapGeneration" to tapGeneration
        )
      )
    }
  }

  fun markDiscontinuity(reason: String) {
    synchronized(formatLock) {
      bumpGenerationLocked(reason)
    }
  }

  fun setEmitPcmEnabled(enabled: Boolean) {
    synchronized(formatLock) {
      if (emitPcm == enabled) return
      emitPcm = enabled
      bumpGenerationLocked(if (enabled) "pcm_enabled" else "pcm_disabled")
    }
  }

  fun setOutputStreamOffsetUs(offsetUs: Long) {
    outputStreamOffsetUs = offsetUs
    emitProbeEvent(
      "output_stream_offset",
      mapOf(
        "message" to "Media3 output stream offset updated.",
        "positionMs" to (offsetUs / 1000L),
        "sourceGeneration" to sourceGeneration,
        "tapGeneration" to tapGeneration
      )
    )
  }

  fun captureConsumed(
    buffer: ByteBuffer,
    presentationTimeUs: Long,
    beforePosition: Int,
    afterPosition: Int
  ) {
    if (presentationTimeUs == C.TIME_UNSET || afterPosition <= beforePosition) return

    val captureState = synchronized(formatLock) {
      if (!running || !emitPcm) return
      tapFormat?.let { format ->
        TapCaptureState(format = format, tapGeneration = tapGenerationCounter.get())
      }
    } ?: run {
      unsupportedPacketCount.incrementAndGet()
      return
    }
    val format = captureState.format
    val bytesPerInputFrame = format.channelCount * BYTES_PER_PCM_16_SAMPLE
    if (bytesPerInputFrame <= 0) return

    val consumedBytes = afterPosition - beforePosition
    val alignedBytes = consumedBytes - (consumedBytes % bytesPerInputFrame)
    if (alignedBytes <= 0) return

    val mediaPresentationTimeUs = max(0L, presentationTimeUs - outputStreamOffsetUs)
    val mediaStartUs = synchronized(bufferLock) {
      val nextBufferKey = BufferKey(
        identity = System.identityHashCode(buffer),
        limit = buffer.limit(),
        presentationTimeUs = mediaPresentationTimeUs
      )
      if (bufferKey != nextBufferKey || beforePosition < bufferFirstPosition) {
        bufferKey = nextBufferKey
        bufferFirstPosition = beforePosition
      }
      val offsetBytes = max(0, beforePosition - bufferFirstPosition)
      val offsetFrames = offsetBytes / bytesPerInputFrame
      mediaPresentationTimeUs + framesToDurationUs(offsetFrames, format.sampleRate)
    }
    val inputFrameCount = alignedBytes / bytesPerInputFrame
    val mediaEndUs = mediaStartUs + framesToDurationUs(inputFrameCount, format.sampleRate)
    val bytes = ByteArray(alignedBytes)
    val copy = buffer.duplicate()
    copy.position(beforePosition)
    copy.limit(beforePosition + alignedBytes)
    copy.get(bytes)

    copiedByteCount.addAndGet(alignedBytes.toLong())
    offerPacket(
      TapPacket(
        bytes = bytes,
        channelCount = format.channelCount,
        mediaEndUs = mediaEndUs,
        mediaStartUs = mediaStartUs,
        sampleRate = format.sampleRate,
        sequence = packetSequence.getAndIncrement(),
        sourceGeneration = sourceGeneration,
        tapGeneration = captureState.tapGeneration
      )
    )
  }

  fun snapshotRecentReplayAudio(
    startSeconds: Double,
    endSeconds: Double,
    expectedSource: Int,
    expectedTap: Int
  ): Map<String, Any>? {
    if (!running || sourceGeneration != expectedSource || tapGeneration != expectedTap) return null
    val replay = replayHistory?.snapshot(startSeconds, endSeconds, expectedTap) ?: return null
    val encoded = Base64.encodeToString(replay.bytes, Base64.NO_WRAP)
    if (!running || tapGeneration != expectedTap) return null
    return mapOf(
      "pcm16Base64" to encoded,
      "sampleRate" to replay.sampleRate,
      "channelCount" to replay.channelCount
    )
  }

  fun snapshotStats(): Map<String, Any> = mapOf(
    "copiedByteCount" to copiedByteCount.get(),
    "droppedPacketCount" to droppedPacketCount.get(),
    "emittedChunkCount" to emittedChunkCount.get(),
    "emittedFrameCount" to emittedFrameCount.get(),
    "queuedPacketCount" to queue.count { it is TapPacket },
    "sourceGeneration" to sourceGeneration,
    "tapGeneration" to tapGeneration,
    "unsupportedPacketCount" to unsupportedPacketCount.get()
  )

  fun stop() {
    running = false
    workerFuture.cancel(true)
    worker.shutdownNow()
    replayHistory?.clear()
    synchronized(queueLock) {
      queue.clear()
    }
  }

  private fun bumpGenerationLocked(reason: String) {
    synchronized(bufferLock) {
      bufferKey = null
      bufferFirstPosition = 0
    }
    val nextGeneration = tapGenerationCounter.incrementAndGet()
    synchronized(queueLock) {
      queue.clear()
      check(
        queue.offer(
          TapDiscontinuity(
            reason = reason,
            sourceGeneration = sourceGeneration,
            tapGeneration = nextGeneration
          )
        )
      )
    }
  }

  private fun offerPacket(packet: TapPacket) {
    var dropped = false
    val queued = synchronized(formatLock) {
      if (
        !running ||
        !emitPcm ||
        packet.tapGeneration != tapGenerationCounter.get()
      ) {
        false
      } else {
        synchronized(queueLock) {
          if (queue.offer(packet)) {
            true
          } else {
            val oldestPacket = queue.firstOrNull { it is TapPacket }
            if (oldestPacket == null) {
              false
            } else {
              queue.remove(oldestPacket)
              dropped = true
              queue.offer(packet)
            }
          }
        }
      }
    }
    if (dropped || !queued) {
      droppedPacketCount.incrementAndGet()
    }
  }

  private fun drainQueue() {
    while (running) {
      try {
        val work = queue.poll(250, TimeUnit.MILLISECONDS) ?: continue
        when (work) {
          is TapPacket -> processPacket(work)
          is TapDiscontinuity -> processDiscontinuity(work)
        }
      } catch (_: InterruptedException) {
        if (!running) return
      } catch (error: Throwable) {
        emitProbeEvent(
          "tap_worker_error",
          mapOf(
            "message" to (error.message ?: "PCM tap worker error"),
            "sourceGeneration" to sourceGeneration,
            "tapGeneration" to tapGeneration
          )
        )
      }
    }
  }

  private fun processDiscontinuity(discontinuity: TapDiscontinuity) {
    chunkAccumulator.reset()
    replayHistory?.clear()
    emitProbeEvent(
      "tap_discontinuity",
      mapOf(
        "reason" to discontinuity.reason,
        "sourceGeneration" to discontinuity.sourceGeneration,
        "tapGeneration" to discontinuity.tapGeneration
      )
    )
  }

  private fun processPacket(packet: TapPacket) {
    if (!running) return
    replayHistory?.append(
      packet.bytes, packet.mediaStartUs, packet.sampleRate, packet.channelCount,
      packet.tapGeneration, packet.sequence
    )
    val pcm16Mono = resampleToPcm16Mono(packet)
    if (pcm16Mono.isEmpty()) return

    chunkAccumulator.accept(
      Media3PcmChunkSegment(
        mediaStartUs = packet.mediaStartUs,
        pcm16Mono = pcm16Mono,
        sourceGeneration = packet.sourceGeneration,
        tapGeneration = packet.tapGeneration
      )
    )
  }

  private fun resampleToPcm16Mono(packet: TapPacket): ByteArray {
    val inputFrameSize = packet.channelCount * BYTES_PER_PCM_16_SAMPLE
    val inputFrameCount = packet.bytes.size / inputFrameSize
    if (inputFrameCount <= 0) return ByteArray(0)

    val outputFrameCount = max(
      1,
      ((inputFrameCount.toLong() * TARGET_SAMPLE_RATE) / packet.sampleRate).toInt()
    )
    val output = ByteArray(outputFrameCount * BYTES_PER_PCM_16_SAMPLE)

    for (outputFrame in 0 until outputFrameCount) {
      val inputFrame = min(
        inputFrameCount - 1,
        ((outputFrame.toLong() * packet.sampleRate) / TARGET_SAMPLE_RATE).toInt()
      )
      var sampleSum = 0
      for (channel in 0 until packet.channelCount) {
        val sampleOffset = ((inputFrame * packet.channelCount) + channel) * BYTES_PER_PCM_16_SAMPLE
        sampleSum += readLittleEndianPcm16(packet.bytes, sampleOffset)
      }
      val monoSample = (sampleSum / packet.channelCount).coerceIn(
        Short.MIN_VALUE.toInt(),
        Short.MAX_VALUE.toInt()
      )
      val outputOffset = outputFrame * BYTES_PER_PCM_16_SAMPLE
      output[outputOffset] = (monoSample and 0xff).toByte()
      output[outputOffset + 1] = ((monoSample shr 8) and 0xff).toByte()
    }

    return output
  }

  private fun readLittleEndianPcm16(bytes: ByteArray, offset: Int): Int {
    val low = bytes[offset].toInt() and 0xff
    val high = bytes[offset + 1].toInt()
    return (high shl 8) or low
  }

  private fun framesToDurationUs(frameCount: Int, sampleRate: Int): Long {
    if (frameCount <= 0 || sampleRate <= 0) return 0L
    return (frameCount.toLong() * MICROS_PER_SECOND) / sampleRate
  }

  private data class BufferKey(
    val identity: Int,
    val limit: Int,
    val presentationTimeUs: Long
  )

  private data class TapFormat(
    val channelCount: Int,
    val pcmEncoding: Int,
    val sampleRate: Int
  )

  private data class TapCaptureState(
    val format: TapFormat,
    val tapGeneration: Int
  )

  private sealed interface TapWorkItem

  private data class TapDiscontinuity(
    val reason: String,
    val sourceGeneration: Int,
    val tapGeneration: Int
  ) : TapWorkItem

  private data class TapPacket(
    val bytes: ByteArray,
    val channelCount: Int,
    val mediaEndUs: Long,
    val mediaStartUs: Long,
    val sampleRate: Int,
    val sequence: Long,
    val sourceGeneration: Int,
    val tapGeneration: Int
  ) : TapWorkItem

  companion object {
    private const val BYTES_PER_PCM_16_SAMPLE = 2
    private const val MAX_OUTPUT_CHUNK_FRAMES = 640
    private const val MAX_QUEUE_PACKETS = 24
    private const val MICROS_PER_SECOND = 1_000_000L
    private const val TARGET_SAMPLE_RATE = 16_000
  }
}

internal fun emptyStats(): Map<String, Any> = mapOf(
  "copiedByteCount" to 0L,
  "droppedPacketCount" to 0L,
  "emittedChunkCount" to 0L,
  "emittedFrameCount" to 0L,
  "queuedPacketCount" to 0,
  "sourceGeneration" to 0,
  "tapGeneration" to 0,
  "unsupportedPacketCount" to 0L
)
