import UIKit
import UniformTypeIdentifiers

final class LookupSourceRow {
  let id: String
  let title: String
  let device: String?
  var status = "pending"
  var result: DictionaryJSON?
  var started = false
  var offset = 0
  var selectedDocument = 0
  var version = 0
  init(id: String, title: String, device: String?) { self.id = id; self.title = title; self.device = device }
}

enum LookupCatalogLoad { case idle, loading, loaded, failed }

/// Supported, self-contained Share extension. No React runtime, containing-app
/// launch, clipboard, history, saved query/answer or source replacement result.
final class LookupViewController: UIViewController, UITextViewDelegate {
  let lifetime = LookupLifetime()
  let reads: OperationQueue = { let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; queue.qualityOfService = .userInitiated; return queue }()
  let network = LookupNetwork()
  var current: () -> Bool = { false }
  var state: LookupStateEnvelope?
  var settings: LookupSettings!
  var reader: SharedDictionaryReader?
  var rows: [LookupSourceRow] = []
  var selected: String?
  var localPending = false
  var localUnavailable = false
  var remoteCatalog: LookupCatalogLoad = .idle
  var localReading: LookupSourceRow?
  var remoteReading: LookupSourceRow?
  var rendered: String?
  var publisher: DictionaryPublisherView?
  var submitted = ""
  var mode = "dictionary"
  var override: String?
  var phraseAllowed = false
  var brief: String?
  var detail: String?
  var pendingStage: String?
  var retryStage: String?
  var passageFailure: LookupNetworkFailure?
  var providerProgress: Progress?
  var observers: [NSObjectProtocol] = []
  var watchingDarwin = false
  var finished = false

  let editor = UITextView()
  let placeholder = UILabel()
  let done = UIButton(type: .system)
  let search = UIButton(type: .system)
  let clear = UIButton(type: .system)
  let dictionary = UIButton(type: .system)
  let explain = UIButton(type: .system)
  let feedback = UILabel()
  let resultQuery = UILabel()
  let sourceScroll = UIScrollView()
  let sourceButtons = UIStackView()
  let contentScroll = UIScrollView()
  let modes = UIStackView()
  let body = UIView()
  let input = UIView()
  var editorHeight: NSLayoutConstraint!
  var sourcesHeight: NSLayoutConstraint!
  var bodyMinimum: NSLayoutConstraint!
  var viewportHeight: CGFloat = 0
  var palette: LookupPalette { traitCollection.userInterfaceStyle == .dark ? settings.dark : settings.light }
  var bundledLocale: String?
  var bundledCopy: [String: String] = [:]
  func copy(_ key: String) -> String {
    if let text = settings.strings[key] { return text }
    // An extension can run before the updated containing app has republished
    // its settings. New labels still use that saved locale's canonical catalog.
    if bundledLocale != settings.locale {
      bundledCopy = (try? LookupAppearance.bundledSettings(locale: settings.locale))?.strings ?? [:]; bundledLocale = settings.locale
    }
    return bundledCopy[key] ?? ""
  }
  var canLookupOnline: Bool {
    guard let state = state else { return false }
    return (try? LookupSharedState.check(state, access: true)) != nil
  }
  var canExplain: Bool { phraseAllowed && canLookupOnline }
  var isPassage: Bool { LookupInput.isPassage(submitted) }

