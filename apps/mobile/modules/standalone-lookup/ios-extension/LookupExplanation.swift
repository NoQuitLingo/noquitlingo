import UIKit

private struct LookupPermissions: Decodable {
  struct Choice: Decodable {
    let feature: String
    let enabled: Bool
    let disclosure_version: String
  }
  let choices: [Choice]
}

extension LookupViewController {
  /// No selected text is included in this fresh application API read.
  func readPhrasePermission(current valid: @escaping () -> Bool, complete: @escaping (Bool, LookupNetworkFailure?) -> Void) {
    guard let state = state, canLookupOnline else { complete(false, .authentication); return }
    network.request("/api/settings/ai-consent", state: state, current: valid) { [weak self] result in
      guard let self = self, valid() else { return }
      var allowed = false
      var failure: LookupNetworkFailure?
      switch result {
      case .success(let value):
        if let data = try? dictionaryJSON(value), let permissions = try? JSONDecoder().decode(LookupPermissions.self, from: data) {
          allowed = permissions.choices.contains { $0.feature == "phrase" && $0.enabled && !$0.disclosure_version.isEmpty }
        } else { failure = .unavailable }
      case .failure(let error): failure = error
      }
      self.phraseAllowed = allowed; self.updateControls()
      complete(self.canExplain, failure)
    }
  }
  func explainStage(_ stage: String) {
    guard ["brief", "detail"].contains(stage), pendingStage == nil,
      canLookupOnline, stage == "brief" || (canExplain && brief != nil && detail == nil) else { return }
    let valid = current
    pendingStage = stage; retryStage = nil; feedback.isHidden = true; renderExplanation()
    readPhrasePermission(current: valid) { [weak self] allowed, failure in
      guard let self = self, valid() else { return }
      guard allowed, let state = self.state else {
        self.pendingStage = nil
        self.explanationFailed(stage, failure: failure ?? .forbidden); return
      }
      self.mode = "explain"; self.renderExplanation(); self.updateControls()
      self.sendExplanation(stage, state: state, current: valid)
    }
  }
  private func sendExplanation(_ stage: String, state: LookupStateEnvelope, current valid: @escaping () -> Bool) {
    let payload: DictionaryJSON = ["text": submitted, "stage": stage, "explanation_locale": state.settings.explanationLocale]
    network.request("/api/dictionary/explain-selection", body: payload, state: state, current: valid) { [weak self] result in
      guard let self = self, valid() else { return }
      self.pendingStage = nil
      switch result {
      case .success(let value):
        guard value["stage"] as? String == stage, let text = value["explanation"] as? String, !text.isEmpty else {
          self.explanationFailed(stage, failure: .unavailable); return
        }
        if stage == "brief" { self.brief = text } else { self.detail = text }
      case .failure(let failure): self.explanationFailed(stage, failure: failure); return
      }
      self.renderExplanation(); self.updateControls()
    }
  }
  func explanationFailed(_ stage: String, failure: LookupNetworkFailure) {
    if failure == .authentication { phraseAllowed = false; state = try? LookupSharedState.read() }
    if failure == .forbidden { phraseAllowed = false; brief = nil; detail = nil; override = nil }
    if brief == nil {
      mode = "dictionary"
      feedback.text = copy(failure == .authentication ? "localFallback" : failure == .offline ? "offlineFallback" : "briefExplainFailed")
      feedback.isHidden = failure == .forbidden
      startRemoteDictionary(submitted, current: current)
      refreshSourceButtons(); updateControls(); showActiveSource(force: true)
    } else {
      // Exactly two stages: keep the brief through detail loading/error; Retry
      // repeats the second action, never a conversation or a third stage.
      retryStage = stage; feedback.text = copy("detailExplainFailed"); feedback.isHidden = false
      renderExplanation(); updateControls()
    }
  }
  func makeText(_ value: String, markdown: Bool = false) -> UITextView {
    let text = UITextView(); text.isEditable = false; text.isSelectable = true; text.backgroundColor = .clear
    text.adjustsFontForContentSizeCategory = true; text.delegate = self; text.dataDetectorTypes = []
    text.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
    text.font = LookupAppearance.font(17); text.textColor = LookupAppearance.color(palette.foreground)
    if markdown, let parsed = try? AttributedString(markdown: value) {
      let formatted = NSMutableAttributedString(attributedString: NSAttributedString(parsed))
      let range = NSRange(location: 0, length: formatted.length)
      formatted.addAttributes([.font: LookupAppearance.font(17), .foregroundColor: LookupAppearance.color(palette.foreground)], range: range)
      // Text presentation never launches URLs, requests images, or gives the AI
      // output another network/containing-app capability.
      formatted.removeAttribute(.link, range: range); text.attributedText = formatted
    } else { text.text = value }
    return text
  }
  func renderExplanation() {
    guard mode == "explain" else { return }
    clearBody(); sourceScroll.isHidden = true
    let scroll = UIScrollView(); scroll.alwaysBounceVertical = true
    let stack = UIStackView(); stack.axis = .vertical; stack.spacing = 16; stack.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
    ])
    if let brief = brief { let text = makeText(brief, markdown: true); text.isScrollEnabled = false; text.accessibilityIdentifier = "standalone-brief"; stack.addArrangedSubview(text) }
    if pendingStage != nil {
      let spinner = UIActivityIndicatorView(style: .medium); spinner.color = LookupAppearance.color(palette.foreground); spinner.startAnimating()
      let label = UILabel(); label.text = copy("analyzing"); label.font = LookupAppearance.font(14); label.adjustsFontForContentSizeCategory = true; label.textColor = LookupAppearance.color(palette.secondary)
      let row = UIStackView(arrangedSubviews: [spinner, label]); row.axis = .horizontal; row.spacing = 8; row.alignment = .center; stack.addArrangedSubview(row)
    }
    if let detail = detail { let text = makeText(detail, markdown: true); text.isScrollEnabled = false; text.accessibilityIdentifier = "standalone-detail"; stack.addArrangedSubview(text) }
    if pendingStage == nil, canExplain, detail == nil, brief != nil {
      let button = UIButton(type: .system); button.setTitle(copy(retryStage == nil ? "more" : "retry"), for: .normal)
      button.titleLabel?.font = LookupAppearance.font(15, bold: true); button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.tintColor = LookupAppearance.color(palette.foreground); button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      button.accessibilityIdentifier = "standalone-explain-more"
      button.addAction(UIAction { [weak self] _ in self?.explainStage("detail") }, for: .touchUpInside); stack.addArrangedSubview(button)
    }
    mountBody(scroll)
  }
  func structuredEntry(_ entry: DictionaryJSON) -> UITextView {
    let output = NSMutableAttributedString(string: "")
    func append(_ value: String?, size: CGFloat = 17, bold: Bool = false, secondary: Bool = false) {
      guard let value = value, !value.isEmpty else { return }
      let paragraph = NSMutableParagraphStyle(); paragraph.paragraphSpacing = 12; paragraph.lineSpacing = 3
      output.append(NSAttributedString(string: value + "\n", attributes: [.font: LookupAppearance.font(size, bold: bold),
        .foregroundColor: LookupAppearance.color(secondary ? palette.secondary : palette.foreground), .paragraphStyle: paragraph]))
    }
    let language = settings.explanationLocale.split(separator: "-").first.map(String.init) ?? "en"
    func translations(_ value: Any?) {
      for item in value as? [DictionaryJSON] ?? [] {
        if let locale = item["language"] as? String, !locale.lowercased().hasPrefix(language.lowercased()) { continue }
        append(item["text"] as? String, size: 15, secondary: true)
      }
    }
    func definitions(_ value: Any?) {
      for definition in value as? [DictionaryJSON] ?? [] { append(definition["text"] as? String); translations(definition["translations"]) }
    }
    func examples(_ value: Any?) {
      for example in value as? [DictionaryJSON] ?? [] {
        if let text = example["text"] as? String { append("“" + text + "”", size: 15, secondary: true) }; translations(example["translations"])
      }
    }
    func senses(_ value: Any?) {
      for sense in value as? [DictionaryJSON] ?? [] {
        append(sense["part_of_speech"] as? String, size: 14, bold: true); append(sense["grammar"] as? String, size: 14, secondary: true)
        definitions(sense["definitions"]); translations(sense["translations"]); examples(sense["examples"])
        if let note = sense["note"] as? DictionaryJSON { append(note["text"] as? String, size: 15, secondary: true) }
      }
    }
    append(entry["headword"] as? String ?? submitted, size: 24, bold: true)
    for pronunciation in entry["pronunciations"] as? [DictionaryJSON] ?? [] { append(pronunciation["value"] as? String, size: 15, secondary: true) }
    for form in entry["forms"] as? [DictionaryJSON] ?? [] { append([form["label"] as? String, form["form"] as? String].compactMap { $0 }.joined(separator: " · "), size: 15, secondary: true) }
    definitions(entry["definitions"]); senses(entry["senses"]); translations(entry["translations"]); examples(entry["examples"])
    for key in ["phrases", "idioms", "collocations"] {
      for phrase in entry[key] as? [DictionaryJSON] ?? [] {
        append(phrase["phrase"] as? String ?? phrase["text"] as? String, bold: true); definitions(phrase["definitions"]); senses(phrase["senses"]); translations(phrase["translations"]); examples(phrase["examples"])
      }
    }
    for key in ["etymology", "encyclopedia"] { if let text = entry[key] as? DictionaryJSON { append(text["text"] as? String); translations(text["translations"]) } }
    let text = makeText(""); text.attributedText = output; return text
  }
  func textView(_ textView: UITextView, shouldInteractWith URL: URL, in characterRange: NSRange, interaction: UITextItemInteraction) -> Bool { false }
}
