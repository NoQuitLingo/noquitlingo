import Foundation

enum LookupNetworkFailure: Error { case unavailable, offline, authentication, forbidden, cancelled }

/// Application API only: ephemeral, bounded, no cookies/cache/background replay,
/// redirects, refresh or /me. Credentials are never handed to publisher WebKit.
final class LookupNetwork: NSObject, URLSessionDataDelegate {
  private final class Job {
    let state: LookupStateEnvelope
    let admission: LookupNetworkAdmission
    let current: () -> Bool
    let complete: (Result<DictionaryJSON, LookupNetworkFailure>) -> Void
    var data = Data()
    var failure: LookupNetworkFailure?
    init(state: LookupStateEnvelope, admission: LookupNetworkAdmission, current: @escaping () -> Bool, complete: @escaping (Result<DictionaryJSON, LookupNetworkFailure>) -> Void) {
      self.state = state; self.admission = admission; self.current = current; self.complete = complete
    }
    func check() -> Bool { current() && (try? LookupSharedState.check(state, admission: admission)) != nil }
  }
  private let lock = NSLock()
  private var jobs: [Int: Job] = [:]
  private var tasks: [Int: URLSessionDataTask] = [:]
  private var session: URLSession!
  private let preparation: OperationQueue = { let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; queue.qualityOfService = .userInitiated; return queue }()
  private var retired = false
  override init() {
    super.init()
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil; configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false; configuration.waitsForConnectivity = false
    configuration.httpMaximumConnectionsPerHost = 1
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.timeoutIntervalForRequest = 70; configuration.timeoutIntervalForResource = 75
    let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; queue.qualityOfService = .userInitiated
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
  }
  static func component(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")) ?? ""
  }
  func request(_ path: String, body: DictionaryJSON? = nil, state: LookupStateEnvelope, current: @escaping () -> Bool, complete: @escaping (Result<DictionaryJSON, LookupNetworkFailure>) -> Void) {
    // Keychain/storage waits cannot hold the UIKit thread or local publication.
    preparation.addOperation { [weak self] in
      guard let self = self, current() else { return }
      self.prepare(path, body: body, state: state, current: current, complete: { result in
        DispatchQueue.main.async {
          guard current(), (try? LookupSharedState.check(state)) != nil else { return }
          if case .success = result, (try? LookupSharedState.check(state, access: true)) == nil {
            complete(.failure(.authentication)); return
          }
          complete(result)
        }
      })
    }
  }
  private func prepare(_ path: String, body: DictionaryJSON?, state: LookupStateEnvelope, current: @escaping () -> Bool, complete: @escaping (Result<DictionaryJSON, LookupNetworkFailure>) -> Void) {
    guard current(), let admission = LookupSharedState.credential(state),
      let url = URL(string: state.settings.backendBaseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path) else { complete(.failure(.authentication)); return }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: body == nil ? 15 : 70)
    request.httpShouldHandleCookies = false
    request.setValue("Bearer " + admission.accessToken, forHTTPHeaderField: "Authorization")
    request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
    request.setValue(state.settings.locale, forHTTPHeaderField: "Accept-Language")
    if let body = body {
      guard let data = try? dictionaryJSON(body), data.count <= 16 * 1024 else { complete(.failure(.unavailable)); return }
      request.httpMethod = "POST"; request.httpBody = data
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.setValue(UUID().uuidString, forHTTPHeaderField: "Idempotency-Key")
    }
    let job = Job(state: state, admission: admission, current: current, complete: complete)
    lock.lock()
    guard !retired else { lock.unlock(); return }
    let task = session.dataTask(with: request)
    jobs[task.taskIdentifier] = job; tasks[task.taskIdentifier] = task
    lock.unlock()
    // Admission is re-read after all request/body/session preparation, just
    // before resume. A selected-text action never waits for connectivity/retry.
    if job.check() { task.resume() } else { task.cancel() }
  }
  func cancel() {
    preparation.cancelAllOperations()
    lock.lock(); let old = Array(tasks.values); jobs.removeAll(); tasks.removeAll(); lock.unlock()
    old.forEach { $0.cancel() }
  }
  func retire() { lock.lock(); retired = true; lock.unlock(); cancel(); session.invalidateAndCancel() }
  private func job(_ task: URLSessionTask) -> Job? { lock.lock(); defer { lock.unlock() }; return jobs[task.taskIdentifier] }
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    guard let job = job(dataTask), job.check(), let response = response as? HTTPURLResponse else { completionHandler(.cancel); return }
    if response.statusCode == 401 {
      job.failure = .authentication; LookupSharedState.rejectCredential(job.state); completionHandler(.cancel); return
    }
    // A consent denial (including revocation after preflight) is not logout.
    if response.statusCode == 403 {
      job.failure = .forbidden; completionHandler(.cancel); return
    }
    guard (200..<300).contains(response.statusCode), response.expectedContentLength <= 4 * 1024 * 1024 else {
      job.failure = .unavailable; completionHandler(.cancel); return
    }
    completionHandler(.allow)
  }
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let job = job(dataTask), job.check() else { dataTask.cancel(); return }
    guard job.data.count + data.count <= 4 * 1024 * 1024 else { job.failure = .unavailable; dataTask.cancel(); return }
    job.data.append(data)
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    job(task)?.failure = .unavailable
    completionHandler(nil)
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock(); let job = jobs.removeValue(forKey: task.taskIdentifier); tasks.removeValue(forKey: task.taskIdentifier); lock.unlock()
    guard let job = job, job.current() else { return }
    let result: Result<DictionaryJSON, LookupNetworkFailure>
    if let failure = job.failure { result = .failure(failure) }
    else if (try? LookupSharedState.check(job.state)) == nil { return }
    else if !job.check() { result = .failure(.authentication) }
    else if let error = error as NSError? {
      result = .failure(error.domain == NSURLErrorDomain && [NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost].contains(error.code) ? .offline : .unavailable)
    } else if let value = try? dictionaryObject(job.data) { result = .success(value) }
    else { result = .failure(.unavailable) }
    // Recheck credentials after decode on this serial worker, never UIKit. The
    // final main-queue fence is nonsecret metadata/expiry only. An expired or
    // rejected token completes as local-only failure, not an endless spinner.
    let checked: Result<DictionaryJSON, LookupNetworkFailure>
    if case .success = result, !job.check() { checked = .failure(.authentication) }
    else { checked = result }
    DispatchQueue.main.async {
      guard job.current(), (try? LookupSharedState.check(job.state)) != nil else { return }
      job.complete(checked)
    }
  }
}
