package expo.modules.lumoralivepcm

import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.SystemClock
import android.util.Base64
import expo.modules.core.arguments.ReadableArguments
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.Future
import kotlin.math.max
import kotlin.math.min

class LumoraLivePcmModule : Module() {
  private val streamLock = Any()
  private var streamer: PcmStreamer? = null

  override fun definition() = ModuleDefinition {
    Name("LumoraLivePcm")

    Events("onAudioSample")

    Function("isAvailable") {
      true
    }

    AsyncFunction("start") { options: ReadableArguments ->
      val uri = options.getString("uri", "") ?: ""
      require(uri.isNotBlank()) { "An audio URI is required." }
      val startPositionSeconds = max(0.0, options.getDouble("startPositionSeconds", 0.0))
      val playbackRate = options.getDouble("playbackRate", 1.0).coerceIn(0.25, 4.0)
      val isPlaying = options.getBoolean("isPlaying", true)

      synchronized(streamLock) {
        streamer?.stop()
        streamer = PcmStreamer(
          uri = uri,
          startPositionUs = (startPositionSeconds * MICROS_PER_SECOND).toLong(),
          initialPlaybackRate = playbackRate,
          initiallyPlaying = isPlaying,
          emitPcm16Chunk = ::emitPcm16Chunk
        ).also { it.start() }
      }
    }

    Function("pause") {
      synchronized(streamLock) { streamer }?.pause()
    }

    Function("resume") {
      synchronized(streamLock) { streamer }?.resume()
    }

    Function("seekTo") { seconds: Double ->
      synchronized(streamLock) { streamer }?.seekTo(max(0.0, seconds))
    }

    Function("setPlaybackRate") { rate: Double ->
      synchronized(streamLock) { streamer }?.setPlaybackRate(rate.coerceIn(0.25, 4.0))
    }

    AsyncFunction("stop") {
      synchronized(streamLock) {
        streamer?.stop()
        streamer = null
      }
    }

    OnDestroy {
      synchronized(streamLock) {
        streamer?.stop()
        streamer = null
      }
    }
  }

  private fun emitSample(frames: List<Double>, timestampSeconds: Double, sampleRate: Int) {
    sendEvent(
      "onAudioSample",
      mapOf(
        "frames" to frames,
        "sampleRate" to sampleRate,
        "timestamp" to timestampSeconds
      )
    )
  }

  private fun emitPcm16Chunk(
    bytes: ByteArray,
    mediaStartUs: Long,
    mediaEndUs: Long,
    frameCount: Int
  ) {
    sendEvent(
      "onAudioSample",
      mapOf(
        "byteLength" to bytes.size,
        "channelCount" to 1,
        "frameCount" to frameCount,
        "mediaEndTime" to (mediaEndUs.toDouble() / MICROS_PER_SECOND),
        "mediaStartTime" to (mediaStartUs.toDouble() / MICROS_PER_SECOND),
        "pcm16Base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
        "sampleRate" to TARGET_SAMPLE_RATE
      )
    )
  }

