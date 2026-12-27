import AVFoundation
import CryptoKit
import ExpoModulesCore

public class NoQuitLingoPodcastClipExportModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoQuitLingoPodcastClipExport")
    AsyncFunction("exportPodcastClip") { (options: ClipOptions) async throws -> [String: Any] in
      do {
        return try await options.export()
      } catch {
        // Keep native paths and AVFoundation diagnostics out of the persisted upload error.
        let failure = error as? ClipExportError ?? .failed
        throw Exception(
          name: "PodcastClipExportException",
          description: "Could not export the downloaded podcast clip.",
          code: failure.rawValue
        )
      }
    }
  }
}

private enum ClipExportError: String, Error {
  case invalid = "PODCAST_CLIP_EXPORT_INVALID"
  case failed = "PODCAST_CLIP_EXPORT_FAILED"
  case invalidOutput = "PODCAST_CLIP_EXPORT_OUTPUT"
}

private struct ClipOptions: Record {
  @Field var clipId: Int = 0
  @Field var sourceUri: String = ""
  @Field var startSeconds: Double = -1
  @Field var endSeconds: Double = -1

  func export() async throws -> [String: Any] {
    guard clipId > 0, startSeconds.isFinite, endSeconds.isFinite,
          startSeconds >= 0, endSeconds > startSeconds, endSeconds - startSeconds <= 30.05 else {
      throw ClipExportError.invalid
    }
    let start = CMTime(seconds: startSeconds, preferredTimescale: 1000)
    let end = CMTime(seconds: endSeconds, preferredTimescale: 1000)
    guard start.isNumeric, end.isNumeric, end > start else { throw ClipExportError.invalid }

    let files = FileManager.default
    let documents = try files.url(
      for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: false
    ).resolvingSymlinksInPath()
    // DownloadService owns Documents/podcasts/<account scope>/<episode>.mp3.
    guard let url = URL(string: sourceUri), url.isFileURL else { throw ClipExportError.invalid }
    let source = url.resolvingSymlinksInPath().standardizedFileURL
    let scope = source.deletingLastPathComponent()
    guard scope.deletingLastPathComponent().path == documents.appendingPathComponent("podcasts").path,
          (try? source.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true else {
      throw ClipExportError.invalid
    }

    let directory = documents.appendingPathComponent("podcast-clip-outbox", isDirectory: true)
    try files.createDirectory(at: directory, withIntermediateDirectories: true)
    let key = "\(clipId)\n\(sourceUri)\n\(start.value)\n\(end.value)"
    let name = "clip-\(clipId)-\(sha256(Data(key.utf8)).prefix(20)).m4a"
    let output = directory.appendingPathComponent(name)
    let reused = files.fileExists(atPath: output.path)
    if !reused {
      // Only publish a complete file. A retry after a crash must not upload a partial export.
      let temporary = files.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).m4a")
      defer { try? files.removeItem(at: temporary) }
      try await exportAudio(source: source, range: CMTimeRange(start: start, end: end), to: temporary)
      try files.moveItem(at: temporary, to: output)
    }
    let info = try output.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
    guard info.isRegularFile == true, let size = info.fileSize, (1...(16 * 1024 * 1024)).contains(size) else {
      throw ClipExportError.invalidOutput
    }
    let bytes = try Data(contentsOf: output, options: .mappedIfSafe)
    return [
      "uri": output.absoluteString,
      "fileName": name,
      "mimeType": "audio/mp4",
      "byteSize": bytes.count,
      "sourceSha256": sha256(bytes),
      "reused": reused,
    ]
  }
}

private func exportAudio(source: URL, range: CMTimeRange, to destination: URL) async throws {
  let asset = AVURLAsset(url: source, options: [
    AVURLAssetPreferPreciseDurationAndTimingKey: true,
    AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
  ])
  guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
    throw ClipExportError.failed
  }
  session.timeRange = range
  session.metadata = []
  if #available(iOS 18.0, *) {
    try await session.export(to: destination, as: .m4a)
  } else {
    session.outputURL = destination
    session.outputFileType = .m4a
    await session.export()
    guard session.status == .completed else { throw session.error ?? ClipExportError.invalidOutput }
  }
  let audio = try AVAudioFile(forReading: destination)
  let duration = Double(audio.length) / audio.processingFormat.sampleRate
  guard duration > 0, abs(duration - range.duration.seconds) <= 0.5 else {
    throw ClipExportError.invalidOutput
  }
}

private func sha256(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