  override func viewDidLoad() {
    super.viewDidLoad()
    LookupAppearance.registerFonts()
    state = try? LookupSharedState.read()
    guard let initial = state?.settings ?? (try? LookupAppearance.bundledSettings()) else {
      extensionContext?.cancelRequest(withError: DictionaryFailure("unsupported")); return
    }
    settings = initial
    buildView(); applyAppearance(); updateControls()
    advanceOwnership()
    observeRetirement()
    loadSelection()
  }
  override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); retireWork() }
  deinit {
    observers.forEach { NotificationCenter.default.removeObserver($0) }
    if watchingDarwin { CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque()) }
  }
  func buildView() {
    view.accessibilityIdentifier = "dictionary-screen"
    done.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold)), for: .normal)
    done.layer.cornerRadius = 22
    done.addTarget(self, action: #selector(finish), for: .touchUpInside)
    done.accessibilityIdentifier = "dictionary-close"
    let header = UIStackView(arrangedSubviews: [UIView(), done]); header.axis = .horizontal; header.alignment = .center
    editor.font = LookupAppearance.font(17); editor.adjustsFontForContentSizeCategory = true
    editor.delegate = self; editor.autocapitalizationType = .none; editor.autocorrectionType = .no
    editor.returnKeyType = .search; editor.isScrollEnabled = true; editor.isEditable = false
    editor.backgroundColor = .clear; editor.accessibilityLabel = copy("placeholder"); editor.accessibilityIdentifier = "dictionary-search-input"
    editor.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 4)
    editorHeight = editor.heightAnchor.constraint(equalToConstant: 52); editorHeight.isActive = true
    placeholder.text = copy("placeholder"); placeholder.font = LookupAppearance.font(17); placeholder.adjustsFontForContentSizeCategory = true
    placeholder.isUserInteractionEnabled = false; placeholder.translatesAutoresizingMaskIntoConstraints = false; editor.addSubview(placeholder)
    NSLayoutConstraint.activate([placeholder.leadingAnchor.constraint(equalTo: editor.leadingAnchor, constant: 12), placeholder.topAnchor.constraint(equalTo: editor.topAnchor, constant: 10), placeholder.trailingAnchor.constraint(lessThanOrEqualTo: editor.trailingAnchor, constant: -8)])
    clear.setImage(UIImage(systemName: "xmark"), for: .normal); clear.accessibilityLabel = copy("clear")
    clear.addTarget(self, action: #selector(clearInput), for: .touchUpInside)
    search.setImage(UIImage(systemName: "magnifyingglass"), for: .normal); search.accessibilityLabel = copy("submit")
    for button in [clear, search] {
      button.setPreferredSymbolConfiguration(UIImage.SymbolConfiguration(pointSize: 20), forImageIn: .normal)
      button.imageView?.contentMode = .scaleAspectFit
    }
    search.accessibilityIdentifier = "dictionary-search-submit"; search.addTarget(self, action: #selector(searchPressed), for: .touchUpInside)
    let query = UIStackView(arrangedSubviews: [editor, clear, search]); query.axis = .horizontal; query.alignment = .center; query.spacing = 4
    query.translatesAutoresizingMaskIntoConstraints = false; input.addSubview(query)
    input.layer.cornerRadius = 14; input.layer.borderWidth = 1
    NSLayoutConstraint.activate([
      query.leadingAnchor.constraint(equalTo: input.leadingAnchor, constant: 6), query.trailingAnchor.constraint(equalTo: input.trailingAnchor, constant: -6),
      query.topAnchor.constraint(equalTo: input.topAnchor, constant: 6), query.bottomAnchor.constraint(equalTo: input.bottomAnchor, constant: -6),
      clear.heightAnchor.constraint(equalToConstant: 44),
      search.widthAnchor.constraint(equalToConstant: 44), search.heightAnchor.constraint(equalToConstant: 44),
      done.widthAnchor.constraint(equalToConstant: 44), done.heightAnchor.constraint(equalToConstant: 44),
    ])
    let clearWidth = clear.widthAnchor.constraint(equalToConstant: 44); clearWidth.priority = .defaultHigh; clearWidth.isActive = true
    dictionary.setTitle(copy("dictionary"), for: .normal); dictionary.addTarget(self, action: #selector(dictionaryPressed), for: .touchUpInside)
    explain.setTitle(copy("explain"), for: .normal); explain.addTarget(self, action: #selector(explainPressed), for: .touchUpInside)
    modes.addArrangedSubview(dictionary); modes.addArrangedSubview(explain)
    modes.spacing = 6; modes.alignment = .fill; modes.distribution = .fillEqually
    for button in [dictionary, explain] {
      button.titleLabel?.font = LookupAppearance.font(14, bold: true); button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.titleLabel?.numberOfLines = 0; button.titleLabel?.lineBreakMode = .byWordWrapping; button.titleLabel?.textAlignment = .center
      button.layer.cornerRadius = 8; button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
      // Allow UIStackView to collapse hidden modes, including at accessibility text sizes.
      let tapHeight = button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
      tapHeight.priority = .defaultHigh; tapHeight.isActive = true
    }
    feedback.font = LookupAppearance.font(13); feedback.adjustsFontForContentSizeCategory = true; feedback.numberOfLines = 0; feedback.isHidden = true
    feedback.lineBreakMode = .byWordWrapping; feedback.setContentCompressionResistancePriority(.required, for: .vertical)
    resultQuery.font = LookupAppearance.font(14, bold: true); resultQuery.adjustsFontForContentSizeCategory = true; resultQuery.numberOfLines = 2; resultQuery.isHidden = true
    sourceScroll.showsHorizontalScrollIndicator = false
    sourceButtons.axis = .horizontal; sourceButtons.translatesAutoresizingMaskIntoConstraints = false
    sourceScroll.addSubview(sourceButtons)
    NSLayoutConstraint.activate([
      sourceButtons.leadingAnchor.constraint(equalTo: sourceScroll.contentLayoutGuide.leadingAnchor), sourceButtons.trailingAnchor.constraint(equalTo: sourceScroll.contentLayoutGuide.trailingAnchor),
      sourceButtons.topAnchor.constraint(equalTo: sourceScroll.contentLayoutGuide.topAnchor), sourceButtons.bottomAnchor.constraint(equalTo: sourceScroll.contentLayoutGuide.bottomAnchor),
      sourceButtons.heightAnchor.constraint(equalTo: sourceScroll.frameLayoutGuide.heightAnchor),
    ])
    sourcesHeight = sourceScroll.heightAnchor.constraint(equalToConstant: sourceTabHeight); sourcesHeight.priority = .defaultHigh; sourcesHeight.isActive = true
    sourceScroll.isHidden = true
    // Keep Close available while the form/results can grow beyond a compact
    // keyboard viewport. Accessibility text must scroll, not be compressed.
    contentScroll.keyboardDismissMode = .interactive; contentScroll.alwaysBounceVertical = true
    contentScroll.accessibilityIdentifier = "dictionary-content-scroll"
    let content = UIStackView(arrangedSubviews: [input, modes, feedback, resultQuery, sourceScroll, body])
    content.axis = .vertical; content.spacing = 12; content.translatesAutoresizingMaskIntoConstraints = false
    contentScroll.addSubview(content)
    let stack = UIStackView(arrangedSubviews: [header, contentScroll]); stack.axis = .vertical; stack.spacing = 8; stack.translatesAutoresizingMaskIntoConstraints = false
    body.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
    bodyMinimum = body.heightAnchor.constraint(greaterThanOrEqualToConstant: 0)
    let fill = content.heightAnchor.constraint(equalTo: contentScroll.frameLayoutGuide.heightAnchor); fill.priority = .defaultLow
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16), stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
      stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8), stack.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8),
      content.leadingAnchor.constraint(equalTo: contentScroll.contentLayoutGuide.leadingAnchor), content.trailingAnchor.constraint(equalTo: contentScroll.contentLayoutGuide.trailingAnchor),
      content.topAnchor.constraint(equalTo: contentScroll.contentLayoutGuide.topAnchor), content.bottomAnchor.constraint(equalTo: contentScroll.contentLayoutGuide.bottomAnchor),
      content.widthAnchor.constraint(equalTo: contentScroll.frameLayoutGuide.widthAnchor), content.heightAnchor.constraint(greaterThanOrEqualTo: contentScroll.frameLayoutGuide.heightAnchor),
      bodyMinimum, fill,
    ])
    updateControlLayout()
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    updateEditorHeight()
    let next = contentScroll.bounds.height
    if abs(next - viewportHeight) > 0.5 {
      viewportHeight = next
      if editor.isFirstResponder { contentScroll.scrollRectToVisible(editor.convert(editor.bounds, to: contentScroll), animated: false) }
    }
  }
  func updateControlLayout() {
    modes.axis = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
    updateEditorHeight()
  }
  func updateEditorHeight() {
    guard editor.bounds.width > 0, let font = editor.font else { return }
    let minimum = max(52, ceil(font.lineHeight + editor.textContainerInset.top + editor.textContainerInset.bottom))
    let fitting = editor.sizeThatFits(CGSize(width: editor.bounds.width, height: .greatestFiniteMagnitude)).height
    let height = min(max(116, minimum), max(minimum, ceil(fitting)))
    if abs(editorHeight.constant - height) > 0.5 { editorHeight.constant = height }
  }
  func applyAppearance() {
    guard settings != nil else { return }
    placeholder.text = copy("placeholder"); editor.accessibilityLabel = copy("placeholder")
    done.accessibilityLabel = copy("done"); dictionary.setTitle(copy("dictionary"), for: .normal); explain.setTitle(copy("explain"), for: .normal)
    search.accessibilityLabel = copy("submit"); clear.accessibilityLabel = copy("clear")
    overrideUserInterfaceStyle = settings.themePreference == "system" ? .unspecified : settings.themePreference == "dark" ? .dark : .light
    view.backgroundColor = LookupAppearance.color(palette.background)
    input.backgroundColor = LookupAppearance.color(palette.card); input.layer.borderColor = LookupAppearance.color(palette.border).cgColor
    view.semanticContentAttribute = settings.locale == "ar-SA" ? .forceRightToLeft : .forceLeftToRight
    editor.textColor = LookupAppearance.color(palette.foreground); placeholder.textColor = LookupAppearance.color(palette.muted)
    done.tintColor = LookupAppearance.color(palette.foreground); done.backgroundColor = LookupAppearance.color(palette.selectedBackground)
    clear.tintColor = LookupAppearance.color(palette.muted)
    search.backgroundColor = LookupAppearance.color(palette.primaryBackground); search.tintColor = LookupAppearance.color(palette.primaryForeground); search.layer.cornerRadius = 10
    feedback.textColor = LookupAppearance.color(palette.secondary); resultQuery.textColor = LookupAppearance.color(palette.foreground)
  }
  override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
    super.traitCollectionDidChange(previousTraitCollection)
    if settings != nil, previousTraitCollection?.userInterfaceStyle != traitCollection.userInterfaceStyle || previousTraitCollection?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
      editor.font = LookupAppearance.font(17)
      sourcesHeight?.constant = sourceTabHeight
      updateControlLayout(); applyAppearance(); updateControls(); refreshSourceButtons()
      if !submitted.isEmpty {
        if mode == "explain" { renderExplanation() } else { showActiveSource(force: true) }
      }
    }
  }
  func updateControls() {
    guard settings != nil else { return }
    let draft = LookupInput.normalized(editor.text)
    let canSubmit = editor.isEditable && !draft.isEmpty
    search.isEnabled = canSubmit
    dictionary.isEnabled = canSubmit
    let explanationAvailable = canExplain
    let active = submitted.isEmpty ? (override ?? "dictionary") : mode
    explain.isHidden = !explanationAvailable
    explain.isEnabled = canSubmit && explanationAvailable
    // Passages are AI-only. For short queries, keep Dictionary as a way back from Explain.
    modes.isHidden = (draft.isEmpty && submitted.isEmpty) || isPassage || (!explanationAvailable && active == "dictionary")
    for (button, name) in [(dictionary, "dictionary"), (explain, "explain")] {
      button.backgroundColor = name == active ? LookupAppearance.color(palette.selectedBackground) : .clear
      button.setTitleColor(LookupAppearance.color(name == active ? palette.foreground : palette.muted), for: .normal)
      button.accessibilityTraits = .button
      if active == name { button.accessibilityTraits.insert(.selected) }
      button.alpha = button.isEnabled ? 1 : 0.45
    }
    search.alpha = search.isEnabled ? 1 : 0.45; clear.isHidden = editor.text.isEmpty; placeholder.isHidden = !editor.text.isEmpty
    resultQuery.text = submitted; resultQuery.isHidden = submitted.isEmpty || draft == submitted
  }
  func textViewDidChange(_ textView: UITextView) {
    updateEditorHeight(); updateControls()
  }
  func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    if text == "\n", textView.markedTextRange == nil { submit(); return false }; return true
  }
  @objc func searchPressed() { submit() }
  @objc func dictionaryPressed() { override = "dictionary"; submit(mode: "dictionary") }
  @objc func explainPressed() {
    guard canExplain else { return }
    override = "explain"; submit(mode: "explain")
  }
  @objc func clearInput() {
    cancelQuery(); editor.text = ""; submitted = ""; override = nil; brief = nil; detail = nil; feedback.isHidden = true
    sourceScroll.isHidden = true; showMessage(nil); textViewDidChange(editor); editor.becomeFirstResponder()
  }
  func loadSelection() {
    let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
    guard let provider = providers.first(where: LookupSelection.canRead) else {
      editor.isEditable = true; feedback.text = copy("selectionUnavailable"); feedback.isHidden = false; updateControls()
      readPhrasePermission(current: current) { _, _ in }; return
    }
    let valid = current
    providerProgress = LookupSelection.load(provider) { [weak self] result in
      guard valid() else { return }
      DispatchQueue.main.async {
        guard let self = self, valid() else { return }
        self.providerProgress = nil; self.editor.isEditable = true
        switch result {
        case .success(let text): self.editor.text = text; self.textViewDidChange(self.editor); self.submit()
        case .failure(let error):
          self.feedback.text = self.copy(dictionaryError(error) == "too-long" ? "tooLong" : "selectionUnavailable")
          self.feedback.isHidden = false; self.updateControls()
          self.readPhrasePermission(current: valid) { _, _ in }
        }
        // Never focus external text automatically, even when it is oversized.
      }
    }
  }
  func advanceOwnership() {
    let live = lifetime.next(), owner = LookupSharedState.ownershipFence()
    current = { live() && owner() }
  }
  func cancelQuery() {
    advanceOwnership(); providerProgress?.cancel(); providerProgress = nil; editor.isEditable = true
    network.cancel(); reader?.retire(); reader = nil
    publisher?.retired(); publisher?.removeFromSuperview(); publisher = nil; rendered = nil
    rows.removeAll(); selected = nil; localPending = false; localUnavailable = false
    remoteCatalog = .idle; localReading = nil; remoteReading = nil
    sourceScroll.isHidden = true
    pendingStage = nil; retryStage = nil; passageFailure = nil
  }
  func submit(mode chosen: String? = nil, text raw: String? = nil) {
    let input: LookupInput
    do { input = try LookupInput.prepare(raw ?? editor.text, mode: chosen ?? override) }
    catch {
      // The search field already prompts for input; empty submit is a no-op.
      guard dictionaryError(error) == "too-long" else { return }
      editor.resignFirstResponder()
      cancelQuery(); submitted = ""; brief = nil; detail = nil; sourceScroll.isHidden = true; showMessage(nil)
      feedback.text = copy("tooLong"); feedback.textColor = LookupAppearance.color(palette.error); feedback.isHidden = false; updateControls(); return
    }
    editor.resignFirstResponder()
    cancelQuery(); state = try? LookupSharedState.read(); if let latest = state?.settings { settings = latest }
    submitted = input.text
    let passage = isPassage
    mode = passage ? "explain" : "dictionary"
    phraseAllowed = false; brief = nil; detail = nil; feedback.isHidden = true
    applyAppearance(); updateControls()
    if passage {
      sourceScroll.isHidden = true
      explainStage("brief")
      return
    }
    let wantsExplanation = input.mode == "explain" && canLookupOnline
    showMessage(copy("lookingUp"), loading: true)
    // Both readers remain independent of AI for short queries. A phrase starts
    // with local lookup; use server dictionaries if explanation is unavailable.
    startDictionary(current: current, remote: !wantsExplanation && canLookupOnline)
    if wantsExplanation { explainStage("brief") }
    else { readPhrasePermission(current: current) { _, _ in } }
  }
  func showMessage(_ message: String?, loading: Bool = false) {
    clearBody()
    guard let message = message else { return }
    bodyMinimum.constant = 160
    let label = UILabel(); label.text = message; label.font = LookupAppearance.font(15); label.adjustsFontForContentSizeCategory = true
    label.textColor = LookupAppearance.color(palette.secondary); label.numberOfLines = 0; label.textAlignment = .center
    label.setContentCompressionResistancePriority(.required, for: .vertical)
    let stack = UIStackView(arrangedSubviews: [label]); stack.axis = .vertical; stack.alignment = .center; stack.spacing = 12
    if loading { let spinner = UIActivityIndicatorView(style: .medium); spinner.color = LookupAppearance.color(palette.foreground); spinner.startAnimating(); stack.insertArrangedSubview(spinner, at: 0) }
    stack.translatesAutoresizingMaskIntoConstraints = false; body.addSubview(stack)
    NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 8), stack.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -8), stack.centerYAnchor.constraint(equalTo: body.centerYAnchor), stack.topAnchor.constraint(greaterThanOrEqualTo: body.topAnchor, constant: 8), stack.bottomAnchor.constraint(lessThanOrEqualTo: body.bottomAnchor, constant: -8)])
  }
  func clearBody() {
    bodyMinimum.constant = 0
    let old = publisher; publisher = nil
    old?.retired(); old?.removeFromSuperview(); body.subviews.forEach { $0.removeFromSuperview() }
  }
  func mountBody(_ content: UIView) {
    bodyMinimum.constant = 160
    content.translatesAutoresizingMaskIntoConstraints = false; body.addSubview(content)
    NSLayoutConstraint.activate([content.leadingAnchor.constraint(equalTo: body.leadingAnchor), content.trailingAnchor.constraint(equalTo: body.trailingAnchor), content.topAnchor.constraint(equalTo: body.topAnchor), content.bottomAnchor.constraint(equalTo: body.bottomAnchor)])
  }
  @objc func finish() {
    guard !finished else { return }; finished = true; retireWork(); editor.text = ""; submitted = ""; brief = nil; detail = nil
    extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
  }
  func retireWork() {
    lifetime.retire(); providerProgress?.cancel(); providerProgress = nil; network.retire(); reader?.retire(); reader = nil
    publisher?.retired(); publisher?.removeFromSuperview(); publisher = nil; editor.resignFirstResponder()
    rows.removeAll(); submitted = ""; editor.text = ""; phraseAllowed = false; brief = nil; detail = nil
    body.subviews.forEach { $0.removeFromSuperview() }; resultQuery.text = nil; feedback.text = nil
  }
  func observeRetirement() {
    observers.append(NotificationCenter.default.addObserver(forName: .NSExtensionHostDidEnterBackground, object: nil, queue: .main) { [weak self] _ in self?.finish() })
    if let name = LookupSharedState.notificationName() {
      watchingDarwin = true
      CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque(), { _, observer, _, _, _ in
        guard let observer = observer else { return }
        let owner = Unmanaged<LookupViewController>.fromOpaque(observer).takeUnretainedValue()
        DispatchQueue.main.async { [weak owner] in
          guard let owner = owner, !owner.finished else { return }
          let previous = owner.state?.generation
          let next = try? LookupSharedState.read()
          owner.state = next
          if let latest = next?.settings { owner.settings = latest; owner.applyAppearance() }
          let sourceRetired = owner.reader.map { (try? $0.lease.check()) == nil } ?? false
          if !owner.current() || next?.generation != previous || sourceRetired || (next != nil && (try? LookupSharedState.check(next!)) == nil) {
            owner.cancelQuery(); owner.editor.text = ""; owner.submitted = ""; owner.phraseAllowed = false; owner.brief = nil; owner.detail = nil
            owner.showMessage(owner.copy("selectionUnavailable"))
          }
          owner.updateControls()
        }
      }, name.rawValue, nil, .deliverImmediately)
    }
  }
}
