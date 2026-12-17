import Accelerate
import Foundation

// Voice I/O can leave short, loud pieces of the reply in the processed mic.
// Compare the *detail* of the two spectra: gain, phase and the broad frequency
// response of the speaker change in the room, but the harmonic peaks survive.
// One instance per loudspeaker capture. Only the call queue touches it.
final class PlaybackEcho {
  // Both streams are averaged down to 8 kHz. A 5 ms hop lets short, distorted
  // bursts line up without having to relax the match for an unrelated voice.
  private static let size = 256 // 32 ms Hann window
  private static let hop = 40
  private static let bins = 5..<114
  private static let bandFloor = [Float](repeating: 0, count: bins.count)
  private static let referenceExpiry = 0.18
  private static let clearMatch: Float = 0.38
  private static let window = vDSP.window(ofType: Float.self, usingSequence: .hanningDenormalized,
                                          count: size, isHalfWindow: false)
  private let transform = vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(size), .FORWARD)
  private let zeros = [Float](repeating: 0, count: size)
  private var real = [Float](repeating: 0, count: size)
  private var imaginary = [Float](repeating: 0, count: size)
  private var pending = [Float]()
  private var history = [Spectrum?]()
  private var lastPlayed = -Double.infinity
  private var echoDelayHops = 0
  private var lastSimilarity: Float = 0
  private var tailSamples = 0
  private var nearSamples = 0
  private var micOverlap = [Int16]()

  deinit { if let transform { vDSP_DFT_DestroySetup(transform) } }

  // Only confirmed 24 kHz playout, never queued or cancelled audio. Packet
  // boundaries need not coincide with either a hop or an analysis window.
  func played(_ pcm: UnsafeBufferPointer<Float>) {
    let now = ProcessInfo.processInfo.systemUptime
    if now - lastPlayed > Self.referenceExpiry {
      tailSamples = 0
      nearSamples = 0
      micOverlap.removeAll(keepingCapacity: true)
      history.removeAll(keepingCapacity: true)
      pending.removeAll(keepingCapacity: true)
    }
    lastPlayed = now
    pending.append(contentsOf: pcm)
    while pending.count >= Self.size * 3 {
      let samples = (0..<Self.size).map { index -> Float in
        let i = index * 3
        return (pending[i] + pending[i + 1] + pending[i + 2]) / 3
      }
      history.append(spectrum(samples, speaker: true))
      if history.count > 64 { history.removeFirst() } // 320 ms
      pending.removeFirst(Self.hop * 3)
    }
  }

  // A 40 ms packet only fits two windows. Include the prior 20 ms so the
  // four-window speech guards still work, without waiting for future samples.
  func matchesPacket(_ pcm: UnsafeBufferPointer<Int16>) -> Bool {
    let overlap = 4 * Self.hop * 2
    let samples = micOverlap + pcm
    micOverlap = Array(pcm.suffix(overlap))
    guard samples.count == pcm.count + overlap else { return false }
    return samples.withUnsafeBufferPointer { matches($0, overlap: overlap) }
  }

  // Look for a common acoustic delay across the current 16 kHz mic buffer.
  // Never wait for more audio, change the gain or gate on loudness alone.
  func matches(_ pcm: UnsafeBufferPointer<Int16>, overlap: Int = 0) -> Bool {
    let followingEcho = tailSamples > 0
    let interrupting = nearSamples > 0
    tailSamples = max(0, tailSamples - (pcm.count - overlap))
    nearSamples = max(0, nearSamples - (pcm.count - overlap))
    guard !history.isEmpty, ProcessInfo.processInfo.systemUptime - lastPlayed < Self.referenceExpiry,
          pcm.count >= Self.size * 2 else { return false }
    let input = stride(from: 0, through: pcm.count - Self.size * 2, by: Self.hop * 2).map { start in
      spectrum((0..<Self.size).map { index -> Float in
        let i = start + index * 2
        return (Float(pcm[i]) + Float(pcm[i + 1])) / 65536
      })
    }
    let weight = input.reduce(Float.zero) { $0 + ($1?.level ?? 0) }
    guard weight > 0 else { return false }
    let quiet = weight < 0.010 * Float(input.count) // mean window level below -40 dBFS
    // A loud direct path arrives sooner than faint reflections. Don't confuse
    // a new syllable with similar sounds much earlier in the reply.
    let earliest = 1 - input.count
    let oldest = quiet ? earliest : max(earliest, history.count - input.count - 30)
    var best: Float = 0
    var alignment = 0
    for start in oldest..<history.count {
      var score: Float = 0
      for (i, frame) in input.enumerated() {
        guard let frame, history.indices.contains(start + i), let ref = history[start + i] else { continue }
        score += frame.level * vDSP.dot(frame.detail, ref.detail)
      }
      if score > best { best = score; alignment = start }
    }
    let similarity = best / weight
    let delay = history.count - alignment - input.count
    // Voice I/O can leave a distorted end to an otherwise clear match. Require
    // both a consistent delay and fresh matching peaks even in this short tail.
    let aligned = followingEcho && abs(delay - echoDelayHops) <= 14 // 70 ms
    guard similarity > (aligned ? 0.20 : Self.clearMatch) else {
      // Keep the rest of a distinct voice intact while the provider interrupts.
      if !quiet && similarity < 0.30 {
        nearSamples = 16 * 500
        tailSamples = 0
      }
      return false
    }
    guard !interrupting else { return false }
    if overlap > 0 {
      // An old echo must not silence a new voice or renew its own tail. Require
      // a match at the same delay in windows entirely inside the new packet.
      var fresh: Float = 0, level: Float = 0
      for i in input.indices.dropFirst(overlap / (Self.hop * 2)) {
        guard let frame = input[i] else { continue }
        level += frame.level
        if history.indices.contains(alignment + i), let ref = history[alignment + i] {
          fresh += frame.level * vDSP.dot(frame.detail, ref.detail)
        }
      }
      guard fresh > level * (similarity > Self.clearMatch ? Self.clearMatch : 0.20) else { return false }
    }

    // A soft interruption can be hidden by a louder echo in the packet average.
    // Look for new harmonic peaks in several windows, not a single gain spike.
    var independentWindows = 0
    var differentBands = 0
    var unexplained: Float = 0
    var referenceLevel: Float = 0
    for (i, frame) in input.enumerated() {
      guard let frame else { continue }
      guard history.indices.contains(alignment + i), let ref = history[alignment + i] else {
        unexplained += frame.level
        continue
      }
      referenceLevel += ref.level
      let extra = vDSP.maximum(vDSP.subtract(frame.bands, vDSP.multiply(3, ref.bands)), Self.bandFloor)
      unexplained += frame.level * vDSP.dot(extra, extra)
      if frame.level > 0.006 {
        // A gain jump can leave the whole spectrum in the same proportions.
        // A second voice can redistribute energy even with a similar pitch.
        if vDSP.dot(frame.bands, ref.bands) < 0.65 { differentBands += 1 }
        var peaks: Float = 0
        // The bass cutoff itself can look like a new peak after speaker roll-off.
        for bin in extra.indices.dropFirst() where frame.detail[bin] > 0.06 {
          peaks += extra[bin] * extra[bin]
        }
        if peaks > 0.014 { independentWindows += 1 }
      }
    }
    // Amplified echo also adds peaks. Require a distinct component above both
    // the noise floor and the distortion expected at the current mic level.
    // With a clean baseline or a delay change, protect even a weaker onset.
    let amplified = weight > 0.60 * referenceLevel
    let hasBaseline = followingEcho && (!aligned || (!amplified && lastSimilarity > 0.80))
    let distortion = weight * (amplified ? 0.12 : 0.06)
    let distinct = unexplained > max(0.003 * Float(input.count), distortion)
    // A small speaker can reshape the broad bands even when essentially all
    // the peaks belong to the reply. Don't open the speech guard on that alone.
    let strongMatch = similarity > 0.70
    let newVoice = differentBands >= 4 && independentWindows >= 2 &&
      (!strongMatch || unexplained > 0.05 * weight)
    if newVoice || (independentWindows >= 4 && (hasBaseline || distinct)) {
      nearSamples = 16 * 100
      tailSamples = 0
      return false
    }
    // After automatic gain, even an echo can be louder than the digital reply.
    // Override the level check only for a very close match or a continuing one.
    let trackedMatch = aligned && similarity > 0.33 &&
      (weight < 0.12 * Float(input.count) || differentBands == 0)
    let withinLevel = weight < max(0.055 * Float(input.count), 0.8 * referenceLevel)
    guard withinLevel || strongMatch || trackedMatch else { return false }
    let limit: Float = quiet ? 0.52 : (strongMatch ? 0.25 : 0.20)
    guard unexplained < limit * weight else { return false }
    if similarity > Self.clearMatch {
      echoDelayHops = delay
      lastSimilarity = similarity
      tailSamples = 16 * 300 // Weak matches cannot extend their own tail.
    }
    return true
  }

  private struct Spectrum {
    let level: Float
    let detail: [Float]
    let bands: [Float]
  }

  private func spectrum(_ samples: [Float], speaker: Bool = false) -> Spectrum? {
    let level = vDSP.rootMeanSquare(samples)
    guard level > 0.0007, let transform else { return nil }
    vDSP_DFT_Execute(transform, vDSP.multiply(samples, Self.window), zeros, &real, &imaginary)
    let magnitude = vDSP.hypot(real, imaginary)
    // Compare peaks relative to their local envelope, with a common noise
    // floor so that empty bands don't vote. Ignore DC and the Nyquist edge.
    let floor = vDSP.mean(magnitude) * 0.18
    let peaks = Self.bins.map { i -> Float in
      let mean = vDSP.mean(magnitude[(i - 4)...(i + 4)])
      return (magnitude[i] - mean) / (mean + floor)
    }
    let length = sqrt(vDSP.dot(peaks, peaks))
    // The small loudspeaker reproduces less bass than the digital reference.
    let bands = Self.bins.map { i in
      magnitude[i] * (speaker ? Float(min(36, i)) : 1)
    }
    let amplitude = sqrt(vDSP.dot(bands, bands))
    guard length > 0, amplitude > 0 else { return nil }
    return Spectrum(level: level, detail: vDSP.divide(peaks, length), bands: vDSP.divide(bands, amplitude))
  }
}
