import AVFoundation
import CoreImage
import ExpoModulesCore
import ImageIO
import UIKit

public final class AssistantCameraModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoQuitLingoAssistantCamera")
    View(AssistantCameraView.self) {
      Events("onCameraReady", "onMountError")
      AsyncFunction("captureNextFrame") { (view: AssistantCameraView, promise: Promise) in
        view.capture(promise)
      }
      AsyncFunction("stop") { (view: AssistantCameraView, promise: Promise) in view.stop(promise) }
    }
  }
}

// A view belongs to one explicit share. Never reopen it on foregrounding.
private final class AssistantCameraView: ExpoView {
  let onCameraReady = EventDispatcher()
  let onMountError = EventDispatcher()
  private let source = FrameSource()
  private lazy var preview = AVCaptureVideoPreviewLayer(session: source.session)
  private var started = false
  private var stopped = false

  private var active: Bool {
    !stopped && window != nil && UIApplication.shared.applicationState == .active &&
      AVCaptureDevice.authorizationStatus(for: .video) == .authorized
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      if started { stop() }
      return
    }
    guard !started && !stopped else { return }
    started = true
    guard active else { fail(); return }
    NotificationCenter.default.addObserver(self, selector: #selector(interrupted),
      name: UIApplication.willResignActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(interrupted),
      name: AVCaptureSession.runtimeErrorNotification, object: source.session)
    NotificationCenter.default.addObserver(self, selector: #selector(interrupted),
      name: AVCaptureSession.wasInterruptedNotification, object: source.session)
    preview.videoGravity = .resizeAspectFill
    preview.frame = bounds
    layer.addSublayer(preview)
    source.start { [weak self] ready in
      guard let self, !self.stopped else { return }
      guard ready, self.active else { self.fail(); return }
      self.preview.connection?.videoOrientation = .portrait
      self.onCameraReady()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if started && !stopped { preview.frame = bounds }
  }

  @objc private func interrupted(_ notification: Notification) {
    if Thread.isMainThread { fail() }
    else { DispatchQueue.main.async { [weak self] in self?.fail() } }
  }

  private func fail() {
    guard !stopped else { return }
    stop()
    onMountError()
  }

  func stop(_ promise: Promise? = nil) {
    if !stopped {
      stopped = true
      NotificationCenter.default.removeObserver(self)
      if started { preview.removeFromSuperlayer() }
    }
    source.stop(promise)
  }

  func capture(_ promise: Promise) {
    guard active else { promise.reject("ERR_CAMERA_REVOKED", "Camera unavailable"); return }
    let deadline = DispatchTime.now() + 1
    source.next { [weak self] frame in
      guard self?.active == true else {
        promise.reject("ERR_CAMERA_REVOKED", "Camera unavailable")
        return
      }
      guard let frame, DispatchTime.now() < deadline else {
        promise.reject("ERR_CAMERA_FRAME", "No fresh frame")
        return
      }
      promise.resolve(frame)
    }
  }
}

// All capture-session operations and JPEG encoding run on this one queue.
// No audio input, file, photo capture, or frame delegate between requests.
private final class FrameSource: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  typealias Reply = ([String: Any]?) -> Void
  let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "app.noquitlingo.assistant.camera", qos: .userInitiated)
  private let output = AVCaptureVideoDataOutput()
  private let context = CIContext(options: [.cacheIntermediates: false])
  private let lock = NSLock()
  private var cancelled = false
  private var pending: Reply?
  private var requestClock: CMClock?
  private var requestedAt = CMTime.invalid

  func start(_ ready: @escaping (Bool) -> Void) {
    queue.async { [self] in
      if configure() && !lock.withLock({ cancelled }) { session.startRunning() }
      let running = session.isRunning
      DispatchQueue.main.async { ready(running) }
    }
  }

  private func configure() -> Bool {
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
          let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
          let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else { return false }
    session.beginConfiguration()
    defer { session.commitConfiguration() }
    session.automaticallyConfiguresApplicationAudioSession = false
    session.addInput(input)
    guard session.canSetSessionPreset(.vga640x480), session.canAddOutput(output) else { return false }
    session.sessionPreset = .vga640x480
    output.alwaysDiscardsLateVideoFrames = true
    session.addOutput(output)
    guard let connection = output.connection(with: .video), connection.isVideoOrientationSupported else { return false }
    connection.videoOrientation = .portrait
    return true
  }

  func stop(_ promise: Promise?) {
    lock.withLock { cancelled = true }
    queue.async { [self] in
      finish(nil)
      if session.isRunning { session.stopRunning() }
      promise?.resolve()
    }
  }

  func next(_ reply: @escaping Reply) {
    queue.async { [self] in
      guard pending == nil, session.isRunning, let clock = session.synchronizationClock else {
        DispatchQueue.main.async { reply(nil) }
        return
      }
      let start = CMClockGetTime(clock)
      requestClock = clock
      requestedAt = start
      pending = reply
      output.setSampleBufferDelegate(self, queue: queue)
      queue.asyncAfter(deadline: .now() + 1) { [weak self] in
        if self?.requestedAt == start { self?.finish(nil) }
      }
    }
  }

  private func finish(_ result: [String: Any]?) {
    guard let reply = pending else { return }
    pending = nil
    requestClock = nil
    output.setSampleBufferDelegate(nil, queue: nil)
    DispatchQueue.main.async { reply(result) }
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection) {
    guard pending != nil, let requestClock else { return }
    let receivedAt = CMClockGetTime(requestClock)
    let timestamp = sample.presentationTimeStamp
    guard timestamp.isNumeric, timestamp > requestedAt, timestamp <= receivedAt else { return }
    // A newer presentation timestamp alone can admit a frame that arrived
    // sooner than its own exposure took. Reject that overlap before encoding,
    // without resetting the request deadline or using a later device setting.
    if let exif = CMGetAttachment(sample, key: kCGImagePropertyExifDictionary, attachmentModeOut: nil) as? [CFString: Any],
       let exposure = exif[kCGImagePropertyExifExposureTime] as? NSNumber,
       CMTimeSubtract(receivedAt, requestedAt).seconds <= exposure.doubleValue { return }
    guard let buffer = sample.imageBuffer, AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      finish(nil)
      return
    }
    let image = CIImage(cvPixelBuffer: buffer)
    let edge = max(image.extent.width, image.extent.height)
    for limit: CGFloat in [640, 320] {
      let scale = min(1, limit / edge)
      let frame = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
      if let data = context.jpegRepresentation(of: frame, colorSpace: CGColorSpaceCreateDeviceRGB(),
           options: [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.6]),
         data.count <= 96 * 1024 {
        finish(["width": Int(frame.extent.width), "height": Int(frame.extent.height), "jpeg": data.base64EncodedString()])
        return
      }
    }
    finish(nil)
  }
}
