import AVFoundation
import ExpoModulesCore

public final class AssistantAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoQuitLingoAssistantAudio")
    Class(AssistantCall.self) {
      Constructor { AssistantCall() }
      AsyncFunction("prepare") { (call: AssistantCall) in try call.prepare() }
      AsyncFunction("startCapture") { (call: AssistantCall, epoch: Int) in try call.startCapture(epoch) }
      AsyncFunction("startPacketCapture") { (call: AssistantCall, epoch: Int, packetMs: Int) in
        guard packetMs == 40 else { throw CallError.inputUnavailable }
        try call.startCapture(epoch, packetMs: packetMs)
      }
      AsyncFunction("stopCapture") { (call: AssistantCall) in try call.stopCapture() }
      Function("setSpeakerEnabled") { (call: AssistantCall, enabled: Bool) in try call.setSpeaker(enabled) }
      Function("enqueue") { (call: AssistantCall, data: ArrayBuffer, continuous: Bool) in
        try call.enqueue(data, continuous: continuous)
      }
      Function("finish") { (call: AssistantCall) in call.queue.sync { call.output.finish() } }
      Function("stopPlayback") { (call: AssistantCall) in call.queue.sync { call.output.interrupt() } }
      Function("close") { (call: AssistantCall) in call.queue.sync { call.close() } }
    }
  }
}

// One owner for the entire connected call. Preparing output never accesses an input node.
private final class AssistantCall: SharedObject {
  let queue = DispatchQueue(label: "app.noquitlingo.assistant.audio")
  lazy var output = CallPlayback(queue: queue) { [weak self] epoch, frames, playing in
    self?.emit(event: "playback", payload: ["epoch": epoch, "frames": frames, "playing": playing])
  }
  private let session = AVAudioSession.sharedInstance()
  private var opened = false
  private var sessionOptions: AVAudioSession.CategoryOptions = []
  private var engine: AVAudioEngine?
  private var capture: MicrophoneInput?
  private var packetMs: Int?
  private var rebuildingInput = false
  private var speakerOverride = false
  private var observers: [NSObjectProtocol] = []

  func prepare() throws {
    try queue.sync {
      // Expo selected the category and headset options. Activate the route, but don't
      // start an output-only I/O unit just to replace it when the mic comes on.
      guard session.category == .playAndRecord else { throw CallError.outputUnavailable }
      sessionOptions = session.categoryOptions
      opened = true
      do { try configure(capture: nil) }
      catch { close(); throw error }
    }
  }

  func startCapture(_ epoch: Int, packetMs: Int? = nil) throws {
    try queue.sync {
      guard opened else { throw CallError.inputUnavailable }
      self.packetMs = packetMs
      rebuildingInput = false
      do { try configure(capture: epoch) }
      catch { disableInput(epoch, reason: "start") }
    }
  }

  func stopCapture() throws {
    try queue.sync {
      guard capture != nil else { return }
      do { try configure(capture: nil) }
      catch { failOutput("stop"); throw error }
    }
  }

  func setSpeaker(_ enabled: Bool) throws {
    try queue.sync {
      guard opened else { throw CallError.outputUnavailable }
      try session.overrideOutputAudioPort(enabled ? .speaker : .none)
      speakerOverride = enabled
      checkRoute()
    }
  }

  func enqueue(_ data: ArrayBuffer, continuous: Bool) throws {
    guard data.byteLength > 0, data.byteLength.isMultiple(of: 2) else { return }
    // Borrow the JSI buffer on its owning thread only for this synchronous copy.
    try data.withUnsafeBytes { bytes in
      try queue.sync {
        guard opened else { throw CallError.outputUnavailable }
        if engine == nil { try configure(capture: nil, startingPlayback: true) }
        try output.enqueue(bytes.bindMemory(to: Int16.self), continuous: continuous)
      }
    }
  }

  private var speakerActive: Bool {
    session.currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
  }

