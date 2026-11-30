package expo.modules.clipwaveform

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.SystemClock
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.roundToInt

class ClipWaveformModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ClipWaveform")
    AsyncFunction("peaks") { uri: String, bins: Int ->
      val url = Uri.parse(uri)
      require(url.scheme == "file" && bins in 1..512)
      val root = File(requireNotNull(appContext.reactContext).filesDir, "client-content/podcast-clips").canonicalFile
      val file = File(requireNotNull(url.path)).canonicalFile
      require(file.parentFile == root && file.extension == "m4a" && file.length() in 1L..16L * 1024 * 1024)
      extractPeaks(file, bins)
    }
  }
}

// Decode the complete local AAC track to PCM without an AudioTrack, audio focus,
// or a second playback clock. Only this small array crosses the native bridge.
private fun extractPeaks(file: File, bins: Int): List<Int> {
  val extractor = MediaExtractor()
  try {
    extractor.setDataSource(file.path)
    val track = (0 until extractor.trackCount).first { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true }
    val format = extractor.getTrackFormat(track)
    val duration = format.getLong(MediaFormat.KEY_DURATION)
    require(duration in 1..32_000_000L)
    extractor.selectTrack(track)
    val decoder = MediaCodec.createDecoderByType(requireNotNull(format.getString(MediaFormat.KEY_MIME)))
    try {
      decoder.configure(format, null, null, 0)
      decoder.start()
      val deadline = SystemClock.elapsedRealtime() + 15_000
      val info = MediaCodec.BufferInfo()
      val peaks = IntArray(bins)
      var output = format
      var inputDone = false
      var framesRead = 0L
      while (true) {
        check(SystemClock.elapsedRealtime() < deadline) { "Clip waveform decoder timed out" }
        if (!inputDone) {
          val index = decoder.dequeueInputBuffer(5_000)
          if (index >= 0) {
            val data = requireNotNull(decoder.getInputBuffer(index))
            data.clear()
            val size = extractor.readSampleData(data, 0)
            inputDone = size < 0
            if (inputDone) decoder.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            else {
              decoder.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }
        val index = decoder.dequeueOutputBuffer(info, 5_000)
        if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) output = decoder.outputFormat
        if (index < 0) continue
        if (info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
          val pcm = requireNotNull(decoder.getOutputBuffer(index)).order(ByteOrder.nativeOrder())
          pcm.position(info.offset)
          pcm.limit(info.offset + info.size)
          val rate = output.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          val channels = output.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
          val encoding = if (output.containsKey(MediaFormat.KEY_PCM_ENCODING)) output.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
          require(encoding == AudioFormat.ENCODING_PCM_16BIT || encoding == AudioFormat.ENCODING_PCM_FLOAT)
          val floats = encoding == AudioFormat.ENCODING_PCM_FLOAT
          val frames = info.size / ((if (floats) 4 else 2) * channels)
          framesRead += frames
          for (frame in 0 until frames) {
            var peak = 0
            repeat(channels) {
              val amplitude = if (floats) (abs(pcm.float).coerceAtMost(1f) * 32768).roundToInt() else abs(pcm.short.toInt())
              if (amplitude > peak) peak = amplitude
            }
            val time = info.presentationTimeUs + frame * 1_000_000L / rate
            if (time in 0 until duration) {
              val bin = (time * bins / duration).toInt()
              if (peak > peaks[bin]) peaks[bin] = peak
            }
          }
        }
        decoder.releaseOutputBuffer(index, false)
        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
      }
      check(framesRead > 0)
      return peaks.map { (it * 255 + 16384) / 32768 }
    } finally {
      decoder.release()
    }
  } finally {
    extractor.release()
  }
}
