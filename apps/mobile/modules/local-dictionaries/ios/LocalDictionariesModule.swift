import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

private final class DictionaryPickerDelegate: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
  var completion: ((URL?) -> Void)?
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { complete(urls.count == 1 ? urls[0] : nil) }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { complete(nil) }
  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { complete(nil) }
  private func complete(_ url: URL?) { let callback = completion; completion = nil; callback?(url) }
}

public final class LocalDictionariesModule: Module {
  private let store = DictionaryStore.shared
  private let reads: OperationQueue = { let q = OperationQueue(); q.maxConcurrentOperationCount = 2; q.qualityOfService = .userInitiated; return q }()
  private let mutations: OperationQueue = { let q = OperationQueue(); q.maxConcurrentOperationCount = 1; q.qualityOfService = .utility; return q }()
  private var picker: (id: String, delegate: DictionaryPickerDelegate, controller: UIDocumentPickerViewController, promise: Promise)?

  public func definition() -> ModuleDefinition {
    Name("LocalDictionaries")
    Events("onCatalogChanged")
    Function("isAvailable") { DictionaryStore.available }
    Function("publishLookupState") { (raw: String, token: String?, expiresAt: Double?) -> Bool in
      LookupSharedState.publish(raw, accessToken: token, expiresAt: expiresAt)
    }
    Function("retireLookupState") { LookupSharedState.retire() }
    AsyncFunction("publishExtensionAccessProbe") { () -> DictionaryJSON in
      return try self.store.publishExtensionAccessProbe()
    }
    View(LocalDictionaryView.self) {
      Events("onDictionaryEvent")
      Prop("page") { (view: LocalDictionaryView, value: String?) in view.setPage(value) }
      Prop("scrollOffset") { (view: LocalDictionaryView, value: Double?) in if let value = value { view.restoreScroll(value) } }
    }
    OnCreate {
      self.store.onChange = { [weak self] in DispatchQueue.main.async { [weak self] in self?.sendEvent("onCatalogChanged", ["changed": true]) } }
      self.store.onRetire = { DispatchQueue.main.async { DictionaryPages.retire() } }
      // Restore/publish device grants off the JS/UI thread, independent of auth
      // or visiting Settings. Existing installs can use the extension after the
      // app terminates without relinking or rebuilding their original corpus.
      self.mutations.addOperation { _ = try? self.store.snapshot() }
    }
    AsyncFunction("request") { (raw: String, promise: Promise) in
      do {
        let request = try validateDictionaryRequest(raw)
        let op = try dictionaryString(request, "operation")
        guard op == "catalog" || DictionaryStore.available else { throw DictionaryFailure("unsupported") }
        if op == "cancel" {
          let id = try dictionaryString(request, "requestId"); self.store.cancel(id)
          if self.picker?.id == id { self.cancelPicker() }
          self.resolve(promise, data: nil); return
        }
        if op == "retire" { self.store.cancelAll(); self.cancelPicker(); self.resolve(promise, data: nil); return }
        if ["unlink", "resources-assign", "enabled", "reconnect", "refresh", "rebuild"].contains(op) { self.store.cancelAll() }
        let id = request["requestId"] as? String ?? dictionaryID()
        let work = try self.store.admit(id)
        if op == "link" || op == "reconnect" {
          do { try self.pick(request, id: id, work: work, promise: promise) }
          catch { self.store.finish(id); throw error }
        } else {
          self.submit(request, id: id, work: work, promise: promise, queue: ["lookup", "document", "catalog"].contains(op) ? self.reads : self.mutations)
        }
      } catch { self.resolve(promise, error: error) }
    }.runOnQueue(.main)
    OnAppEntersBackground { self.store.cancelAll(); DispatchQueue.main.async { DictionaryPages.foreground = false; DictionaryPages.retire(); self.cancelPicker() } }
    OnAppEntersForeground { DispatchQueue.main.async { DictionaryPages.foreground = true } }
    OnDestroy { self.store.cancelAll(); self.store.onChange = nil; DispatchQueue.main.async { self.cancelPicker() } }
  }
  private func submit(_ request: DictionaryJSON, id: String, work: DictionaryWork, promise: Promise, queue: OperationQueue, url: URL? = nil) {
    queue.addOperation {
      defer { self.store.finish(id) }
      do {
        try work.check()
        let data = try url.map { try self.store.link($0, reconnect: request["folderId"] as? String, requestID: id, work: work) } ?? self.store.request(request, work: work)
        try work.check(); self.resolve(promise, data: data)
      } catch { self.store.terminal(id, error: error); self.resolve(promise, error: error) }
    }
  }
  private func pick(_ request: DictionaryJSON, id: String, work: DictionaryWork, promise: Promise) throws {
    guard picker == nil else { throw DictionaryFailure("limit-exceeded") }
    guard let presenter = appContext?.utilities?.currentViewController(), DictionaryPages.foreground else { throw DictionaryFailure("permission-required") }
    let controller = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
    controller.allowsMultipleSelection = false
    let delegate = DictionaryPickerDelegate()
    delegate.completion = { [weak self] url in
      guard let self = self, self.picker?.id == id else { return }
      self.picker = nil
      guard let url = url else { self.store.finish(id); self.resolve(promise, error: DictionaryFailure("cancelled")); return }
      self.submit(request, id: id, work: work, promise: promise, queue: self.mutations, url: url)
    }
    picker = (id, delegate, controller, promise)
    controller.delegate = delegate; controller.presentationController?.delegate = delegate
    presenter.present(controller, animated: true)
  }
  private func cancelPicker() {
    guard let active = picker else { return }
    picker = nil; active.delegate.completion = nil; active.controller.dismiss(animated: true)
    store.cancel(active.id); store.finish(active.id); resolve(active.promise, error: DictionaryFailure("cancelled"))
  }
  private func resolve(_ promise: Promise, data: DictionaryJSON?) {
    let response: DictionaryJSON = ["status": "ok", "data": data as Any? ?? NSNull()]
    promise.resolve(String(data: (try? dictionaryJSON(response)) ?? Data("{\"status\":\"error\",\"code\":\"read-failed\"}".utf8), encoding: .utf8)!)
  }
  private func resolve(_ promise: Promise, error: Error) {
    let response: DictionaryJSON = ["status": "error", "code": dictionaryError(error)]
    promise.resolve(String(data: try! dictionaryJSON(response), encoding: .utf8)!)
  }
}