  private var inputIssue: String? {
    guard capture != nil, let engine, engine.isRunning else { return "stopped" }
    guard session.category == .playAndRecord else { return "category" }
    guard session.mode == .voiceChat else { return "mode" }
    guard engine.inputNode.isVoiceProcessingEnabled else { return "input_processing" }
    guard engine.outputNode.isVoiceProcessingEnabled else { return "output_processing" }
    guard !engine.inputNode.isVoiceProcessingBypassed else { return "bypassed" }
    return capture?.sinkIssue
  }

  private func activate(_ mode: AVAudioSession.Mode) throws {
    if session.category != .playAndRecord || session.mode != mode {
      try session.setCategory(.playAndRecord, mode: mode, options: sessionOptions)
    }
    try session.setActive(true)
  }

  private func configure(capture epoch: Int?, startingPlayback: Bool = false) throws {
    let keepSpeaker = speakerOverride && speakerActive
    tearDownGraph()
    try activate(epoch == nil ? .default : .voiceChat)
    if epoch == nil && !startingPlayback && !output.hasPending {
      if keepSpeaker && !speakerActive { try session.overrideOutputAudioPort(.speaker) }
      observe(nil)
      reportRoute()
      return
    }
    let graph = AVAudioEngine()
    engine = graph
    if epoch != nil {
      guard session.recordPermission == .granted else { throw CallError.inputUnavailable }
      // Switch both sides to Voice I/O while stopped, before negotiating either format.
      try graph.inputNode.setVoiceProcessingEnabled(true)
    }
    if keepSpeaker && !speakerActive { try session.overrideOutputAudioPort(.speaker) }
    let format = graph.outputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw CallError.outputUnavailable }
    output.attach(to: graph)
    observe(graph)
    try start(graph, capture: epoch)
  }

  private func start(_ graph: AVAudioEngine, capture epoch: Int?) throws {
    if let epoch { try installMicrophone(graph, epoch: epoch) }
    try graph.start()
    output.resume()
    reportRoute()
    if let tap = capture {
      queue.asyncAfter(deadline: .now() + .seconds(2)) { [weak self, weak tap] in
        guard let self, let tap, self.capture === tap, !tap.receivedInput else { return }
        self.recoverInput(tap, trigger: "timeout")
      }
    }
  }

  private func installMicrophone(_ graph: AVAudioEngine, epoch: Int) throws {
    let input = graph.inputNode
    let hardware = input.inputFormat(forBus: 0)
    guard hardware.channelCount > 0, hardware.sampleRate.isFinite, hardware.sampleRate > 0 else {
      throw CallError.inputUnavailable
    }
    let tap = MicrophoneInput(epoch: epoch)
    if let packetMs {
      // An AVAudioNode tap can hold ~100 ms even when asked for fewer frames.
      let format = input.outputFormat(forBus: 0)
      guard let buffer = NQLMicrophoneBuffer(format: format) else { throw CallError.inputUnavailable }
      let sink = buffer.makeSink()
      graph.attach(sink)
      graph.connect(input, to: sink, format: nil)
      tap.sink = sink
      capture = tap
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now(), repeating: .milliseconds(10), leeway: .milliseconds(1))
      timer.setEventHandler { [weak self, weak tap] in
        guard let self, let tap, self.capture === tap else { return }
        let batch = buffer.readAvailable()
        guard batch != nil || buffer.failed else { return }
        if buffer.failed { tap.sinkIssue = "input_buffer" }
        else if input.outputFormat(forBus: 0) != format { tap.sinkIssue = "input_format" }
        guard self.inputIssue == nil else {
          tap.discardPending()
          self.recoverInput(tap, trigger: "sink")
          return
        }
        guard let batch else { return }
        do {
          try tap.packetize(batch, packetMs: packetMs) { data in self.deliver(data, from: tap) }
        } catch { self.disableInput(epoch, reason: "conversion") }
      }
      tap.timer = timer
      timer.resume()
      return
    }
    let frames = AVAudioFrameCount(hardware.sampleRate / 10)
    // Do not pin the input bus to a format observed before Voice I/O settles.
    input.installTap(onBus: 0, bufferSize: frames, format: nil) { [weak self] buffer, _ in
      guard buffer.frameLength > 0 else { return }
      let data: NativeArrayBuffer?
      do {
        guard let pcm = try tap.convert(buffer), let samples = pcm.int16ChannelData else { return }
        data = NativeArrayBuffer.copy(of: samples[0], count: Int(pcm.frameLength) * 2)
      } catch { data = nil }
      self?.queue.async { [weak self] in
        guard let self, self.capture === tap else { return }
        if self.inputIssue != nil { self.recoverInput(tap, trigger: "tap"); return }
        guard let data else { self.disableInput(epoch, reason: "conversion"); return }
        self.deliver(data, from: tap)
      }
    }
    capture = tap
  }

  private func deliver(_ data: NativeArrayBuffer, from tap: MicrophoneInput) {
    tap.receivedInput = true
    rebuildingInput = false
    let echo = output.echo.map { reference in
      data.withUnsafeBytes { bytes in
        let pcm = bytes.bindMemory(to: Int16.self)
        return tap.sink == nil ? reference.matches(pcm) : reference.matchesPacket(pcm)
      }
    } ?? false
    // Keep the provider's input clock running, including during echo-only frames.
    let frame = echo ? NativeArrayBuffer.allocate(size: data.byteLength) : data
    emit(event: "microphone", payload: ["epoch": tap.epoch, "data": frame])
  }

  private func removeMicrophone(_ graph: AVAudioEngine) {
    guard let tap = capture else { return }
    capture = nil
    if let sink = tap.sink {
      tap.timer?.cancel()
      graph.detach(sink)
    } else {
      graph.inputNode.removeTap(onBus: 0)
    }
  }

  private func observe(_ graph: AVAudioEngine?) {
    let center = NotificationCenter.default
    var changes: [(Notification.Name, AnyObject)] = [
      (AVAudioSession.routeChangeNotification, session),
      (AVAudioSession.interruptionNotification, session),
    ]
    if let graph { changes.append((.AVAudioEngineConfigurationChange, graph)) }
    for (name, object) in changes {
      observers.append(center.addObserver(forName: name, object: object, queue: nil) { [weak self, weak graph] note in
        if name == AVAudioSession.interruptionNotification,
           note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt != AVAudioSession.InterruptionType.ended.rawValue {
          return
        }
        self?.queue.async { [weak self, weak graph] in
          guard let self, self.opened, self.engine === graph else { return }
          self.checkRoute(trigger: name == .AVAudioEngineConfigurationChange ? "config" : "route")
        }
      })
    }
  }

  private func checkRoute(trigger: String = "speaker") {
    if !speakerActive { speakerOverride = false }
    if let capture, inputIssue != nil {
      recoverInput(capture, trigger: trigger)
    } else if engine?.isRunning == false {
      do { try configure(capture: nil) } catch { failOutput("route") }
    } else {
      reportRoute()
    }
  }

  private func recoverInput(_ tap: MicrophoneInput, trigger: String) {
    guard !tap.recoveryPending else { return }
    tap.recoveryPending = true
    // A single hardware transition can post both route and configuration changes.
    // Debounce independently of packet duration. Mic-off or hang-up invalidates the input.
    queue.asyncAfter(deadline: .now() + .milliseconds(100)) { [weak self, weak tap] in
      guard let self, let tap, self.capture === tap, let graph = self.engine else { return }
      tap.recoveryPending = false
      let missing = trigger == "timeout" && !tap.receivedInput
      guard let issue = self.inputIssue ?? (missing ? "no_frames" : nil) else {
        self.reportRoute()
        return
      }
      guard !self.rebuildingInput else { self.disableInput(tap.epoch, reason: issue); return }
      self.rebuildingInput = true
      self.emit(event: "captureRestart", payload: trigger + "_" + issue)
      do {
        if issue == "stopped" {
          // A configuration stop leaves both Voice I/O nodes attached. Creating a
          // new engine here repeats the very same hardware negotiation on startup.
          self.output.echo = nil
          self.output.unschedule()
          self.removeMicrophone(graph)
          guard self.session.recordPermission == .granted else { throw CallError.inputUnavailable }
          try self.activate(.voiceChat)
          try self.start(graph, capture: tap.epoch)
        } else {
          try self.configure(capture: tap.epoch)
        }
      } catch { self.disableInput(tap.epoch, reason: "restart_" + issue) }
    }
  }

  private func disableInput(_ epoch: Int, reason: String) {
    // Losing input does not mean the assistant's output or the conversation failed.
    do { try configure(capture: nil) }
    catch { failOutput("restore"); return }
    emit(event: "captureFailure", payload: ["epoch": epoch, "reason": reason])
  }

  private func reportRoute() {
    let speaker = speakerActive, processed = inputIssue == nil
    if speaker && processed {
      if output.echo == nil { output.echo = PlaybackEcho() }
    } else {
      output.echo = nil
    }
    emit(event: "route", payload: ["speaker": speaker, "voiceProcessing": processed])
  }

  private func tearDownGraph() {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers = []
    output.echo = nil
    output.detach()
    if let engine {
      engine.stop()
      removeMicrophone(engine)
    }
    engine = nil
  }

  private func failOutput(_ reason: String) {
    close()
    emit(event: "audioFailure", payload: reason)
  }

  func close() {
    guard opened else { return }
    opened = false
    tearDownGraph()
    _ = output.interrupt()
    if speakerOverride { try? session.overrideOutputAudioPort(.none) }
    speakerOverride = false
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
  }

  override func sharedObjectWillRelease() {
    queue.async { self.close() }
  }
}

