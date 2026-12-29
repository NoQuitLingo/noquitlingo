package expo.modules.assistantaudio

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.sharedobjects.SharedObject
import java.util.concurrent.atomic.AtomicBoolean

private const val RATE = 24_000
private const val FRAMES_PER_MS = RATE / 1000
private const val BASE_LEAD_MS = 320
// This is the emergency memory ceiling (1.44 MB), not the startup target.
// A recovered socket can deliver the middle of a long reply in one burst.
private const val MAX_FRAMES = RATE * 30

// One mono PCM16 stream per continuous reply session. The Expo capture stream
// still owns communication routing. Never wait for the speaker on the JS thread.
class ContinuousPlayback(
  context: AppContext,
  private val manager: AudioManager,
  private val diagnostics: Boolean
) : SharedObject(context) {
  private class Packet(val data: ByteArray, val silent: Boolean) {
    var offset = 0
    val remaining get() = (data.size - offset) / 2
  }

  private val thread = HandlerThread("AssistantPlayback", Process.THREAD_PRIORITY_AUDIO).apply { start() }
  private val worker = Handler(thread.looper)
  private val closed = AtomicBoolean()
  private val tick = Runnable { guarded { pump() } }
  private val pending = ArrayDeque<Packet>()
  private var track: AudioTrack? = null
  private var running = false
  private var background = false
  private var focusHeld = false
  private var interrupted = false
  private var written = 0L
  private var voiceEnd = 0L
  private var leadMs = BASE_LEAD_MS
  private var expectedAt = 0L
  private var waitingSince = 0L

  private var reportedPlaying = false
  private var reportedHead = 0L
  private var reportedUnderruns = 0
  private var droppedVoiceFrames = 0
  private var gapFlushes = 0
  private var lastReport = 0L

  private val focusChange = AudioManager.OnAudioFocusChangeListener { change ->
    dispatch {
      if (!focusHeld) return@dispatch
      interrupted = change != AudioManager.AUDIOFOCUS_GAIN
      if (change == AudioManager.AUDIOFOCUS_LOSS) {
        // Permanent loss has no matching gain callback.
        abandonFocus()
        interrupted = false
        pending.clear()
        releaseTrack()
        report(0, 0, ended = true)
      } else pump()
    }
  }

  fun setBackground(value: Boolean) = dispatch {
    background = value
    pump()
  }

  fun enqueue(pcm: ByteArray) {
    val arrival = SystemClock.elapsedRealtime()
    dispatch {
      // Decay the recent peak lateness slowly. A long pause between turns
      // isn't jitter. Apply the new lead only on startup or after a drain.
      val late = arrival - expectedAt
      leadMs = maxOf(BASE_LEAD_MS, leadMs - 2)
      if (late in 1L..1000L) leadMs = maxOf(leadMs, minOf(540, 240 + late.toInt()))
      expectedAt = arrival + pcm.size / (2 * FRAMES_PER_MS)

      val silent = pcm.all { it == 0.toByte() }
      val head = position()
      if (silent) {
        // Preserve pauses within speech, but don't open an idle output or
        // extend an already excessive delay with more digital silence.
        if (head >= voiceEnd && pending.none { !it.silent }) return@dispatch
        // Keep a separation between words even while catching up.
        if (pending.lastOrNull()?.silent == true && queued(head) >= (leadMs + 120) * FRAMES_PER_MS) return@dispatch
      }
      if (pending.isEmpty()) waitingSince = arrival
      pending.addLast(Packet(pcm, silent))
      trim(queued(head) - MAX_FRAMES)
      pump()
    }
  }

  fun finish() = dispatch { pump(force = true) }

  private fun position() = (track?.playbackHeadPosition ?: 0).toLong() and 0xffffffffL
  private fun queued(head: Long) = (written - head).toInt() + pending.sumOf { it.remaining }

  // Only touch samples not yet submitted to Android. Remove digital silence
  // first, then just the excess oldest speech, never the whole queue.
  private fun trim(excess: Int) {
    var left = excess
    while (left > 0 && pending.isNotEmpty()) {
      val packet = pending.firstOrNull { it.silent } ?: pending.first()
      val frames = minOf(packet.remaining, left)
      if (!packet.silent) droppedVoiceFrames += frames
      packet.offset += frames * 2
      if (packet.remaining == 0) pending.remove(packet)
      left -= frames
    }
  }

  @Suppress("DEPRECATION")
  private fun pump(force: Boolean = false) {
    worker.removeCallbacks(tick)
    val head = position()
    val now = SystemClock.elapsedRealtime()
    if (background || interrupted) {
      if (running) track?.pause()
      running = false
      report(head, queued(head))
      return
    }
    if (running && head == written) {
      track?.pause()
      running = false
      report(head, 0, ended = true)
    }
    val frames = queued(head)
    if (frames == 0) {
      abandonFocus()
      return
    }
    if (!running && written == head && frames < leadMs * FRAMES_PER_MS && !force) {
      // GPT-Live doesn't send an end marker. A very short phrase must also
      // start by the deadline, even if no further packets arrive.
      val wait = waitingSince + leadMs - now
      if (wait > 0) {
        report(head, frames)
        worker.postDelayed(tick, wait)
        return
      }
      gapFlushes++
    }
    if (!focusHeld) {
      focusHeld = manager.requestAudioFocus(focusChange, AudioManager.STREAM_VOICE_CALL,
        AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
      check(focusHeld)
    }
    val output = track ?: openTrack()
    while (pending.isNotEmpty()) {
      val packet = pending.first()
      val count = output.write(packet.data, packet.offset, packet.remaining * 2, AudioTrack.WRITE_NON_BLOCKING)
      check(count >= 0)
      if (count == 0) break
      packet.offset += count
      written += count / 2
      if (!packet.silent) voiceEnd = written
      if (packet.remaining == 0) pending.removeFirst()
    }
    if (!running) {
      // Before API 31 a short tail cannot lower the hardware start threshold.
      if (Build.VERSION.SDK_INT < 31 && pending.isEmpty()) {
        val missing = output.bufferSizeInFrames - (written - head).toInt()
        if (missing > 0) {
          val count = output.write(ByteArray(missing * 2), 0, missing * 2, AudioTrack.WRITE_NON_BLOCKING)
          check(count >= 0)
          written += count / 2
        }
      }
      output.play()
      running = true
    }
    report(head, frames)
    worker.postDelayed(tick, 20)
  }

  private fun openTrack(): AudioTrack {
    val minBytes = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
    check(minBytes > 0)
    val output = AudioTrack.Builder()
      .setAudioAttributes(AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
      .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE)
        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setBufferSizeInBytes(maxOf(minBytes, 120 * FRAMES_PER_MS * 2))
      .build()
    track = output
    if (Build.VERSION.SDK_INT >= 31) output.setStartThresholdInFrames(1)
    return output
  }

  private fun report(head: Long, frames: Int, ended: Boolean = false) {
    val playing = running && head < voiceEnd
    val now = SystemClock.elapsedRealtime()
    if (playing == reportedPlaying && (!diagnostics || (!ended && now - lastReport < 60))) return
    val underruns = track?.underrunCount ?: 0
    emit("status", mapOf(
      "playing" to playing, "ended" to ended, "buffering" to (!running && frames > 0),
      "queuedFrames" to frames, "leadMs" to leadMs,
      "playedFrames" to (head - reportedHead).toInt(), "droppedVoiceFrames" to droppedVoiceFrames,
      "underruns" to (underruns - reportedUnderruns), "gapFlushes" to gapFlushes
    ))
    reportedPlaying = playing
    reportedHead = head
    reportedUnderruns = underruns
    lastReport = now
    droppedVoiceFrames = 0
    gapFlushes = 0
  }

  private fun dispatch(action: () -> Unit) {
    if (!closed.get()) worker.post { guarded(action) }
  }

  private fun guarded(action: () -> Unit) {
    if (closed.get()) return
    try {
      action()
    } catch (_: RuntimeException) {
      if (!closed.get()) emit("failure")
      close()
    }
  }

  @Suppress("DEPRECATION")
  private fun abandonFocus() {
    if (focusHeld) manager.abandonAudioFocus(focusChange)
    focusHeld = false
  }

  private fun releaseTrack() {
    track?.let { output ->
      try {
        output.pause()
        output.flush()
      } catch (_: IllegalStateException) {
        // The output may already have been invalidated by a route loss.
      } finally {
        output.release()
      }
    }
    track = null
    written = 0
    voiceEnd = 0
    reportedHead = 0
    reportedUnderruns = 0
    running = false
  }

  fun close() {
    if (!closed.compareAndSet(false, true)) return
    worker.removeCallbacksAndMessages(null)
    worker.postAtFrontOfQueue {
      try {
        pending.clear()
        releaseTrack()
        abandonFocus()
      } finally {
        thread.quit()
      }
    }
  }

  override fun sharedObjectDidRelease() {
    close()
    super.sharedObjectDidRelease()
  }
}