  private inner class PcmStreamer(
    private val uri: String,
    private val startPositionUs: Long,
    initialPlaybackRate: Double,
    initiallyPlaying: Boolean,
    private val emitPcm16Chunk: (ByteArray, Long, Long, Int) -> Unit
  ) {
    private val executor = Executors.newSingleThreadExecutor()
    private val controlLock = Object()
    @Volatile private var stopped = false
    @Volatile private var paused = !initiallyPlaying
    @Volatile private var playbackRate = initialPlaybackRate
    @Volatile private var pendingSeekUs: Long? = null
    private var future: Future<*>? = null
    private var lastPresentationUs = startPositionUs
    private var anchorMediaUs = startPositionUs
    private var anchorElapsedMs = SystemClock.elapsedRealtime()

    fun start() {
      future = executor.submit {
        var nextStartUs = startPositionUs
        while (!stopped) {
          val requestedSeekUs = decodeFrom(nextStartUs)
          nextStartUs = requestedSeekUs ?: break
        }
      }
    }

    fun stop() {
      stopped = true
      future?.cancel(true)
      executor.shutdownNow()
      synchronized(controlLock) {
        controlLock.notifyAll()
      }
    }

    fun pause() {
      paused = true
      resetAnchor(lastPresentationUs)
    }

    fun resume() {
      paused = false
      resetAnchor(lastPresentationUs)
      synchronized(controlLock) {
        controlLock.notifyAll()
      }
    }

    fun seekTo(seconds: Double) {
      pendingSeekUs = (seconds * MICROS_PER_SECOND).toLong()
      synchronized(controlLock) {
        controlLock.notifyAll()
      }
    }

    fun setPlaybackRate(rate: Double) {
      playbackRate = rate
      resetAnchor(lastPresentationUs)
      synchronized(controlLock) {
        controlLock.notifyAll()
      }
    }

    private fun decodeFrom(startUs: Long): Long? {
      val extractor = MediaExtractor()
      var decoder: MediaCodec? = null
      try {
        val parsedUri = Uri.parse(uri)
        if (
          parsedUri.scheme.equals("http", ignoreCase = true) ||
          parsedUri.scheme.equals("https", ignoreCase = true)
        ) {
          extractor.setDataSource(uri, emptyMap())
        } else {
          extractor.setDataSource(resolveContext(), parsedUri, null)
        }
        val trackIndex = selectAudioTrack(extractor)
        if (trackIndex < 0) return null

        extractor.selectTrack(trackIndex)
        val format = extractor.getTrackFormat(trackIndex)
        val mime = format.getString(MediaFormat.KEY_MIME) ?: return null
        extractor.seekTo(startUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC)

        decoder = MediaCodec.createDecoderByType(mime)
        decoder.configure(format, null, null, 0)
        decoder.start()

        var sampleRate = format.getIntegerOrDefault(MediaFormat.KEY_SAMPLE_RATE, 44100)
        var channelCount = format.getIntegerOrDefault(MediaFormat.KEY_CHANNEL_COUNT, 1)
        var inputEnded = false
        var outputEnded = false
        val bufferInfo = MediaCodec.BufferInfo()
        resetAnchor(startUs)

        while (!stopped && !outputEnded) {
          consumePendingSeek()?.let { return it }
          waitWhilePaused()
          consumePendingSeek()?.let { return it }

          if (!inputEnded) {
            val inputIndex = decoder.dequeueInputBuffer(BUFFER_TIMEOUT_US)
            if (inputIndex >= 0) {
              val inputBuffer = decoder.getInputBuffer(inputIndex)
              inputBuffer?.clear()
              val sampleSize = if (inputBuffer != null) {
                extractor.readSampleData(inputBuffer, 0)
              } else {
                -1
              }

              if (sampleSize < 0) {
                decoder.queueInputBuffer(
                  inputIndex,
                  0,
                  0,
                  0,
                  MediaCodec.BUFFER_FLAG_END_OF_STREAM
                )
                inputEnded = true
              } else {
                decoder.queueInputBuffer(inputIndex, 0, sampleSize, extractor.sampleTime, 0)
                extractor.advance()
              }
            }
          }

          val outputIndex = decoder.dequeueOutputBuffer(bufferInfo, BUFFER_TIMEOUT_US)
          when {
            outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
              val outputFormat = decoder.outputFormat
              sampleRate = outputFormat.getIntegerOrDefault(MediaFormat.KEY_SAMPLE_RATE, sampleRate)
              channelCount = outputFormat.getIntegerOrDefault(MediaFormat.KEY_CHANNEL_COUNT, channelCount)
            }
            outputIndex >= 0 -> {
              if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                outputEnded = true
              }

              val outputBuffer = decoder.getOutputBuffer(outputIndex)
              if (bufferInfo.size > 0 && outputBuffer != null) {
                val presentationUs = bufferInfo.presentationTimeUs
                lastPresentationUs = max(startUs, presentationUs)
                if (presentationUs >= startUs - SEEK_PREROLL_TOLERANCE_US) {
                  waitForPresentation(presentationUs)
                  val samples = pcm16ToMonoSamples(outputBuffer, bufferInfo, channelCount)
                  emitSamples(samples, presentationUs, sampleRate)
                }
              }
              decoder.releaseOutputBuffer(outputIndex, false)
            }
          }
        }
      } catch (_: Throwable) {
        return null
      } finally {
        try {
          decoder?.stop()
        } catch (_: Throwable) {
        }
        try {
          decoder?.release()
        } catch (_: Throwable) {
        }
        extractor.release()
      }
      return null
    }

    private fun selectAudioTrack(extractor: MediaExtractor): Int {
      for (index in 0 until extractor.trackCount) {
        val format = extractor.getTrackFormat(index)
        val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("audio/")) return index
      }
      return -1
    }

    private fun consumePendingSeek(): Long? {
      val seekUs = pendingSeekUs ?: return null
      pendingSeekUs = null
      lastPresentationUs = seekUs
      resetAnchor(seekUs)
      return seekUs
    }

    private fun waitWhilePaused() {
      while (!stopped && paused) {
        resetAnchor(lastPresentationUs)
        synchronized(controlLock) {
          controlLock.wait(PAUSE_WAIT_MS)
        }
      }
    }

    private fun waitForPresentation(presentationUs: Long) {
      while (!stopped && !paused) {
        val waitMs = synchronized(controlLock) {
          val mediaDeltaUs = presentationUs - anchorMediaUs
          val dueElapsedMs = anchorElapsedMs + (mediaDeltaUs / playbackRate / 1000.0).toLong()
          dueElapsedMs - SystemClock.elapsedRealtime()
        }
        if (waitMs <= MAX_PRESENTATION_SKEW_MS) return
        Thread.sleep(min(waitMs, PRESENTATION_WAIT_CHUNK_MS))
      }
    }

    private fun resetAnchor(mediaUs: Long) {
      synchronized(controlLock) {
        anchorMediaUs = mediaUs
        anchorElapsedMs = SystemClock.elapsedRealtime()
      }
    }

    private fun pcm16ToMonoSamples(
      buffer: ByteBuffer,
      info: MediaCodec.BufferInfo,
      channelCount: Int
    ): ShortArray {
      val channels = max(1, channelCount)
      val pcmBuffer = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
      pcmBuffer.position(info.offset)
      pcmBuffer.limit(info.offset + info.size)
      val totalSamples = info.size / BYTES_PER_PCM_16_SAMPLE
      val frameCount = totalSamples / channels
      val samples = ShortArray(frameCount)

      for (frameIndex in 0 until frameCount) {
        var sum = 0
        for (channelIndex in 0 until channels) {
          if (pcmBuffer.remaining() < BYTES_PER_PCM_16_SAMPLE) break
          sum += pcmBuffer.short.toInt()
        }
        samples[frameIndex] = (sum / channels).coerceIn(
          Short.MIN_VALUE.toInt(),
          Short.MAX_VALUE.toInt()
        ).toShort()
      }

      return samples
    }

    private fun emitSamples(samples: ShortArray, presentationUs: Long, sampleRate: Int) {
      if (samples.isEmpty()) return
      val pcm16Mono = resamplePcm16MonoToTarget(samples, sampleRate)
      val totalFrames = pcm16Mono.size / BYTES_PER_PCM_16_SAMPLE
      if (totalFrames <= 0) return

      var offset = 0
      while (offset < totalFrames && !stopped) {
        val chunkFrames = min(MAX_EVENT_FRAMES, totalFrames - offset)
        val chunkBytes = ByteArray(chunkFrames * BYTES_PER_PCM_16_SAMPLE)
        System.arraycopy(
          pcm16Mono,
          offset * BYTES_PER_PCM_16_SAMPLE,
          chunkBytes,
          0,
          chunkBytes.size
        )
        val mediaStartUs = presentationUs + framesToDurationUs(offset, TARGET_SAMPLE_RATE)
        val mediaEndUs = mediaStartUs + framesToDurationUs(chunkFrames, TARGET_SAMPLE_RATE)
        waitForPresentation(mediaEndUs)
        if (stopped || paused || pendingSeekUs != null) return
        emitPcm16Chunk(chunkBytes, mediaStartUs, mediaEndUs, chunkFrames)
        offset += chunkFrames
      }
    }

    private fun resamplePcm16MonoToTarget(samples: ShortArray, sampleRate: Int): ByteArray {
      val safeSampleRate = sampleRate.takeIf { it > 0 } ?: TARGET_SAMPLE_RATE
      val outputFrameCount = if (safeSampleRate == TARGET_SAMPLE_RATE) {
        samples.size
      } else {
        max(1, ((samples.size.toLong() * TARGET_SAMPLE_RATE) / safeSampleRate).toInt())
      }
      val output = ByteArray(outputFrameCount * BYTES_PER_PCM_16_SAMPLE)

      for (outputFrame in 0 until outputFrameCount) {
        val inputFrame = if (safeSampleRate == TARGET_SAMPLE_RATE) {
          outputFrame
        } else {
          min(
            samples.size - 1,
            ((outputFrame.toLong() * safeSampleRate) / TARGET_SAMPLE_RATE).toInt()
          )
        }
        val sample = samples[inputFrame].toInt()
        val outputOffset = outputFrame * BYTES_PER_PCM_16_SAMPLE
        output[outputOffset] = (sample and 0xff).toByte()
        output[outputOffset + 1] = ((sample shr 8) and 0xff).toByte()
      }

      return output
    }

    private fun framesToDurationUs(frameCount: Int, sampleRate: Int): Long {
      if (frameCount <= 0 || sampleRate <= 0) return 0L
      return (frameCount.toLong() * MICROS_PER_SECOND_LONG) / sampleRate
    }
  }

  private fun resolveContext() =
    appContext.reactContext ?: appContext.currentActivity?.applicationContext
      ?: throw IllegalStateException("Android context is unavailable.")

  private fun MediaFormat.getIntegerOrDefault(key: String, fallback: Int): Int =
    if (containsKey(key)) getInteger(key) else fallback

  companion object {
    private const val BUFFER_TIMEOUT_US = 10_000L
    private const val BYTES_PER_PCM_16_SAMPLE = 2
    private const val MAX_EVENT_FRAMES = 1600
    private const val MAX_PRESENTATION_SKEW_MS = 4L
    private const val MICROS_PER_SECOND = 1_000_000.0
    private const val MICROS_PER_SECOND_LONG = 1_000_000L
    private const val PAUSE_WAIT_MS = 50L
    private const val PRESENTATION_WAIT_CHUNK_MS = 20L
    private const val SEEK_PREROLL_TOLERANCE_US = 100_000L
    private const val TARGET_SAMPLE_RATE = 16_000
  }
}
