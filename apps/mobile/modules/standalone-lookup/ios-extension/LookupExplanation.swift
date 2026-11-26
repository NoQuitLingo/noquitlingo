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
    guard ["brief", "detail"].contains(stage), pendingStage == nil else { return }
    guard canLookupOnline else {
      if isPassage, stage == "brief" { explanationFailed(stage, failure: .authentication) }
      return
    }
    guard stage == "brief" || (canExplain && brief != nil && detail == nil) else { return }
    let valid = current
    pendingStage = stage; retryStage = nil; passageFailure = nil; feedback.isHidden = true; renderExplanation()
    readPhrasePermission(current: valid) { [weak self] allowed, failure in
      guard let self = self, valid() else { return }
      guard allowed, let state = self.state else {
        self.pendingStage = nil
        let reason = failure ?? (self.canLookupOnline ? .forbidden : .authentication)
        self.explanationFailed(stage, failure: reason); return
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
    if isPassage, brief == nil {
      passageFailure = failure
      renderExplanation(); updateControls(); return
    }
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
    sourceScroll.isHidden = true
    if let failure = passageFailure {
      let key: String
      switch failure {
      case .authentication: key = "signInForExplanation"
      case .forbidden: key = "phrasePermissionRequired"
      case .offline: key = "checkConnection"
      default: key = "briefExplainFailed"
      }
      // The query stays editable; the search button can submit it again.
      showMessage(copy(key)); return
    }
    clearBody()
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
  func textView(_ textView: UITextView, shouldInteractWith URL: URL, in characterRange: NSRange, interaction: UITextItemInteraction) -> Bool { false }
}
