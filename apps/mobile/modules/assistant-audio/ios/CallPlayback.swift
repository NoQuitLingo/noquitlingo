import AVFoundation

enum CallError: Error { case outputUnavailable, inputUnavailable }

// All changes, including played-back receipts, run on the call's serial queue.
final class CallPlayback {
  private static let rate = 24_000
  private static let format = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1)!
  private static let liveLimit = rate * 960 / 1000
  private static let liveLead = rate * 320 / 1000

  private struct Slice {
    let buffer: AVAudioPCMBuffer
    let end: Int
    let packetEnd: Bool
  }

  private let queue: DispatchQueue
  private let progress: (Int, Int, Bool) -> Void
  var echo: PlaybackEcho? {
    didSet { updateInputGain() }
  }
  private weak var gainHeldOn: AVAudioInputNode?
  private var player: AVAudioPlayerNode?
  private var pending: ArraySlice<Slice> = []
  var hasPending: Bool { !pending.isEmpty }
  private var generation = 0
  private var epoch = 0
  private var submitted = 0
  private var played = 0
  private var lastVoice = 0
  private var buffering = false

  init(queue: DispatchQueue, progress: @escaping (Int, Int, Bool) -> Void) {
    self.queue = queue
    self.progress = progress
  }

  func attach(to engine: AVAudioEngine) {
    let node = AVAudioPlayerNode()
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: Self.format)
    player = node
  }

  // Voice I/O can amplify the remaining speaker pickup into clipped speech.
  // Keep echo cancellation on. Only suspend automatic gain during loudspeaker
  // playout with processed capture, and restore it as soon as either stops.
  private func updateInputGain() {
    if echo != nil, let player, player.isPlaying, let input = player.engine?.inputNode {
      if input.isVoiceProcessingAGCEnabled {
        input.isVoiceProcessingAGCEnabled = false
        gainHeldOn = input
      }
    } else if let input = gainHeldOn {
      if input.isVoiceProcessingEnabled { input.isVoiceProcessingAGCEnabled = true }
      gainHeldOn = nil
    }
  }

  // A hardware stop unschedules buffers but leaves the player attached. Invalidate
  // its old completions before restarting, and keep only the unconfirmed slices.
  func unschedule() {
    generation += 1
    player?.stop()
    updateInputGain()
  }

  func detach() {
    unschedule()
    player = nil
  }

  func resume() {
    for slice in pending { schedule(slice) }
    if !buffering { finish() }
  }

  func enqueue(_ pcm: UnsafeBufferPointer<Int16>, continuous: Bool) throws {
    let silent = continuous && !pcm.contains { $0 != 0 }
    let count = continuous ? min(pcm.count, Self.liveLimit) : pcm.count
    if continuous {
      let behind = submitted - played + count > Self.liveLimit
      if silent && (behind || lastVoice <= played) { return }
      // Continuous streams have no item receipts; discard stale speech after a stall.
      if behind {
        clear()
        progress(epoch, 0, false)
      }
      if pending.isEmpty { buffering = true }
    }

    // Take short playout receipts even when a network packet spans a whole phrase.
    var offset = pcm.count - count
    while offset < pcm.count {
      let length = min(Self.rate / 50, pcm.count - offset)
      guard let buffer = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: AVAudioFrameCount(length)),
            let out = buffer.floatChannelData?[0] else { throw CallError.outputUnavailable }
      buffer.frameLength = AVAudioFrameCount(length)
      for i in 0..<length { out[i] = Float(pcm[offset + i]) / 32768 }
      offset += length
      submitted += length
      let slice = Slice(buffer: buffer, end: submitted, packetEnd: offset == pcm.count)
      pending.append(slice)
      schedule(slice)
    }
    if !silent { lastVoice = submitted }
    if buffering && submitted - played < Self.liveLead {
      // GPT-Live has no end marker. Release a short tail after a gap.
      let end = submitted, current = epoch
      queue.asyncAfter(deadline: .now() + .milliseconds(120)) { [weak self] in
        guard let self, self.epoch == current, self.submitted == end else { return }
        self.finish()
      }
    } else {
      finish()
    }
  }

  func finish() {
    buffering = false
    guard !pending.isEmpty, let player, !player.isPlaying, player.engine?.isRunning == true else { return }
    player.play()
    updateInputGain()
    progress(epoch, played, true)
  }

  private func schedule(_ slice: Slice) {
    let current = generation, end = slice.end
    player?.scheduleBuffer(slice.buffer, completionCallbackType: .dataPlayedBack) { [weak self] type in
      // stop() can also complete scheduled buffers. Never credit cancelled audio.
      guard type == .dataPlayedBack else { return }
      self?.queue.async { [weak self] in
        guard let self, current == self.generation, self.player?.engine?.isRunning == true else { return }
        var notify = false
        while let first = self.pending.first, first.end <= end {
          self.played = first.end
          if let echo = self.echo, let channel = first.buffer.floatChannelData?[0] {
            echo.played(UnsafeBufferPointer(start: channel, count: Int(first.buffer.frameLength)))
          }
          notify = notify || first.packetEnd
          self.pending.removeFirst()
        }
        if self.pending.isEmpty {
          self.pending = []
          self.player?.pause()
          self.updateInputGain()
        }
        if notify { self.progress(self.epoch, self.played, self.lastVoice > self.played) }
      }
    }
  }

  func interrupt() -> Int {
    let heard = played
    epoch += 1
    clear()
    return heard
  }

  private func clear() {
    unschedule()
    pending = []
    submitted = 0
    played = 0
    lastVoice = 0
    buffering = false
  }
}
