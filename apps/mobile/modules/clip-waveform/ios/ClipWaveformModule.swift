import AVFoundation
import ExpoModulesCore

public class ClipWaveformModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClipWaveform")
    AsyncFunction("peaks") { (uri: String, bins: Int) -> [Int] in
      guard let url = URL(string: uri), url.isFileURL, (1...512).contains(bins) else {
        throw WaveformError.invalidClip
      }
      let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
      let root = documents.appendingPathComponent("client-content/podcast-clips", isDirectory: true).resolvingSymlinksInPath()
      let file = url.resolvingSymlinksInPath()
      guard file.pathExtension == "m4a", file.deletingLastPathComponent().standardizedFileURL.path == root.standardizedFileURL.path,
            let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, (1...(16 * 1024 * 1024)).contains(size) else {
        throw WaveformError.invalidClip
      }
      return try readPeaks(file, bins: bins)
    }
  }
}

private enum WaveformError: Error { case invalidClip }

// AVAudioFile reads decoded PCM without creating an audio session or player.
private func readPeaks(_ url: URL, bins: Int) throws -> [Int] {
  let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
  let length = file.length, format = file.processingFormat
  guard length > 0, Double(length) <= 32 * format.sampleRate,
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4096) else { throw WaveformError.invalidClip }
  var peaks = [Float](repeating: 0, count: bins)
  var offset: AVAudioFramePosition = 0
  while offset < length {
    try file.read(into: buffer, frameCount: AVAudioFrameCount(min(4096, length - offset)))
    guard buffer.frameLength > 0, let pcm = buffer.floatChannelData else { throw WaveformError.invalidClip }
    for frame in 0..<Int(buffer.frameLength) {
      let bin = Int((offset + Int64(frame)) * Int64(bins) / length)
      for channel in 0..<Int(format.channelCount) {
        peaks[bin] = max(peaks[bin], abs(pcm[channel][frame]))
      }
    }
    offset += Int64(buffer.frameLength)
  }
  return peaks.map { Int((min(1, $0) * 255).rounded()) }
}
