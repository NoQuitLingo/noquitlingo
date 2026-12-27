import UIKit
import WebKit
import AVFoundation

/// Main-thread-only ownership of the single publisher page.
enum DictionaryPages {
  static weak var active: DictionaryPublisherView?
  static var foreground = true
  static func retire() { active?.retired(); active = nil }
}
private final class DictionarySchemeTask {
  let id: String
  let work: DictionaryWork
  weak var task: WKURLSchemeTask?
  init(id: String, work: DictionaryWork, task: WKURLSchemeTask? = nil) { self.id = id; self.work = work; self.task = task }
}
final class DictionaryPublisherView: UIView, WKURLSchemeHandler, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
  var onDictionaryEvent: (DictionaryJSON) -> Void = { _ in }
  private let store: DictionaryReading
  private let queue: OperationQueue
  private var spec: DictionaryJSON?
  private var web: WKWebView?
  private var pageURL: URL?
  private var document: Data?
  private var preserve = false
  private var loading: DictionaryWork?
  private var tasks: [ObjectIdentifier: DictionarySchemeTask] = [:]
  private var player: AVAudioPlayer?
  private var scroll = 0.0
  private var lastScroll = Date.distantPast
  private var coordinatingScroll = false
  private var previousWebOffset: CGFloat = 0
  private var ready = false
  private var mounted = false
  private var assets: Set<String> = []
  private var totalBytes = 0, totalPixels = 0, totalFonts = 0

  init(store: DictionaryReading, queue: OperationQueue? = nil) {
    self.store = store
    if let queue = queue { self.queue = queue }
    else { let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; queue.qualityOfService = .userInitiated; self.queue = queue }
    super.init(frame: .zero); clipsToBounds = true
  }
  required init?(coder: NSCoder) { fatalError("Storyboard construction is unsupported") }
  public override func layoutSubviews() { super.layoutSubviews(); web?.frame = bounds }
  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { mounted = true } else if mounted { retired() }
  }
  deinit { loading?.cancel(); tasks.values.forEach { $0.work.cancel() }; player?.stop() }
  func setPage(_ raw: String?) {
    guard let raw = raw else { release(); return }
    do {
      let next = try validateDictionaryPage(raw)
      if let old = spec, ["pageId", "installationId", "revision", "documentId"].allSatisfy({ old[$0] as? String == next[$0] as? String }) {
        spec = next
        let css = try dictionaryThemeCSS(next["theme"] as! DictionaryJSON, preserve: preserve)
        let literal = String(data: try dictionaryJSON([css]), encoding: .utf8)!
        web?.evaluateJavaScript("(function(){const s=document.getElementById('ld-app-theme');if(s)s.textContent=\(literal)[0]})()", in: nil, in: .defaultClient, completionHandler: nil)
        return
      }
      release()
      guard store.isAvailable, DictionaryPages.foreground else { throw DictionaryFailure("unsupported") }
      DictionaryPages.retire(); DictionaryPages.active = self
      spec = next
      let id = dictionaryID(), work = try store.admit(id); loading = work
      let store = self.store
      queue.addOperation { [weak self] in
        guard let self = self else { store.finish(id); return }
        defer { self.store.finish(id) }
        do {
          try work.check()
          let request: DictionaryJSON = ["operation": "document", "installationId": next["installationId"]!, "revision": next["revision"]!, "documentId": next["documentId"]!]
          let content = try self.store.read(request, work: work)
          let (root, preserve) = try self.store.presentation(next["installationId"] as! String, revision: next["revision"] as! String, work: work)
          let origin = URL(string: "noquitlingo-dictionary://\(dictionaryID())/")!
          let url = (root.isEmpty ? origin : origin.appendingPathComponent(root, isDirectory: true)).appendingPathComponent("_entry.html")
          let html = try dictionaryHTML(content["text"] as? String ?? "", stylesheets: content["stylesheets"] as? [String] ?? [], css: dictionaryThemeCSS(next["theme"] as! DictionaryJSON, preserve: preserve))
          try work.check()
          DispatchQueue.main.async { [weak self] in
            guard let self = self, self.loading === work, DictionaryPages.active === self else { return }
            self.loading = nil; self.preserve = preserve; self.document = html; self.pageURL = url
            self.createWebView(url)
          }
        } catch { DispatchQueue.main.async { [weak self] in if self?.loading === work { self?.loading = nil; self?.event("error", ["code": dictionaryError(error)]) } } }
      }
    } catch { release(); event("error", ["code": dictionaryError(error)], pageID: (try? validateDictionaryPage(raw))?["pageId"] as? String) }
  }
  private func createWebView(_ url: URL) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.setURLSchemeHandler(self, forURLScheme: "noquitlingo-dictionary")
    configuration.defaultWebpagePreferences.allowsContentJavaScript = true
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    configuration.allowsInlineMediaPlayback = true
    configuration.userContentController.addUserScript(WKUserScript(source: dictionaryAliasScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
    // No message handlers, app cookies, file access grants, or app navigation bridge.
    let view = WKWebView(frame: bounds, configuration: configuration)
    view.navigationDelegate = self; view.uiDelegate = self; view.scrollView.delegate = self
    view.scrollView.alwaysBounceVertical = true
    view.isOpaque = false; view.backgroundColor = .white; view.alpha = 0
    view.allowsLinkPreview = false
    web = view; addSubview(view); view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
  }
  public func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard web === webView, let spec = spec, let rootURL = pageURL, let url = urlSchemeTask.request.url,
      url.scheme == rootURL.scheme, url.host == rootURL.host, url.port == nil, url.user == nil, url.password == nil,
      url.absoluteString.utf8.count <= 4096,
      urlSchemeTask.request.httpMethod == "GET" else { urlSchemeTask.didFailWithError(DictionaryFailure("resource-missing")); return }
    let key = ObjectIdentifier(urlSchemeTask)
    let requestedRange = urlSchemeTask.request.value(forHTTPHeaderField: "Range")
    do {
      let id = dictionaryID(), work = try store.admit(id), owned = DictionarySchemeTask(id: id, work: work, task: urlSchemeTask)
      tasks[key] = owned
      let html = document, store = self.store
      // Keep only the read lease/job across I/O, not the retired WebView or task.
      queue.addOperation { [weak self, weak webView] in
        defer { store.finish(id) }
        do {
          try work.check()
          let body: Data, media: DictionaryMedia
          if url.absoluteString == rootURL.absoluteString {
            _ = try store.presentation(spec["installationId"] as! String, revision: spec["revision"] as! String, work: work)
            guard let html = html else { throw DictionaryFailure("cancelled") }
            body = html; media = DictionaryMedia(mime: "text/html")
          } else {
            let path = String(url.path.dropFirst())
            guard dictionaryPath(path) else { throw DictionaryFailure("resource-missing") }
            body = try store.resource(spec["installationId"] as! String, revision: spec["revision"] as! String, path: path, work: work)
            media = try dictionaryMedia(path, bytes: body)
          }
          try work.check()
          DispatchQueue.main.async { [weak self, weak webView] in
            guard let self = self, let webView = webView, self.web === webView, self.tasks[key] === owned, let task = owned.task else { return }
            self.tasks.removeValue(forKey: key)
            do {
              try work.check()
              // Query variants are distinct WebKit resources even when the
              // underlying logical file is identical; charge each delivered URL.
              if url != rootURL && !self.assets.contains(url.absoluteString) {
                guard self.assets.count < 128, self.totalBytes + body.count <= 64 * 1024 * 1024,
                  self.totalPixels + media.pixels <= 32 * 1024 * 1024, self.totalFonts + media.fontBytes <= 8 * 1024 * 1024 else { throw DictionaryFailure("limit-exceeded") }
                self.assets.insert(url.absoluteString); self.totalBytes += body.count; self.totalPixels += media.pixels; self.totalFonts += media.fontBytes
              }
              var headers = ["Content-Type": media.mime, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": dictionaryCSP]
              var delivered = body, status = 200
              if let range = requestedRange {
                guard range.range(of: "^bytes=[0-9]+-[0-9]*$", options: .regularExpression) != nil else { throw DictionaryFailure("invalid-request") }
                let ends = range.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
                guard let start = Int(ends[0]), start >= 0, start < body.count else { throw DictionaryFailure("invalid-request") }
                let end = ends[1].isEmpty ? body.count - 1 : Int(ends[1]) ?? -1
                guard end >= start, end < body.count else { throw DictionaryFailure("invalid-request") }
                delivered = body.subdata(in: start..<(end + 1)); status = 206; headers["Content-Range"] = "bytes \(start)-\(end)/\(body.count)"
              }
              headers["Content-Length"] = String(delivered.count); headers["Accept-Ranges"] = "bytes"
              guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else { throw DictionaryFailure("read-failed") }
              task.didReceive(response); task.didReceive(delivered); task.didFinish()
            } catch { task.didFailWithError(error); self.assetError(url, error: error) }
          }
        } catch {
          DispatchQueue.main.async { [weak self] in
            guard let self = self, self.tasks[key] === owned, let task = owned.task else { return }
            self.tasks.removeValue(forKey: key); task.didFailWithError(error); self.assetError(url, error: error)
          }
        }
      }
    } catch { urlSchemeTask.didFailWithError(error); assetError(url, error: error) }
  }
  public func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    // Once WebKit stops a task it must receive NO callbacks, even a failure.
    tasks.removeValue(forKey: ObjectIdentifier(urlSchemeTask))?.work.cancel()
  }
  private func assetError(_ url: URL, error: Error) {
    if url == pageURL { event("error", ["code": dictionaryError(error)]) }
    else if !["ttf", "otf", "woff", "woff2"].contains(url.pathExtension.lowercased()) && url.lastPathComponent != "favicon.ico" { event("asset-error") }
  }
  public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard web === webView, let url = navigationAction.request.url, let root = pageURL, navigationAction.targetFrame?.isMainFrame == true else { decisionHandler(.cancel); return }
    if url == root || (url.absoluteString.components(separatedBy: "#").first == root.absoluteString && url.fragment != nil) { decisionHandler(.allow); return }
    decisionHandler(.cancel)
    guard navigationAction.navigationType == .linkActivated else { return }
    let raw = url.absoluteString
    if url.scheme?.lowercased() == "entry", let term = dictionaryEntryTerm(String(raw.dropFirst(8))) { event("entry", ["term": term]) }
    else if url.scheme?.lowercased() == "sound" { sound(String(raw.dropFirst(8))) }
  }
  private func sound(_ path: String) {
    guard let spec = spec, let root = pageURL,
      let url = URL(string: path.replacingOccurrences(of: "\\", with: "/"), relativeTo: root)?.absoluteURL,
      url.scheme == root.scheme, url.host == root.host, dictionaryPath(String(url.path.dropFirst())) else { event("asset-error"); return }
    do {
      let id = dictionaryID(), work = try store.admit(id)
      // Audio is retired with the page, including work that has not started.
      let key = ObjectIdentifier(work), owned = DictionarySchemeTask(id: id, work: work); tasks[key] = owned
      let store = self.store
      queue.addOperation { [weak self] in
        defer { store.finish(id) }
        do {
          let bytes = try store.resource(spec["installationId"] as! String, revision: spec["revision"] as! String, path: String(url.path.dropFirst()), work: work)
          guard try dictionaryMedia(url.path, bytes: bytes).audio else { throw DictionaryFailure("unsupported") }
          try work.check()
          DispatchQueue.main.async { [weak self] in
            guard let self = self, self.tasks[key] === owned else { return }
            self.tasks.removeValue(forKey: key)
            do { try work.check(); self.player?.stop(); let player = try AVAudioPlayer(data: bytes); self.player = player; if !player.play() { throw DictionaryFailure("unsupported") } }
            catch { self.event("asset-error") }
          }
        } catch { DispatchQueue.main.async { [weak self] in if self?.tasks[key] === owned { self?.tasks.removeValue(forKey: key); self?.event("asset-error") } } }
      }
    } catch { event("asset-error") }
  }
  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard web === webView, !ready else { return }
    webView.evaluateJavaScript("if(document.fonts)document.fonts.forEach(function(f){f.display='swap'})", in: nil, in: .defaultClient) { [weak self, weak webView] _ in
      guard let self = self, let webView = webView, self.web === webView else { return }
      self.ready = true; webView.alpha = 1; self.restoreScroll(self.scroll); self.event("ready")
    }
  }
  public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { if web === webView { event("error", ["code": "read-failed"]) } }
  public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { if web === webView { event("error", ["code": "read-failed"]) } }
  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if web === webView { event("error", ["code": "read-failed"]); release() } }
  public func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
  public func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) { completionHandler() }
  public func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) { completionHandler(false) }
  public func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) { completionHandler(nil) }
  public func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
  @available(iOS 18.4, *)
  public func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) { completionHandler(nil) }
  public func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
  @available(iOS 27.0, *)
  public func webView(_ webView: WKWebView, requestGeolocationPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
  private func outerScrollView() -> UIScrollView? {
    var ancestor = superview
    while let view = ancestor {
      if let scrollView = view as? UIScrollView { return scrollView }
      ancestor = view.superview
    }
    return nil
  }
  public func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    previousWebOffset = scrollView.contentOffset.y
  }
  public func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard ready, !coordinatingScroll else { return }
    // Keep WebKit's recognizers/selection and RN's outer delegate intact. An
    // entry-started scroll consumes preceding app content first; reverse
    // overscroll reveals it again, including for a short dictionary entry.
    if (scrollView.isDragging || scrollView.isDecelerating), let outer = outerScrollView() {
      let minimum = -outer.adjustedContentInset.top
      let maximum = max(minimum, outer.contentSize.height - outer.bounds.height + outer.adjustedContentInset.bottom)
      let offset = scrollView.contentOffset.y
      // Elastic recovery from a negative offset is not a forward gesture.
      let forward = max(0, offset - max(0, previousWebOffset))
      var consumed: CGFloat = 0
      if forward > 0 && outer.contentOffset.y < maximum {
        consumed = min(forward, maximum - outer.contentOffset.y)
      } else if offset < 0 && outer.contentOffset.y > minimum {
        consumed = max(offset, minimum - outer.contentOffset.y)
      }
      if consumed != 0 {
        coordinatingScroll = true
        outer.setContentOffset(CGPoint(x: outer.contentOffset.x, y: outer.contentOffset.y + consumed), animated: false)
        scrollView.setContentOffset(CGPoint(x: scrollView.contentOffset.x, y: offset - consumed), animated: false)
        coordinatingScroll = false
      }
    }
    previousWebOffset = scrollView.contentOffset.y
    publishScroll(scrollView)
  }
  private func publishScroll(_ scrollView: UIScrollView, force: Bool = false) {
    guard ready, force || Date().timeIntervalSince(lastScroll) >= 0.1 else { return }
    lastScroll = Date(); event("scroll", ["offset": max(0, Double(scrollView.contentOffset.y))])
  }
  public func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    publishScroll(scrollView, force: true)
  }
  public func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    publishScroll(scrollView, force: true)
  }
  func restoreScroll(_ offset: Double) {
    guard offset.isFinite, (0...33554432).contains(offset) else { return }
    scroll = offset
    if ready {
      coordinatingScroll = true
      web?.scrollView.setContentOffset(CGPoint(x: 0, y: offset), animated: false)
      previousWebOffset = web?.scrollView.contentOffset.y ?? 0
      coordinatingScroll = false
    }
  }
  private func event(_ type: String, _ values: DictionaryJSON = [:], pageID: String? = nil) {
    guard let id = pageID ?? spec?["pageId"] as? String else { return }
    var payload = values; payload["type"] = type; payload["pageId"] = id
    if let bytes = try? dictionaryJSON(payload), let message = String(data: bytes, encoding: .utf8) { onDictionaryEvent(["message": message]) }
  }
  func retired() { if spec != nil { event("retired") }; release() }
  private func release() {
    loading?.cancel(); loading = nil; tasks.values.forEach { $0.work.cancel() }; tasks.removeAll()
    player?.stop(); player = nil; spec = nil; document = nil; pageURL = nil; ready = false
    // configuration is a copy, not a way to detach a live scheme handler.
    // Blank/suspend the publisher document independently of slow provider reads.
    web?.stopLoading(); web?.pauseAllMediaPlayback(completionHandler: nil)
    web?.setAllMediaPlaybackSuspended(true, completionHandler: nil)
    web?.navigationDelegate = nil; web?.uiDelegate = nil; web?.scrollView.delegate = nil
    web?.loadHTMLString("", baseURL: nil); web?.removeFromSuperview(); web = nil
    assets.removeAll(); totalBytes = 0; totalPixels = 0; totalFonts = 0
    if DictionaryPages.active === self { DictionaryPages.active = nil }
  }
}