// Each installation gets its own converter and identity, even when reusing the same input node.
private final class MicrophoneInput {
  let epoch: Int
  // Accessed on the call queue only.
  var receivedInput = false
  var recoveryPending = false
  var sink: AVAudioSinkNode?
  var sinkIssue: String?
  var timer: DispatchSourceTimer?
  private var pending = Data()

  init(epoch: Int) { self.epoch = epoch }

  func discardPending() {
    pending.removeAll(keepingCapacity: true)
    converter = nil
  }

  func packetize(_ batch: AVAudioPCMBuffer, packetMs: Int, send: (NativeArrayBuffer) -> Void) throws {
    guard let pcm = try convert(batch), let samples = pcm.int16ChannelData else { return }
    pending.append(contentsOf: UnsafeRawBufferPointer(start: samples[0], count: Int(pcm.frameLength) * 2))
    let bytes = packetMs * 16 * MemoryLayout<Int16>.size
    while pending.count >= bytes {
      send(try NativeArrayBuffer.copy(data: pending.prefix(bytes)))
      pending.removeFirst(bytes)
    }
  }

  // One producer per installation: the original tap callback OR the packet drain queue.
  private static let mono = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                          channels: 1, interleaved: true)!
  private var converter: AVAudioConverter?

  func convert(_ buffer: AVAudioPCMBuffer) throws -> AVAudioPCMBuffer? {
    let source = buffer.format
    guard source.channelCount > 0, source.sampleRate.isFinite, source.sampleRate > 0 else {
      throw CallError.inputUnavailable
    }
    let mono = Self.mono
    if converter?.inputFormat != source {
      converter = AVAudioConverter(from: source, to: mono)
      converter?.primeMethod = .none
    }
    let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * mono.sampleRate / source.sampleRate)) + 1
    guard let converter, let pcm = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: capacity) else {
      throw CallError.inputUnavailable
    }
    var consumed = false
    let result = converter.convert(to: pcm, error: nil) { _, status in
      if consumed { status.pointee = .noDataNow; return nil }
      consumed = true
      status.pointee = .haveData
      return buffer
    }
    guard result != .error, pcm.int16ChannelData != nil else { throw CallError.inputUnavailable }
    return pcm.frameLength > 0 ? pcm : nil
  }
}
