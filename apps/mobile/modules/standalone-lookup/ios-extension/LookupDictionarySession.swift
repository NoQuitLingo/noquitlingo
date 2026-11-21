import UIKit

extension LookupViewController {
  func startDictionary(_ text: String, current valid: @escaping () -> Bool, remote: Bool) {
    localPending = true
    reads.addOperation { [weak self] in
      guard let self = self, valid() else { return }
      do {
        let (_, area) = try dictionaryLookupGroup()
        let store = SharedDictionaryReader(lease: try DictionaryGenerationLease.acquire(area))
        let sources = store.sources
        DispatchQueue.main.async { [weak self] in
          guard let self = self, valid() else { store.retire(); return }
          self.reader = store; self.localPending = false
          let local = sources.map { source -> LookupSourceRow in
            let row = LookupSourceRow(id: "device:" + source.id, title: source.title, device: source.id)
            if source.status != "ready" || source.index == nil { row.status = source.status == "error" ? "error" : "unavailable" }
            return row
          }
          self.rows = local + self.rows.filter { $0.device == nil }
          if !self.selectionWasExplicit { self.selected = self.rows.first?.id }
          // Read only the active local source. This keeps opaque document refs
          // live (and one WK publisher bounded) even with 32 linked sources.
          self.refreshSourceButtons(); self.showActiveSource()
        }
      } catch {
        let failed = dictionaryError(error) != "missing"
        DispatchQueue.main.async { [weak self] in
          guard let self = self, valid() else { return }
          self.localPending = false; self.localUnavailable = failed
          self.refreshSourceButtons(); self.showActiveSource()
        }
      }
    }
    if remote { startRemoteDictionary(text, current: valid) }
  }
  func startRemoteDictionary(_ text: String, current valid: @escaping () -> Bool) {
    guard canLookupOnline, let state = state, state.settings.serverSourceIds?.isEmpty != true,
      !remotePending, !rows.contains(where: { $0.device == nil }) else { return }
    remotePending = true
    network.request("/api/dictionary/sources", state: state, current: valid) { [weak self] result in
      guard let self = self, valid() else { return }
      self.remotePending = false
      switch result {
      case .failure(let error):
        if error == .authentication { self.state = try? LookupSharedState.read(); self.updateControls() }
        self.feedback.text = self.copy("sourceFailed"); self.feedback.isHidden = false
      case .success(let data):
        guard let all = data["items"] as? [DictionaryJSON], all.count <= 256 else {
          self.feedback.text = self.copy("sourceFailed"); self.feedback.isHidden = false; self.showActiveSource(); return
        }
        let ids = state.settings.serverSourceIds
        let items = ids.map { selected in selected.map { id in all.first { $0["source_id"] as? String == id } ?? ["source_id": id, "display_name": id, "status": "missing"] } } ?? all
        let remote = items.compactMap { item -> LookupSourceRow? in
          guard let id = item["source_id"] as? String, let title = item["display_name"] as? String else { return nil }
          let row = LookupSourceRow(id: id, title: title, device: nil)
          if item["status"] as? String != "ready" { row.status = item["status"] as? String == "error" ? "error" : "unavailable" }
          return row
        }
        self.rows = self.rows.filter { $0.device != nil } + remote
        if self.selected == nil { self.selected = self.rows.first?.id }
        for row in remote where row.status == "pending" { self.readRemote(row, text: text, state: state, current: valid) }
      }
      self.refreshSourceButtons(); self.showActiveSource()
    }
  }
  func readLocal(_ row: LookupSourceRow, text: String, store: SharedDictionaryReader, current valid: @escaping () -> Bool, offset: Int = 0) {
    row.started = true; row.offset = offset
    reads.addOperation { [weak self] in
      guard valid(), let device = row.device else { return }
      let result: Result<DictionaryJSON, Error>
      do {
        let id = dictionaryID(), work = try store.admit(id); defer { store.finish(id) }
        let request: DictionaryJSON = ["operation": "lookup", "installationId": device, "query": text, "offset": offset, "requestId": id]
        let validated = try validateDictionaryRequest(String(data: dictionaryJSON(request), encoding: .utf8)!)
        result = .success(try store.read(validated, work: work))
      } catch { result = .failure(error) }
      DispatchQueue.main.async { [weak self] in
        guard let self = self, valid(), self.rows.contains(where: { $0 === row }) else { return }
        switch result {
        case .success(let value):
          row.result = value; row.offset = offset
          let status = value["status"] as? String
          row.status = status == "found" || status == "not-found" ? status! : "error"
        case .failure(let error): row.status = ["missing", "permission-required", "unsupported"].contains(dictionaryError(error)) ? "unavailable" : "error"
        }
        row.version += 1; self.refreshSourceButtons(); self.showActiveSource()
      }
    }
  }
  func readRemote(_ row: LookupSourceRow, text: String, state: LookupStateEnvelope, current valid: @escaping () -> Bool) {
    let path = "/api/dictionary/sources/" + LookupNetwork.component(row.id) + "/lookup/" + LookupNetwork.component(text)
    network.request(path, state: state, current: valid) { [weak self] result in
      guard let self = self, valid(), self.rows.contains(where: { $0 === row }) else { return }
      switch result {
      case .success(let value):
        row.result = value
        if let found = value["found"] as? Bool { row.status = found ? "found" : "not-found" }
        else { row.status = "error" }
      case .failure(let error):
        row.status = error == .authentication ? "unavailable" : "error"
        if error == .authentication { self.state = try? LookupSharedState.read(); self.updateControls() }
      }
      row.version += 1; self.refreshSourceButtons(); self.showActiveSource()
    }
  }
  func refreshSourceButtons() {
    guard settings != nil else { return }
    sourceScroll.isHidden = mode != "dictionary" || rows.isEmpty
    sourceButtons.arrangedSubviews.forEach { sourceButtons.removeArrangedSubview($0); $0.removeFromSuperview() }
    for row in rows {
      let button = UIButton(type: .system)
      button.setTitle(row.title, for: .normal); button.titleLabel?.numberOfLines = 2; button.titleLabel?.lineBreakMode = .byWordWrapping
      button.titleLabel?.font = LookupAppearance.font(12, bold: true); button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.titleLabel?.textAlignment = .center; button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)
      button.setTitleColor(LookupAppearance.color(row.id == selected ? palette.foreground : palette.muted), for: .normal)
      button.backgroundColor = row.id == selected ? LookupAppearance.color(palette.selectedBackground) : .clear; button.layer.cornerRadius = 8
      button.accessibilityLabel = row.title; button.accessibilityIdentifier = "dictionary-source-" + row.id
      button.accessibilityTraits = .button; if row.id == selected { button.accessibilityTraits.insert(.selected) }
      if row.status == "pending" { button.accessibilityValue = copy("lookingUp") }
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: 112).isActive = true
      button.widthAnchor.constraint(lessThanOrEqualToConstant: 180).isActive = true
      button.addAction(UIAction { [weak self] _ in
        guard let self = self, self.selected != row.id else { return }
        self.selected = row.id; self.selectionWasExplicit = true
        // Regenerate this source's opaque references on re-entry instead of
        // assuming refs from an arbitrarily old source tab remain admitted.
        if row.device != nil, row.started { row.status = "pending"; row.started = false; row.version += 1 }
        self.refreshSourceButtons(); self.showActiveSource()
      }, for: .touchUpInside)
      sourceButtons.addArrangedSubview(button)
    }
  }
  func showActiveSource(force: Bool = false) {
    guard settings != nil, mode == "dictionary" else { return }
    guard let row = rows.first(where: { $0.id == selected }) else {
      if localPending || remotePending { showMessage(copy("lookingUp"), loading: true) }
      else if localUnavailable { showRetryMessage(copy("sourceUnavailable")) }
      else { showMessage(copy(canExplain ? "unavailable" : "noLocal")) }
      return
    }
    let key = row.id + ":" + String(row.version)
    guard force || rendered != key else { return }; rendered = key
    if row.status == "pending" {
      if row.device != nil, !row.started, let store = reader { readLocal(row, text: submitted, store: store, current: current, offset: row.offset) }
      showMessage(copy("lookingUp"), loading: true); return
    }
    if row.status == "error" || row.status == "unavailable" { showRetryMessage(copy(row.status == "error" ? "readFailed" : "sourceUnavailable")); return }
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
    row.status = "pending"; row.version += 1
    if row.device != nil, let store = reader {
      readLocal(row, text: submitted, store: store, current: current, offset: row.offset)
    } else if let state = state, canLookupOnline { readRemote(row, text: submitted, state: state, current: current) }
    else { row.status = "unavailable" }
    refreshSourceButtons(); showActiveSource()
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
