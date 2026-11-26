import UIKit

private final class LookupSourceTab: UIButton {
  let underline = UIView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    titleLabel?.numberOfLines = 2; titleLabel?.lineBreakMode = .byTruncatingTail
    titleLabel?.textAlignment = .center
    contentEdgeInsets = UIEdgeInsets(top: 4, left: 12, bottom: 6, right: 12)
    widthAnchor.constraint(greaterThanOrEqualToConstant: 92).isActive = true
    widthAnchor.constraint(lessThanOrEqualToConstant: 180).isActive = true
    underline.isUserInteractionEnabled = false
    underline.translatesAutoresizingMaskIntoConstraints = false; addSubview(underline)
    NSLayoutConstraint.activate([
      underline.leadingAnchor.constraint(equalTo: leadingAnchor), underline.trailingAnchor.constraint(equalTo: trailingAnchor),
      underline.bottomAnchor.constraint(equalTo: bottomAnchor), underline.heightAnchor.constraint(equalToConstant: 2),
    ])
  }
  required init?(coder: NSCoder) { return nil }
}

extension LookupViewController {
  func startDictionary(current valid: @escaping () -> Bool, remote: Bool) {
    localPending = true
    reads.addOperation { [weak self] in
      guard valid() else { return }
      do {
        let (_, area) = try dictionaryLookupGroup()
        let store = SharedDictionaryReader(lease: try DictionaryGenerationLease.acquire(area))
        let local = store.sources.map { source -> LookupSourceRow in
          let row = LookupSourceRow(id: "device:" + source.id, title: source.title, device: source.id)
          if source.status != "ready" { row.status = source.status == "error" ? "error" : "unavailable" }
          return row
        }
        DispatchQueue.main.async { [weak self] in
          guard let self = self, valid() else { store.retire(); return }
          self.reader = store; self.localPending = false
          self.rows = local + self.rows.filter { $0.device == nil }
          self.sourcesDidLoad()
        }
      } catch {
        let failed = dictionaryError(error) != "missing"
        DispatchQueue.main.async { [weak self] in
          guard let self = self, valid() else { return }
          self.localPending = false; self.localUnavailable = failed
          self.sourcesDidLoad()
        }
      }
    }
    if remote { startRemoteDictionary(current: valid) }
  }
  func startRemoteDictionary(current valid: @escaping () -> Bool) {
    guard !isPassage, remoteCatalog == .idle, canLookupOnline, let state = state else { return }
    remoteCatalog = .loading
    network.request("/api/dictionary/sources", state: state, current: valid) { [weak self] result in
      guard let self = self, valid() else { return }
      self.remoteCatalog = .failed
      switch result {
      case .failure(let error):
        if error == .authentication { self.state = try? LookupSharedState.read(); self.updateControls() }
      case .success(let data):
        if let items = data["items"] as? [DictionaryJSON], items.count <= 256 {
          let remote = Self.onlineSources(items, preferred: state.settings.serverSourceIds ?? [])
          if !remote.isEmpty || (data["runtime"] as? DictionaryJSON)?["state"] as? String != "unavailable" {
            self.remoteCatalog = .loaded
            self.rows = self.rows.filter { $0.device != nil } + remote
          }
        }
      }
      self.sourcesDidLoad()
    }
  }
  static func onlineSources(_ items: [DictionaryJSON], preferred: [String]) -> [LookupSourceRow] {
    var seen = Set<String>()
    let ready = items.compactMap { item -> LookupSourceRow? in
      guard item["status"] as? String == "ready",
        let id = item["source_id"] as? String, id.utf8.count <= 80,
        id.range(of: #"\A[a-z][a-z0-9_]{1,79}\z"#, options: .regularExpression) != nil,
        let title = item["display_name"] as? String, !title.isEmpty,
        seen.insert(id).inserted else { return nil }
      return LookupSourceRow(id: id, title: title, device: nil)
    }
    // The containing app's selection (including []) is priority, not admission.
    let byID = Dictionary(uniqueKeysWithValues: ready.map { ($0.id, $0) })
    seen.removeAll()
    return preferred.compactMap { seen.insert($0).inserted ? byID[$0] : nil } +
      ready.filter { !seen.contains($0.id) }
  }
  private func sourcesDidLoad() {
    let previous = selected
    if selected == nil, !localPending {
      selected = rows.first(where: { $0.status == "pending" })?.id ??
        (remoteCatalog == .loading ? nil : rows.first?.id)
    }
    if remoteCatalog == .failed, !rows.isEmpty {
      feedback.text = copy("sourceFailed"); feedback.isHidden = false
    }
    refreshSourceButtons()
    if selected != previous { revealSelectedSource() }
    showActiveSource()
  }
  private func readLocal(_ row: LookupSourceRow, text: String, store: SharedDictionaryReader, current valid: @escaping () -> Bool) {
    guard let device = row.device else { return }
    row.started = true; localReading = row
    let offset = row.offset
    reads.addOperation { [weak self] in
      guard valid() else { return }
      let result: Result<DictionaryJSON, Error>
      do {
        let id = dictionaryID(), work = try store.admit(id); defer { store.finish(id) }
        let request: DictionaryJSON = ["operation": "lookup", "installationId": device, "query": text, "offset": offset, "requestId": id]
        let validated = try validateDictionaryRequest(String(data: dictionaryJSON(request), encoding: .utf8)!)
        result = .success(try store.read(validated, work: work))
      } catch { result = .failure(error) }
      DispatchQueue.main.async { [weak self] in
        guard let self = self, valid(), self.localReading === row else { return }
        self.localReading = nil
        if self.selected != row.id {
          row.started = false
        } else {
          switch result {
          case .success(let value):
            row.result = value
            let status = value["status"] as? String
            row.status = status == "found" || status == "not-found" ? status! : "error"
          case .failure(let error):
            let code = dictionaryError(error)
            row.status = code == "limit-exceeded" ? "limited" :
              ["missing", "permission-required", "unsupported"].contains(code) ? "unavailable" : "error"
          }
        }
        self.sourceReadFinished(row)
      }
    }
  }
  private func readRemote(_ row: LookupSourceRow, text: String, state: LookupStateEnvelope, current valid: @escaping () -> Bool) {
    row.started = true; remoteReading = row
    let path = "/api/dictionary/sources/" + LookupNetwork.component(row.id) + "/lookup/" + LookupNetwork.component(text)
    network.request(path, state: state, current: valid) { [weak self] result in
      guard let self = self, valid(), self.remoteReading === row else { return }
      self.remoteReading = nil
      if case .failure(.authentication) = result {
        self.state = try? LookupSharedState.read(); self.updateControls()
      }
      if self.selected != row.id {
        row.started = false
      } else {
        switch result {
        case .success(let value):
          if let found = value["found"] as? Bool {
            row.status = found ? "found" : "not-found"
            if found { row.result = value }
          } else { row.status = "error" }
        case .failure(let error): row.status = error == .authentication ? "unavailable" : "error"
        }
      }
      self.sourceReadFinished(row)
    }
  }
  private func sourceReadFinished(_ row: LookupSourceRow) {
    row.version += 1; refreshSourceButtons(); showActiveSource()
  }
  private func activateSource(_ id: String) {
    guard selected != id, rows.contains(where: { $0.id == id }) else { return }
    if let previous = rows.first(where: { $0.id == selected }), previous.started,
      previous !== localReading, previous !== remoteReading {
      // Only retain the current result. Re-read local opaque document refs and
      // avoid accumulating server entry payloads while browsing a long catalog.
      resetSource(previous)
    }
    selected = id
    refreshSourceButtons(); revealSelectedSource(); showActiveSource()
  }
  private func resetSource(_ row: LookupSourceRow) {
    row.status = "pending"; row.started = false; row.result = nil; row.version += 1
  }
  var sourceTabHeight: CGFloat {
    max(44, ceil(LookupAppearance.font(11, bold: true, textStyle: .caption1).lineHeight * 2 + 10))
  }
  func refreshSourceButtons() {
    guard settings != nil else { return }
    sourceScroll.isHidden = mode != "dictionary" || rows.isEmpty
    let ids = rows.map { "dictionary-source-" + $0.id }
    if sourceButtons.arrangedSubviews.map(\.accessibilityIdentifier) != ids.map(Optional.some) {
      sourceButtons.arrangedSubviews.forEach { $0.removeFromSuperview() }
      for (id, row) in zip(ids, rows) {
        let button = LookupSourceTab(frame: .zero), sourceID = row.id
        button.accessibilityIdentifier = id
        button.addAction(UIAction { [weak self] _ in self?.activateSource(sourceID) }, for: .touchUpInside)
        sourceButtons.addArrangedSubview(button)
      }
    }
    let font = LookupAppearance.font(11, bold: true, textStyle: .caption1), locale = Locale(identifier: settings.locale)
    for (view, row) in zip(sourceButtons.arrangedSubviews, rows) {
      guard let button = view as? LookupSourceTab else { continue }
      let active = row.id == selected
      let primary = LookupAppearance.color(palette.primaryBackground)
      let title = row.title.uppercased(with: locale)
      button.setAttributedTitle(NSAttributedString(string: title, attributes: [
        .font: font, .kern: 0.65, .foregroundColor: active ? primary : LookupAppearance.color(palette.muted),
      ]), for: .normal)
      button.backgroundColor = active ? LookupAppearance.color(palette.selectedBackground) : .clear
      button.underline.backgroundColor = active ? primary : LookupAppearance.color(palette.border)
      button.accessibilityLabel = row.title
      button.accessibilityTraits = .button; if active { button.accessibilityTraits.insert(.selected) }
      button.accessibilityValue = active && row.status == "pending" ? copy("lookingUp") : nil
    }
  }
  private func revealSelectedSource() {
    guard !sourceScroll.isHidden, let id = selected,
      let button = sourceButtons.arrangedSubviews.first(where: { $0.accessibilityIdentifier == "dictionary-source-" + id }) else { return }
    sourceScroll.layoutIfNeeded()
    sourceScroll.scrollRectToVisible(sourceScroll.convert(button.bounds, from: button), animated: false)
  }
  func showActiveSource(force: Bool = false) {
    guard settings != nil, mode == "dictionary" else { return }
    guard let row = rows.first(where: { $0.id == selected }) else {
      if localPending || remoteCatalog == .loading { showMessage(copy("lookingUp"), loading: true) }
      else if remoteCatalog == .failed { showRetryMessage(copy("readFailed")) }
      else if localUnavailable { showRetryMessage(copy("sourceUnavailable")) }
      else { showMessage(copy(canExplain ? "unavailable" : "noLocal")) }
      return
    }
    // Start only the active source, with at most one operation per reader.
    // When an older operation finishes it can start the latest selected tab.
    if row.status == "pending", !row.started {
      if row.device != nil {
        if localReading == nil, let store = reader { readLocal(row, text: submitted, store: store, current: current) }
      } else if remoteReading == nil {
        if let state = state, canLookupOnline { readRemote(row, text: submitted, state: state, current: current) }
        else { row.status = "unavailable"; row.version += 1; refreshSourceButtons() }
      }
    }
    let key = row.id + ":" + String(row.version)
    guard force || rendered != key else { return }; rendered = key
    if row.status == "pending" { showMessage(copy("lookingUp"), loading: true); return }
    if row.status == "limited" { showMessage(copy("entryLimit")); return }
    if row.status == "error" || row.status == "unavailable" {
      showRetryMessage(copy(row.status == "unavailable" && row.device != nil ? "sourceUnavailable" : "readFailed")); return
    }
    guard row.status == "found", let result = row.result else { showMessage(copy("noMatch")); return }
    clearBody()
    if let device = row.device, let reader = reader, let revision = result["revision"] as? String,
      let content = result["body"] as? DictionaryJSON, let documents = content["documents"] as? [DictionaryJSON], !documents.isEmpty {
      row.selectedDocument = min(row.selectedDocument, documents.count - 1)
      guard let document = documents[row.selectedDocument]["documentId"] as? String else { showRetryMessage(copy("readFailed")); return }
      let page = DictionaryPublisherView(store: reader, queue: reads), pageID = dictionaryID(), valid = current
      page.onDictionaryEvent = { [weak self, weak page] value in
        guard let self = self, let page = page, self.publisher === page, valid() else { return }
        self.publisherEvent(value, pageID: pageID)
      }
      publisher = page; mountBody(localPage(page, row: row, content: content, documents: documents))
      let spec: DictionaryJSON = ["pageId": pageID, "installationId": device, "revision": revision, "documentId": document,
        "theme": ["background": palette.background, "foreground": palette.foreground, "link": palette.foreground, "border": palette.border,
          "fontFamily": "Inter, Arial, sans-serif", "fontSize": 16.0, "lineHeight": 1.6, "colorScheme": traitCollection.userInterfaceStyle == .dark ? "dark" : "light"]]
      if let bytes = try? dictionaryJSON(spec), let raw = String(data: bytes, encoding: .utf8) { page.setPage(raw) }
    } else if let entry = result["entry"] as? DictionaryJSON {
      mountBody(structuredEntry(entry))
    } else { showRetryMessage(copy("readFailed")) }
  }
  func publisherEvent(_ event: DictionaryJSON, pageID: String) {
    guard let raw = event["message"] as? String, raw.utf8.count <= 8192,
      let value = try? dictionaryObject(Data(raw.utf8)), value["pageId"] as? String == pageID,
      let type = value["type"] as? String else { return }
    if type == "entry", let term = value["term"] as? String {
      let alert = UIAlertController(title: term, message: nil, preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: copy("done"), style: .cancel))
      alert.addAction(UIAlertAction(title: copy("submit"), style: .default) { [weak self] _ in self?.editor.text = term; self?.submit(mode: "dictionary") })
      present(alert, animated: true)
    } else if type == "retired" {
      cancelQuery(); editor.text = ""; submitted = ""; brief = nil; detail = nil
      showMessage(copy("selectionUnavailable")); updateControls()
    } else if type == "error" {
      let code = value["code"] as? String
      showRetryMessage(copy(code == "limit-exceeded" ? "entryLimit" : code == "source-changed" ? "sourceChanged" : "readFailed"))
    } else if type == "asset-error" { feedback.text = copy("displayWarning"); feedback.isHidden = false }
  }
  func retrySource() {
    guard let row = rows.first(where: { $0.id == selected }) else {
      submit(mode: "dictionary", text: submitted); return
    }
    resetSource(row); refreshSourceButtons(); showActiveSource()
  }
  func showRetryMessage(_ message: String) {
    clearBody(); bodyMinimum.constant = 160
    let label = UILabel(); label.text = message; label.textColor = LookupAppearance.color(palette.secondary)
    label.font = LookupAppearance.font(15); label.adjustsFontForContentSizeCategory = true; label.numberOfLines = 0; label.textAlignment = .center
    label.setContentCompressionResistancePriority(.required, for: .vertical)
    let retry = UIButton(type: .system); retry.setTitle(copy("retry"), for: .normal); retry.tintColor = LookupAppearance.color(palette.foreground)
    retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    retry.addAction(UIAction { [weak self] _ in self?.retrySource() }, for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [label, retry]); stack.axis = .vertical; stack.alignment = .center; stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false; body.addSubview(stack)
    NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: body.leadingAnchor), stack.trailingAnchor.constraint(equalTo: body.trailingAnchor), stack.centerYAnchor.constraint(equalTo: body.centerYAnchor), stack.topAnchor.constraint(greaterThanOrEqualTo: body.topAnchor, constant: 8), stack.bottomAnchor.constraint(lessThanOrEqualTo: body.bottomAnchor, constant: -8)])
  }
}
