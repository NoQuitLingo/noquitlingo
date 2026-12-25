// Run with the two patched ExpoAudio cache sources; see the Podcast runtime playbook.
import AVFoundation
import Foundation

private enum CheckFailure: Error {
  case failed(String)
}

private func check(_ value: @autoclosure () throws -> Bool, _ reason: String) throws {
  if try !value() { throw CheckFailure.failed(reason) }
}

private final class MediaOrigin: URLProtocol, @unchecked Sendable {
  static let lock = NSLock()
  static var requests: [String] = []
  static var version = "v1"
  enum Fault: CaseIterable { case noOptIn, noStore, ignoredRange, shortBody, denied }
  static var fault: Fault?
  static let shortAudio = wave(seconds: 6)
  static let longAudio = wave(seconds: 300)
  static var audio = shortAudio

  static func wave(seconds: UInt32) -> Data {
    let samples: UInt32 = 16_000 * seconds
    var data = Data("RIFF".utf8)
    func append<T: FixedWidthInteger>(_ value: T) {
      withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
    }
    append(samples * 2 + 36)
    data.append(contentsOf: "WAVEfmt ".utf8)
    append(UInt32(16))
    append(UInt16(1))
    append(UInt16(1))
    append(UInt32(16_000))
    append(UInt32(32_000))
    append(UInt16(2))
    append(UInt16(16))
    data.append(contentsOf: "data".utf8)
    append(samples * 2)
    data.append(Data(count: Int(samples) * 2))
    return data
  }

  static func reset(version: String = "v1", fault: Fault? = nil, audio: Data = shortAudio) {
    lock.withLock {
      requests = []
      self.version = version
      self.fault = fault
      self.audio = audio
    }
  }

  static func ranges() -> [String] { lock.withLock { requests } }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}

  override func startLoading() {
    let range = request.value(forHTTPHeaderField: "Range") ?? ""
    let (tag, fault, audio) = Self.lock.withLock {
      Self.requests.append(range)
      return (Self.version, Self.fault, Self.audio)
    }
    guard let url = request.url, let client else { return }
    if url.host == "tracker.example.test", let remaining = Int(url.lastPathComponent), remaining > 0 {
      let next = remaining == 1 ? URL(string: "https://cdn.example.test/audio.wav")! :
        url.deletingLastPathComponent().appendingPathComponent(String(remaining - 1))
      let redirect = HTTPURLResponse(url: url, statusCode: 302, httpVersion: "HTTP/1.1",
        headerFields: ["Location": next.absoluteString])!
      client.urlProtocol(self, wasRedirectedTo: URLRequest(url: next), redirectResponse: redirect)
      return
    }
    let limits = range.dropFirst(6).split(separator: "-").compactMap { Int($0) }
    guard fault != .denied, limits.count == 2, limits[0] >= 0, limits[0] < audio.count else {
      client.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 403, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
      client.urlProtocolDidFinishLoading(self)
      return
    }
    let start = limits[0]
    let end = min(limits[1], audio.count - 1)
    let isProxy = url.path.hasSuffix("/download")
    var headers = [
      "Content-Type": "audio/wav",
      "Content-Length": String(end - start + 1),
      "Content-Range": "bytes \(start)-\(end)/\(audio.count)",
    ]
    if isProxy {
      headers["Cache-Control"] = "private, no-store"
      if fault != .noOptIn {
        headers["X-NoQuitLingo-Podcast-Device-Cache-Tag"] = PodcastPlaybackCache.digest(tag)
      }
    } else {
      headers["ETag"] = fault == .noOptIn ? "W/\"\(tag)\"" : "\"\(tag)\""
      if fault == .noStore { headers["Cache-Control"] = "private, no-store" }
    }
    let status = fault == .ignoredRange ? 200 : 206
    let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    client.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if fault != .shortBody { client.urlProtocol(self, didLoad: audio.subdata(in: start..<(end + 1))) }
    client.urlProtocolDidFinishLoading(self)
  }
}

@main
private enum PodcastCacheChecks {
  @MainActor static func main() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try diskContracts(root: root.appendingPathComponent("disk"))
    try await playback(root: root.appendingPathComponent("direct"), proxy: false)
    try await playback(root: root.appendingPathComponent("proxy"), proxy: true)
    try await publisherRedirects(root: root.appendingPathComponent("redirects"))
    try await longPlayback(root: root.appendingPathComponent("long"))
    print("iOS Podcast cache: disk, AVPlayer, direct and authenticated proxy contracts passed")
  }

  static func diskContracts(root: URL) throws {
    let cache = PodcastPlaybackCache(root: root, maxSize: 8)
    let old = cache.admit(cache.bindOwner("backend/A"))!
    try cache.queue.sync {
      let generation = cache.storageGeneration
      let bytes = Data([1, 2, 3, 4])
      func write(_ offset: Int64, owner: PodcastPlaybackCache.Owner? = nil) {
        cache.write(bytes, source: "a", version: "v", offset: offset, admittedOwner: owner ?? old, generation: generation)
      }
      func read(_ offset: Int64) -> Data? { cache.read(source: "a", version: "v", offset: offset, expectedBytes: 4) }
      write(0)
      write(4)
      try check(read(0) == bytes, "first block must be reusable before eviction")
      write(8)
      try check(read(4) == nil && read(0) == bytes && read(8) == bytes, "least recently read block must be evicted")
      _ = cache.bindOwner("backend/B")
      let current = cache.admit(cache.bindOwner("backend/A"))!
      write(12)
      try check(read(12) == nil, "old A write crossed an A→B→A switch")
      let sibling = root.deletingLastPathComponent().appendingPathComponent("explicit-download")
      try bytes.write(to: sibling)
      try check(try cache.info(clearing: true)["sizeBytes"] as? Int == 0, "clear must report zero")
      write(12, owner: current)
      try check(read(12) == nil, "an in-flight write restored cleared bytes")
      try check(try Data(contentsOf: sibling) == bytes, "clear touched an explicit download")
    }
  }

  @MainActor static func playback(root: URL, proxy: Bool) async throws {
    let cache = PodcastPlaybackCache(root: root)
    let episode = "42"
    let media = proxy ? "https://backend.example.test/api/podcast/episode/42/download" : "https://cdn.example.test/episode.wav"
    let owner = cache.bindOwner("https://backend.example.test/app/account-1")

    func item(_ token: String, cache: PodcastPlaybackCache, owner: String) -> AVPlayerItem {
      let url = URL(string: proxy ? "\(media)?media_token=\(token)" : media)!
      return fixtureItem(url: url, episodeId: episode, owner: owner, proxy: proxy, cache: cache)
    }

    func playAndSeek(_ item: AVPlayerItem) async throws {
      let player = AVPlayer(playerItem: item)
      player.automaticallyWaitsToMinimizeStalling = false
      player.isMuted = true
      defer {
        player.pause()
        PodcastCacheResourceLoader.forItem(item)?.cancel()
        player.replaceCurrentItem(with: nil)
      }
      player.play()
      try await wait("advance with \(proxy ? "proxy" : "direct") media: \(String(describing: item.error))") {
        player.currentTime().seconds > 0.15
      }
      let sought = await player.seek(to: CMTime(value: 3, timescale: 1), toleranceBefore: .zero, toleranceAfter: .zero)
      try check(sought, "remote seek should finish")
      try await wait("advance after seek") { player.currentTime().seconds > 3.15 }
    }

    MediaOrigin.reset()
    try await playAndSeek(item("first", cache: cache, owner: owner))
    try check(try cache.queue.sync { try cache.info()["sizeBytes"] as? Int } == MediaOrigin.shortAudio.count,
      "a complete range should commit exactly once")
    try check(MediaOrigin.ranges().first != "bytes=0-0", "cold open added a separate probe")

    // Fresh store and player, same disk. A rotated scoped proxy token must not
    // partition the bytes or authorize a hit without checking the backend.
    let reopened = PodcastPlaybackCache(root: root)
    let reopenedOwner = reopened.bindOwner("https://backend.example.test/app/account-1")
    MediaOrigin.reset()
    try await playAndSeek(item("rotated", cache: reopened, owner: reopenedOwner))
    try check(MediaOrigin.ranges() == ["bytes=0-0"], "reopen fetched cached audio again: \(MediaOrigin.ranges())")

    MediaOrigin.reset(version: "same-length-v2")
    try await playAndSeek(item("new-version", cache: reopened, owner: reopenedOwner))
    try check(MediaOrigin.ranges().contains { $0 != "bytes=0-0" }, "new representation reused old bytes")

    for fault in MediaOrigin.Fault.allCases where (fault != .denied || proxy) && (fault != .noStore || !proxy) {
      MediaOrigin.reset(version: "same-length-v2", fault: fault)
      let candidate = item("fault", cache: reopened, owner: reopenedOwner)
      var notified = false
      PodcastCacheResourceLoader.forItem(candidate)?.onFailure { DispatchQueue.main.async { notified = true } }
      let player = AVPlayer(playerItem: candidate)
      player.isMuted = true
      player.play()
      try await wait("\(fault) must decline a hot entry and notify recovery") { candidate.status == .failed && notified }
      try check(MediaOrigin.ranges() == ["bytes=0-0"], "\(fault) requested additional bytes")
    }
  }

  @MainActor static func publisherRedirects(root: URL) async throws {
    let cache = PodcastPlaybackCache(root: root)
    let owner = cache.bindOwner("test/account")
    for noStore in [false, true] {
      MediaOrigin.reset(fault: noStore ? .noStore : nil)
      let item = fixtureItem(url: URL(string: "https://tracker.example.test/6")!,
        episodeId: noStore ? "2" : "1", owner: owner, proxy: false, cache: cache)
      let loader = PodcastCacheResourceLoader.forItem(item)!
      let player = AVPlayer(playerItem: item)
      player.isMuted = true
      player.play()
      defer { player.pause(); loader.cancel(); player.replaceCurrentItem(with: nil) }
      if noStore {
        try await wait("no-store response must leave the cached item") { item.status == .failed }
        try check(loader.uncachedPlaybackURL()?.absoluteString == "https://cdn.example.test/audio.wav",
          "uncached playback must not restart the tracking chain")
      } else {
        try await wait("advance after six publisher redirects") { player.currentTime().seconds > 0.15 }
      }
      try check(try cache.queue.sync { try cache.info()["sizeBytes"] as? Int } == MediaOrigin.shortAudio.count,
        "store exactly the eligible episode, never the no-store episode")
    }
  }

  @MainActor static func longPlayback(root: URL) async throws {
    let cache = PodcastPlaybackCache(root: root)
    let owner = cache.bindOwner("test/account")
    MediaOrigin.reset(audio: MediaOrigin.longAudio)
    let item = fixtureItem(url: URL(string: "https://cdn.example.test/long.wav")!,
      episodeId: "42", owner: owner, proxy: false, cache: cache)
    let player = AVPlayer(playerItem: item)
    player.automaticallyWaitsToMinimizeStalling = false
    player.isMuted = true
    let loader = PodcastCacheResourceLoader.forItem(item)!
    let bufferObserver = item.observe(\.loadedTimeRanges, options: [.new]) { [weak player] item, _ in
      DispatchQueue.main.async {
        PodcastCacheResourceLoader.forItem(item)?.updateBufferedTime(for: item, at: player?.currentTime().seconds ?? 0)
      }
    }
    player.play()
    defer {
      bufferObserver.invalidate()
      player.pause()
      loader.cancel()
    }
    try await wait("long media should play before fetching the full file") { player.currentTime().seconds > 0.15 }
    try await wait("AVPlayer should report a decoded forward buffer") {
      item.loadedTimeRanges.contains { $0.timeRangeValue.duration.seconds >= 45 }
    }
    player.pause()
    try await Task.sleep(for: .milliseconds(160))
    let bufferedRanges = MediaOrigin.ranges()
    try await Task.sleep(for: .milliseconds(160))
    try check(MediaOrigin.ranges() == bufferedRanges && bufferedRanges.count < 12,
      "a paused player fetched more than its buffered window: \(MediaOrigin.ranges())")

    loader.updateBufferedTime(for: item, at: 210)
    let sought = await player.seek(to: CMTime(value: 210, timescale: 1), toleranceBefore: .zero, toleranceAfter: .zero)
    try check(sought, "seek across uncached blocks should finish")
    player.play()
    try await wait("long media should continue after seeking across uncached ranges") { player.currentTime().seconds > 210.15 }
    try check(MediaOrigin.ranges().contains { range in
      let start = Int(range.dropFirst(6).prefix { $0 != "-" }) ?? 0
      return start > 6_000_000
    }, "seek did not request the distant range")
  }

  static func fixtureItem(url: URL, episodeId: String, owner: String, proxy: Bool, cache: PodcastPlaybackCache) -> AVPlayerItem {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [MediaOrigin.self]
    let asset = PodcastCacheResourceLoader.makeAsset(url: url, episodeId: episodeId, ownerGeneration: owner,
      proxy: proxy, cache: cache, configuration: config)!
    return AVPlayerItem(asset: asset)
  }

  @MainActor static func wait(_ reason: String, until condition: () -> Bool) async throws {
    let start = ContinuousClock.now
    while !condition() {
      if ContinuousClock.now - start > .seconds(8) { throw CheckFailure.failed(reason) }
      try await Task.sleep(for: .milliseconds(25))
    }
  }
}
