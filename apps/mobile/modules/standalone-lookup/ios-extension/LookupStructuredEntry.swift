import UIKit

/// Text rendered by the ordinary (non-compact) DictionaryResults card. Keep the
/// selection rules in sync with dictionaryDisplay.ts and dictionaryTranslations.ts.
/// The extension doesn't run React or resolve structured-entry audio/media.
private struct LookupEntryText {
  struct Line {
    let text: String?
    let translation: String?
    var pattern: String? = nil
    var source: String? = nil
  }
  struct Sense {
    let definition: Line
    var alternatives: [String] = []
    var partOfSpeech: String? = nil
    var grammar: String? = nil
    var domain: String? = nil
    var labels: [String] = []
    var synonyms: [String] = []
    var related: [String] = []
    var examples: [Line] = []
    var note: Line? = nil
    var noteExamples: [Line] = []
    var collocations: [String] = []
  }

  let entry: DictionaryJSON
  private let preferredLanguages: [String]
  private let isEcdict: Bool

  init(_ entry: DictionaryJSON, locale: String) {
    self.entry = entry
    isEcdict = entry["source_id"] as? String == "free_ecdict" || Self.record(entry["metadata"])["source"] as? String == "ecdict"
    let parts = locale.lowercased().split(separator: "-").map(String.init)
    guard locale.range(of: "^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$", options: .regularExpression) != nil,
      let base = parts.first else { preferredLanguages = []; return }
    let region = parts.dropFirst().first { $0.range(of: "^[a-z]{2}$", options: .regularExpression) != nil && $0 != base }
    let explicitScript = parts.first { $0.range(of: "^[a-z]{4}$", options: .regularExpression) != nil }
    let chineseScript = base == "zh" ? ["cn": "hans", "sg": "hans", "tw": "hant", "hk": "hant", "mo": "hant"][region ?? ""] : nil
    preferredLanguages = Self.unique([locale.lowercased(), (explicitScript ?? chineseScript).map { base + "-" + $0 }, base].compactMap { $0 })
  }

  private static let posPrefix = try! NSRegularExpression(pattern: #"^([A-Za-z][A-Za-z-]*)(\.?)\s+(.+?)$"#)
  private static let posLabels = [
    "a": "adjective", "adj": "adjective", "adv": "adverb", "art": "article", "c": "conjunction", "conj": "conjunction",
    "d": "determiner", "e": "exclamation", "i": "preposition", "int": "interjection", "interj": "interjection", "j": "adjective",
    "m": "numeral", "n": "noun", "num": "numeral", "o": "pronoun", "p": "pronoun", "prep": "preposition", "pron": "pronoun",
    "q": "quantifier", "r": "adverb", "t": "article", "u": "interjection", "v": "verb", "vi": "intransitive verb",
    "vt": "transitive verb", "x": "unknown",
  ]
  private func ecdictDefinition(_ text: String?) -> (body: String, pos: String)? {
    guard isEcdict, let text = text, let match = Self.posPrefix.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
      let prefix = Range(match.range(at: 1), in: text), let body = Range(match.range(at: 3), in: text) else { return nil }
    let key = text[prefix].lowercased()
    guard let label = Self.posLabels[key], match.range(at: 2).length > 0 || ["n", "v", "vi", "vt"].contains(key) else { return nil }
    return (String(text[body]), label)
  }

  static func record(_ value: Any?) -> DictionaryJSON { value as? DictionaryJSON ?? [:] }
  static func rows(_ value: Any?) -> [DictionaryJSON] { (value as? [Any] ?? []).map(record) }
  static func string(_ value: Any?) -> String? {
    guard let text = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
    return text
  }
  static func unique(_ items: [String]) -> [String] {
    var seen = Set<String>()
    return items.filter { seen.insert($0).inserted }
  }
  static func strings(_ value: Any?) -> [String] { (value as? [Any] ?? []).compactMap(string) }
  static func labels(_ row: DictionaryJSON) -> [String] { unique(strings(row["labels"]) + strings(row["tags"])) }
  static func relatedText(_ row: DictionaryJSON) -> String? {
    guard let term = string(row["term"]) ?? string(row["word"]) else { return nil }
    return string(row["relation"]).map { $0 + ": " + term } ?? term
  }
  func translations(_ value: Any?) -> [String] {
    let rows = Self.rows(value)
    for locale in preferredLanguages {
      let texts = rows.compactMap { row in
        (row["language"] as? String)?.lowercased() == locale ? Self.string(row["text"]) : nil
      }
      if !texts.isEmpty { return Self.unique(texts) }
    }
    return []
  }
  private func definitions(_ value: Any?, stripPrefix: Bool) -> [(line: Line, labels: [String])] {
    Self.rows(value).compactMap { row in
      guard let raw = Self.string(row["text"]) else { return nil }
      let text = stripPrefix ? ecdictDefinition(raw)?.body ?? raw : raw
      return (Line(text: text, translation: translations(row["translations"]).first), Self.strings(row["labels"]))
    }
  }
  func examples(_ value: Any?) -> [Line] {
    Self.rows(value).compactMap { row in
      let text = Self.string(row["text"]), translation = translations(row["translations"]).first
      guard text != nil || translation != nil else { return nil }
      return Line(text: text, translation: translation,
        pattern: Self.string(row["grammar_pattern"]) ?? Self.string(Self.record(row["metadata"])["grammar_pattern"]),
        source: Self.string(row["source"]))
    }
  }
  var senses: [Sense] {
    let explicit = Self.rows(entry["senses"])
    if !explicit.isEmpty {
      return explicit.map { row in
        let raw = Self.string(row["definition"])
        let prefix = ecdictDefinition(raw ?? Self.string(Self.rows(row["definitions"]).first?["text"]))
        let lines = definitions(row["definitions"], stripPrefix: true).map(\.line)
        let translation = translations(row["translations"]).first ?? lines.lazy.compactMap(\.translation).first
        let primary = raw.map { ecdictDefinition($0)?.body ?? $0 } ?? lines.first?.text ?? translation
        let metadata = Self.record(row["metadata"]), note = Self.record(row["note"])
        let noteText = [note["text"], row["note"], metadata["note"], metadata["usage_note"]].lazy.compactMap(Self.string).first
        let related = Self.rows(row["related_terms"])
        let synonyms = related.filter { Self.string($0["relation"]) == "synonym" }.compactMap { Self.string($0["term"]) ?? Self.string($0["word"]) }
        return Sense(definition: Line(text: primary, translation: translation == primary ? nil : translation),
          alternatives: lines.count > 1 ? Array(lines.compactMap(\.text).filter { $0 != primary }.prefix(4)) : [],
          partOfSpeech: Self.string(row["part_of_speech"]) ?? prefix?.pos,
          grammar: translations(row["grammar_translations"]).first ?? Self.string(row["grammar"]),
          domain: [row["domain"], metadata["domain"], metadata["topic"]].lazy.compactMap(Self.string).first,
          labels: Self.labels(row), synonyms: Self.unique(Self.strings(row["synonyms"]) + synonyms),
          related: related.filter { Self.string($0["relation"]) != "synonym" }.compactMap(Self.relatedText),
          examples: examples(row["examples"]),
          note: noteText.map { Line(text: $0, translation: translations(note["translations"]).first) },
          noteExamples: examples(note["examples"]) + examples(row["note_examples"]),
          collocations: Self.rows(row["collocations"]).compactMap { Self.string($0["phrase"]) })
      }
    }
    let rootExamples = examples(entry["examples"])
    let rootDefinitions = definitions(entry["definitions"], stripPrefix: true)
    if !rootDefinitions.isEmpty {
      return rootDefinitions.map { Sense(definition: $0.line, labels: Self.unique($0.labels + Self.strings(entry["tags"])), examples: rootExamples) }
    }
    let texts = translations(entry["translations"])
    guard !texts.isEmpty else { return [] }
    return [Sense(definition: Line(text: texts.joined(separator: "; "), translation: nil), labels: Self.labels(entry), examples: rootExamples)]
  }
  var pronunciations: [(marker: String?, ipa: String)] {
    let pronunciations = Self.rows(entry["pronunciations"])
    func ipa(_ raw: Any?) -> String? {
      Self.string(Self.string(raw)?.trimmingCharacters(in: CharacterSet(charactersIn: "/")))
    }
    func regional(_ region: String) -> DictionaryJSON? {
      pronunciations.first { ($0["region"] as? String)?.lowercased() == region }
    }
    let ukPronunciation = regional("uk"), usPronunciation = regional("us")
    let uk = ipa(Self.string(entry["pronunciation_uk"]) ?? ukPronunciation?["value"] as? String)
    let us = ipa(Self.string(entry["pronunciation_us"]) ?? usPronunciation?["value"] as? String)
    let primary = ipa(Self.string(entry["pronunciation"]) ?? pronunciations.first?["value"] as? String)
    var groups: [(String?, String)] = []
    if let uk = uk { groups.append(("UK", uk)) }
    if let us = us { groups.append(("US", us)) }
    if let primary = primary, primary != uk, primary != us {
      // Audio-only regions don't get empty buttons in Share, but do affect the
      // label of the independent IPA group in the ordinary card.
      func playable(_ audio: DictionaryJSON) -> Bool {
        Self.string(audio["api_url"]) != nil || Self.string(audio["original_path"])?.hasPrefix("http") == true
      }
      let declaredAudio = [entry["audio_uk"], entry["audio_us"], ukPronunciation?["audio"], usPronunciation?["audio"]]
      let audio = Self.rows(entry["audio"]) + pronunciations.map { Self.record($0["audio"]) }
      let hasRegion = uk != nil || us != nil || declaredAudio.map(Self.record).contains(where: playable) || audio.contains { item in
        guard playable(item) else { return false }
        let identity = [item["label"], item["role"], item["api_url"], item["original_path"]].compactMap(Self.string).joined(separator: " ").lowercased()
        return identity.range(of: #"\b(u\.?s\.?|u\.?k\.?|american|british)\b|en_us|hwd/(ame|bre)|/(ame|bre)/"#, options: .regularExpression) != nil
      }
      groups.append((hasRegion ? "IPA" : nil, primary))
    }
    return groups
  }
  func phrase(_ row: DictionaryJSON) -> Line {
    let lines = definitions(row["definitions"], stripPrefix: false).map(\.line)
    let translation = translations(row["translations"]).first ?? lines.lazy.compactMap(\.translation).first
    let text = Self.string(row["definition"]) ?? lines.first?.text ?? (Self.string(row["phrase"]) == nil ? translation : nil)
    return Line(text: text, translation: translation == text ? nil : translation)
  }
  func hasHeavyDetails(senses: [Sense], extraCount: Int) -> Bool {
    let entryKeys = ["assets", "collocations", "idioms", "links", "phrasal_verbs", "phrases", "related_terms"]
    let entryCount = entryKeys.reduce(extraCount) { $0 + ((entry[$1] as? [Any])?.count ?? 0) }
    let senseCount = senses.reduce(0) { total, sense in
      // Ordinary lookup includes sense collocations in both the sense and the entry detail list.
      total + 1 + sense.examples.count + sense.noteExamples.count + sense.related.count + sense.synonyms.count + 2 * sense.collocations.count
    }
    return entryCount + senseCount > 60
  }
}

/// The same inline groups at any sheet width, without turning Forms into a
/// separate mode or shrinking the text when larger Dynamic Type is enabled.
private final class LookupEntryInlineLabel: UILabel {
  var padding = UIEdgeInsets.zero
  override func drawText(in rect: CGRect) { super.drawText(in: rect.inset(by: padding)) }
  override func sizeThatFits(_ size: CGSize) -> CGSize {
    let text = super.sizeThatFits(CGSize(width: max(1, size.width - padding.left - padding.right), height: size.height))
    return CGSize(width: ceil(text.width + padding.left + padding.right), height: ceil(text.height + padding.top + padding.bottom))
  }
}

private final class LookupEntryFlow: UIView {
  private let labels: [LookupEntryInlineLabel]
  private let gap: CGFloat
  private var height: CGFloat = 0

  init(_ labels: [LookupEntryInlineLabel], gap: CGFloat) {
    self.labels = labels; self.gap = gap
    super.init(frame: .zero)
    for label in labels { addSubview(label) }
    setContentCompressionResistancePriority(.required, for: .vertical)
  }
  required init?(coder: NSCoder) { return nil }
  override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: height) }
  override func layoutSubviews() {
    super.layoutSubviews()
    let width = bounds.width
    guard width > 0 else { return }
    let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
    var line: [(LookupEntryInlineLabel, CGSize)] = []
    var y: CGFloat = 0, used: CGFloat = 0, lineHeight: CGFloat = 0
    func placeLine() {
      var x: CGFloat = 0
      for (label, size) in line {
        label.frame = CGRect(x: rtl ? width - x - size.width : x, y: y + (lineHeight - size.height) / 2,
          width: size.width, height: size.height)
        x += size.width + gap
      }
    }
    for label in labels {
      let fitting = label.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
      let size = CGSize(width: min(width, fitting.width), height: fitting.height)
      if !line.isEmpty, used + gap + size.width > width {
        placeLine(); y += lineHeight + 4; line.removeAll(keepingCapacity: true); used = 0; lineHeight = 0
      }
      used += (line.isEmpty ? 0 : gap) + size.width
      line.append((label, size)); lineHeight = max(lineHeight, size.height)
    }
    placeLine()
    if height != y + lineHeight { height = y + lineHeight; invalidateIntrinsicContentSize() }
  }
}

extension LookupViewController {
  func structuredEntry(_ entry: DictionaryJSON) -> UIView {
    typealias Text = LookupEntryText
    let display = Text(entry, locale: settings.explanationLocale)
    let senses = display.senses
    let locale = Locale(identifier: settings.locale)
    let formatter = NumberFormatter(); formatter.locale = locale; formatter.numberStyle = .decimal
    let keys = ["forms", "translate", "showMoreCount", "showFewerExamples", "remaining", "listCount", "extraExamples",
      "frequency", "note", "phrases", "idioms", "collocations", "relatedTerms", "senseCollocations", "showDetails"]
    let strings = Dictionary(uniqueKeysWithValues: keys.map { ($0, self.copy($0)) })
    func copy(_ key: String) -> String { strings[key] ?? "" }
    func number(_ value: Int) -> String { formatter.string(from: NSNumber(value: value)) ?? String(value) }
    func counted(_ key: String, _ count: Int) -> String { copy(key).replacingOccurrences(of: "{{formattedCount}}", with: number(count)) }

    let foreground = LookupAppearance.color(palette.foreground)
    let secondary = LookupAppearance.color(palette.secondary)
    let muted = LookupAppearance.color(palette.muted)
    let border = LookupAppearance.color(palette.border)
    let primary = LookupAppearance.color(palette.primaryBackground)
    let raised = LookupAppearance.color(palette.raised ?? palette.card)
    // Match the non-compact reader card's default text size, retaining Dynamic Type.
    let bodyFont = LookupAppearance.font(14)
    let headwordFont = LookupAppearance.font(14, bold: true, textStyle: .headline)
    let smallFont = LookupAppearance.font(14, textStyle: .subheadline)
    let captionFont = LookupAppearance.font(11, textStyle: .caption1)
    let boldCaption = LookupAppearance.font(11, bold: true, textStyle: .caption1)
    let italicFont = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .italicSystemFont(ofSize: 14))
    let formFont = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont(name: "Georgia-Italic", size: 14) ?? .italicSystemFont(ofSize: 14))
    let monoFont = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .monospacedSystemFont(ofSize: 14, weight: .regular))
    let grammarFont = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .monospacedSystemFont(ofSize: 12, weight: .regular))
    let senseIndent = ceil(max(21, boldCaption.lineHeight + 6))

    func column(_ spacing: CGFloat, padding: NSDirectionalEdgeInsets = .zero) -> UIStackView {
      let stack = UIStackView(); stack.axis = .vertical; stack.spacing = spacing
      if padding != .zero {
        stack.isLayoutMarginsRelativeArrangement = true; stack.insetsLayoutMarginsFromSafeArea = false
        stack.directionalLayoutMargins = padding
      }
      return stack
    }
    func label(_ text: String, font: UIFont, color: UIColor) -> LookupEntryInlineLabel {
      let label = LookupEntryInlineLabel(); label.text = text; label.font = font; label.textColor = color
      label.numberOfLines = 0; label.lineBreakMode = .byWordWrapping
      label.setContentCompressionResistancePriority(.required, for: .vertical)
      return label
    }
    func chip(_ text: String, color: UIColor = secondary, background: UIColor = raised, inset: CGFloat = 6) -> LookupEntryInlineLabel {
      let pill = label(text.replacingOccurrences(of: "_", with: " "), font: captionFont, color: color)
      pill.padding = UIEdgeInsets(top: 2, left: inset, bottom: 2, right: inset)
      pill.backgroundColor = background; pill.layer.cornerRadius = 4; pill.clipsToBounds = true
      return pill
    }
    func lineText(_ value: String, font: UIFont, color: UIColor) -> UITextView {
      let text = UITextView(); text.text = value; text.font = font; text.textColor = color
      text.backgroundColor = .clear; text.isEditable = false; text.isSelectable = true; text.isScrollEnabled = false
      text.dataDetectorTypes = []; text.textContainerInset = .zero; text.textContainer.lineFragmentPadding = 0
      text.setContentCompressionResistancePriority(.required, for: .vertical)
      return text
    }
    func line(_ color: UIColor, width: CGFloat? = nil) -> UIView {
      let view = UIView(); view.backgroundColor = color
      if let width = width { view.widthAnchor.constraint(equalToConstant: width).isActive = true }
      else { view.heightAnchor.constraint(equalToConstant: 1).isActive = true }
      return view
    }
    func button(_ title: String, color: UIColor, font: UIFont = captionFont, centered: Bool = false) -> UIButton {
      var config = UIButton.Configuration.plain()
      config.title = title; config.titleLineBreakMode = .byWordWrapping; config.contentInsets = .zero
      config.baseForegroundColor = color
      config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
        var styled = attributes; styled.font = font; return styled
      }
      let button = UIButton(configuration: config); button.contentHorizontalAlignment = centered ? .center : .leading
      button.setContentCompressionResistancePriority(.required, for: .vertical)
      return button
    }
    func translation(_ text: String) -> UIButton {
      let title = copy("translate")
      let control = button(title, color: muted)
      control.addAction(UIAction { [weak control] _ in
        guard let control = control else { return }
        control.isSelected.toggle()
        control.configuration?.title = control.isSelected ? text : title
      }, for: .touchUpInside)
      return control
    }
    func addLine(_ text: Text.Line, to stack: UIStackView, font: UIFont = bodyFont, color: UIColor = foreground) {
      if let pattern = text.pattern { stack.addArrangedSubview(label(pattern, font: grammarFont, color: muted)) }
      if let content = text.text { stack.addArrangedSubview(lineText(content, font: font, color: color)) }
      if let translated = text.translation { stack.addArrangedSubview(translation(translated)) }
    }
    func exampleRow(_ text: Text.Line, rule: Bool = true) -> UIView {
      let content = column(4)
      addLine(text, to: content, font: italicFont)
      guard rule else {
        if let source = text.source { content.insertArrangedSubview(label(source, font: captionFont, color: muted), at: 0) }
        return content
      }
      let row = UIStackView(arrangedSubviews: [line(border, width: 2), content]); row.spacing = 12
      return row
    }
    func fold(_ title: String, expandedTitle: String, controlLast: Bool = false, chevron: Bool = false, content: @escaping () -> UIView) -> UIView {
      let group = column(8)
      let toggle = button(title, color: chevron ? foreground : muted, font: chevron ? smallFont : captionFont)
      if chevron {
        toggle.configuration?.image = UIImage(systemName: "chevron.forward")
        toggle.configuration?.imagePlacement = .trailing
        toggle.configuration?.imagePadding = 8
        toggle.configuration?.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 12)
        toggle.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      }
      group.addArrangedSubview(toggle)
      toggle.addAction(UIAction { [weak group, weak toggle] _ in
        guard let group = group, let toggle = toggle else { return }
        if let expanded = group.arrangedSubviews.first(where: { $0 !== toggle }) { expanded.removeFromSuperview() }
        else { group.insertArrangedSubview(content(), at: controlLast ? 0 : 1) }
        toggle.isSelected.toggle()
        toggle.configuration?.title = toggle.isSelected ? expandedTitle : title
        if chevron { toggle.configuration?.image = UIImage(systemName: toggle.isSelected ? "chevron.down" : "chevron.forward") }
      }, for: .touchUpInside)
      return group
    }
    func paged(_ total: Int, initial: Int, batch: Int, spacing: CGFloat, row: @escaping (Int) -> UIView) -> UIStackView {
      let group = column(spacing)
      var displayed = min(total, initial)
      for index in 0..<displayed { group.addArrangedSubview(row(index)) }
      guard displayed < total else { return group }
      func title() -> String { counted("showMoreCount", min(batch, total - displayed)) + "  " + counted("remaining", total - displayed) }
      let more = button(title(), color: primary, centered: true)
      more.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
      group.addArrangedSubview(more)
      more.addAction(UIAction { [weak group, weak more] _ in
        guard let group = group, let more = more else { return }
        let next = min(total, displayed + batch)
        for index in displayed..<next { group.insertArrangedSubview(row(index), at: group.arrangedSubviews.count - 1) }
        displayed = next
        if displayed == total { more.removeFromSuperview() }
        else { more.configuration?.title = title() }
      }, for: .touchUpInside)
      return group
    }
    func indented(_ content: UIView) -> UIView {
      let inset = column(0, padding: NSDirectionalEdgeInsets(top: 0, leading: senseIndent + 8, bottom: 0, trailing: 0))
      inset.addArrangedSubview(content)
      return inset
    }
    func senseRow(_ index: Int) -> UIView {
      let sense = senses[index]
      let section = column(8), meaning = column(2)
      let badge = label(number(index + 1), font: boldCaption, color: primary)
      badge.textAlignment = .center; badge.numberOfLines = 1
      badge.backgroundColor = primary.withAlphaComponent(primary.cgColor.alpha * 0.2)
      let diameter = max(senseIndent, badge.sizeThatFits(CGSize(width: 1000, height: 1000)).width + 8)
      badge.layer.cornerRadius = diameter / 2; badge.clipsToBounds = true
      badge.widthAnchor.constraint(equalToConstant: diameter).isActive = true
      badge.heightAnchor.constraint(equalToConstant: diameter).isActive = true
      if let part = sense.partOfSpeech ?? sense.grammar { meaning.addArrangedSubview(label(part, font: captionFont, color: secondary)) }
      if let domain = sense.domain { meaning.addArrangedSubview(label(domain, font: captionFont, color: muted)) }
      addLine(sense.definition, to: meaning)
      if !sense.labels.isEmpty { meaning.addArrangedSubview(LookupEntryFlow(sense.labels.map { chip($0) }, gap: 6)) }
      for other in sense.alternatives { meaning.addArrangedSubview(lineText(other, font: smallFont, color: secondary)) }
      if !sense.synonyms.isEmpty { meaning.addArrangedSubview(LookupEntryFlow(sense.synonyms.map { chip($0) }, gap: 6)) }
      if !sense.related.isEmpty { meaning.addArrangedSubview(LookupEntryFlow(sense.related.prefix(18).map { chip($0) }, gap: 6)) }
      let row = UIStackView(arrangedSubviews: [badge, meaning]); row.alignment = .top; row.spacing = 8
      section.addArrangedSubview(row)
      let preview = 2
      if !sense.examples.isEmpty {
        let examples = column(8)
        for example in sense.examples.prefix(preview) { examples.addArrangedSubview(exampleRow(example)) }
        if sense.examples.count > preview {
          examples.addArrangedSubview(fold(counted("showMoreCount", sense.examples.count - preview), expandedTitle: copy("showFewerExamples"), controlLast: true) {
            let extra = column(8)
            for example in sense.examples.dropFirst(preview) { extra.addArrangedSubview(exampleRow(example)) }
            return extra
          })
        }
        section.addArrangedSubview(indented(examples))
      }
      if let note = sense.note {
        let inset = NSDirectionalEdgeInsets(top: 12, leading: 12, bottom: 12, trailing: 12)
        let notes = column(4, padding: inset); notes.backgroundColor = raised; notes.layer.cornerRadius = 4
        notes.addArrangedSubview(label(copy("note").uppercased(with: locale), font: captionFont, color: muted))
        addLine(note, to: notes, font: smallFont, color: secondary)
        for example in sense.noteExamples { notes.addArrangedSubview(exampleRow(example)) }
        section.addArrangedSubview(indented(notes))
      }
      if !sense.collocations.isEmpty {
        let inset = NSDirectionalEdgeInsets(top: 12, leading: 12, bottom: 12, trailing: 12)
        let related = column(8, padding: inset); related.backgroundColor = raised; related.layer.cornerRadius = 4
        related.addArrangedSubview(label(copy("senseCollocations").uppercased(with: locale), font: captionFont, color: muted))
        related.addArrangedSubview(LookupEntryFlow(sense.collocations.prefix(8).map {
          chip($0, color: primary, background: primary.withAlphaComponent(primary.cgColor.alpha * 0.2))
        }, gap: 8))
        section.addArrangedSubview(indented(related))
      }
      return section
    }

    let header = column(7, padding: NSDirectionalEdgeInsets(top: 11, leading: 14, bottom: 11, trailing: 14))
    header.backgroundColor = raised
    let headword = label(Text.string(entry["headword"]) ?? Text.string(entry["word"]) ?? submitted, font: headwordFont, color: foreground)
    headword.accessibilityTraits.insert(.header)
    var heading = [headword]
    if let number = Text.string(entry["homnum"]) ?? (entry["homnum"] as? Int).map(String.init), number != "0" {
      heading.append(label("#" + number, font: captionFont, color: muted))
    }
    if let value = entry["frequency"] as? Int, value != 0 {
      heading.append(label(copy("frequency").replacingOccurrences(of: "{{level}}", with: number(value)), font: captionFont, color: muted))
    }
    if let part = Text.string(entry["part_of_speech"]) ?? senses.lazy.compactMap(\.partOfSpeech).first {
      let info = LookupAppearance.color(palette.infoBackground ?? palette.primaryBackground)
      heading.append(chip(part, color: info, background: info.withAlphaComponent(info.cgColor.alpha * 0.15), inset: 8))
    }
    heading += Text.labels(entry).map { chip($0) }
    header.addArrangedSubview(LookupEntryFlow(heading, gap: 8))
    let groups = display.pronunciations.map { group in
      let content = NSMutableAttributedString(string: "")
      if let marker = group.marker { content.append(NSAttributedString(string: marker + "  ", attributes: [.font: boldCaption, .foregroundColor: muted])) }
      content.append(NSAttributedString(string: "/\(group.ipa)/", attributes: [.font: monoFont, .foregroundColor: secondary]))
      let item = label("", font: monoFont, color: secondary); item.attributedText = content
      return item
    }
    if !groups.isEmpty { header.addArrangedSubview(LookupEntryFlow(groups, gap: 12)) }
    if let legacy = Text.string(entry["inflections"]) {
      header.addArrangedSubview(label(legacy, font: formFont, color: muted))
    } else {
      let rawForms = entry["inflections"] as? [Any] ?? entry["forms"] as? [Any] ?? []
      let forms: [LookupEntryInlineLabel] = rawForms.compactMap { value in
        let row = Text.record(value)
        guard let form = Text.string(row["form"]) ?? Text.string(value) else { return nil }
        let content = NSMutableAttributedString(string: form, attributes: [.font: formFont, .foregroundColor: secondary])
        let tags = Text.unique(Text.strings(row["tags"])).map { $0.replacingOccurrences(of: "_", with: " ") }
        let formLabel = Text.string(row["label"]).map { "  (\($0))" } ?? ""
        let tagLabel = tags.isEmpty ? "" : "  [\(tags.joined(separator: ", "))]"
        content.append(NSAttributedString(string: formLabel + tagLabel, attributes: [.font: captionFont, .foregroundColor: secondary]))
        let item = label("", font: formFont, color: secondary); item.attributedText = content
        return item
      }
      if !forms.isEmpty {
        let title = label(copy("forms").uppercased(with: locale), font: boldCaption, color: muted)
        header.addArrangedSubview(LookupEntryFlow([title] + forms, gap: 8))
      }
    }

    let body = column(14, padding: NSDirectionalEdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14))
    if !senses.isEmpty { body.addArrangedSubview(paged(senses.count, initial: 5, batch: 3, spacing: 4, row: senseRow)) }
    // Supplemental sections stay below the numbered senses. They never supply
    // a global Translate for entry glosses, or expand a long result on arrival.
    let phraseKeys = ["phrases", "idioms"]
    let collocations = (Text.rows(entry["collocations"]) + Text.rows(entry["senses"]).flatMap { Text.rows($0["collocations"]) })
      .filter { Text.string($0["phrase"]) != nil }
    let related = Text.rows(entry["related_terms"]).lazy.compactMap(Text.relatedText).prefix(18)
    let prose = ["etymology", "encyclopedia"].map { Text.record(entry[$0]) }.filter { Text.string($0["text"]) != nil }
    let extras = display.examples((entry["extra_examples"] as? [Any]) ?? (entry["examples"] as? [Any]))
    func details() -> UIView {
      let list = column(16)
      for key in phraseKeys {
        let rows = Text.rows(entry[key]); guard !rows.isEmpty else { continue }
        let section = column(8); section.addArrangedSubview(line(border))
        section.addArrangedSubview(label(copy(key).uppercased(with: locale), font: captionFont, color: muted))
        for row in rows.prefix(12) {
          let item = column(4, padding: NSDirectionalEdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
          item.backgroundColor = raised; item.layer.cornerRadius = 4
          if let phrase = Text.string(row["phrase"]) ?? Text.string(row["text"]) {
            item.addArrangedSubview(label(phrase, font: headwordFont, color: primary))
          }
          addLine(display.phrase(row), to: item)
          for example in display.examples(row["examples"]).prefix(3) { item.addArrangedSubview(exampleRow(example)) }
          if !item.arrangedSubviews.isEmpty { section.addArrangedSubview(item) }
        }
        list.addArrangedSubview(section)
      }
      if !related.isEmpty {
        let section = column(8); section.addArrangedSubview(line(border))
        section.addArrangedSubview(label(copy("relatedTerms").uppercased(with: locale), font: captionFont, color: muted))
        section.addArrangedSubview(LookupEntryFlow(related.map { chip($0) }, gap: 6))
        list.addArrangedSubview(section)
      }
      for value in prose {
        let section = column(4)
        addLine(Text.Line(text: Text.string(value["text"]), translation: display.translations(value["translations"]).first),
          to: section, font: smallFont, color: secondary)
        list.addArrangedSubview(section)
      }
      if !collocations.isEmpty {
        let title = copy("collocations").uppercased(with: locale) + "  " + counted("listCount", collocations.count)
        let section = column(8); section.addArrangedSubview(line(border))
        section.addArrangedSubview(label(title, font: captionFont, color: muted))
        section.addArrangedSubview(paged(collocations.count, initial: 10, batch: 10, spacing: 6) { index in
          let collocation = collocations[index]
          let pattern = Text.string(collocation["phrase"]) ?? ""
          let examples = display.examples(collocation["examples"])
          let row = column(4)
          row.addArrangedSubview(line(border))
          if examples.isEmpty { row.addArrangedSubview(label(pattern, font: smallFont, color: foreground)) }
          else {
            row.addArrangedSubview(fold(pattern, expandedTitle: pattern, chevron: true) {
              let items = column(8)
              for example in examples { items.addArrangedSubview(exampleRow(example, rule: false)) }
              return items
            })
          }
          if let text = display.phrase(collocation).translation { row.addArrangedSubview(translation(text)) }
          return row
        })
        list.addArrangedSubview(section)
      }
      if !extras.isEmpty {
        let title = copy("extraExamples").uppercased(with: locale) + "  " + counted("listCount", extras.count)
        let section = column(8); section.addArrangedSubview(line(border))
        section.addArrangedSubview(fold("+  " + title, expandedTitle: "−  " + title) {
          paged(extras.count, initial: 10, batch: 10, spacing: 8) { exampleRow(extras[$0], rule: false) }
        })
        list.addArrangedSubview(section)
      }
      return list
    }
    if !related.isEmpty || !collocations.isEmpty || !extras.isEmpty || !prose.isEmpty || phraseKeys.contains(where: { !Text.rows(entry[$0]).isEmpty }) {
      if display.hasHeavyDetails(senses: senses, extraCount: extras.count) {
        let more = button(copy("showDetails"), color: primary, centered: true)
        more.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        body.addArrangedSubview(more)
        more.addAction(UIAction { [weak body, weak more] _ in
          guard let body = body, let more = more else { return }
          more.removeFromSuperview(); body.addArrangedSubview(details())
        }, for: .touchUpInside)
      } else {
        body.addArrangedSubview(details())
      }
    }

    let card = column(0)
    card.backgroundColor = LookupAppearance.color(palette.card)
    card.layer.borderColor = border.cgColor; card.layer.borderWidth = 1; card.layer.cornerRadius = 8; card.clipsToBounds = true
    card.addArrangedSubview(header); card.addArrangedSubview(line(border)); card.addArrangedSubview(body)
    let result = UIView()
    card.translatesAutoresizingMaskIntoConstraints = false; result.addSubview(card)
    NSLayoutConstraint.activate([
      card.leadingAnchor.constraint(equalTo: result.leadingAnchor), card.trailingAnchor.constraint(equalTo: result.trailingAnchor),
      card.topAnchor.constraint(equalTo: result.topAnchor),
      // A short card must not stretch to fill the result area's minimum height.
      card.bottomAnchor.constraint(lessThanOrEqualTo: result.bottomAnchor, constant: -12),
    ])
    return result
  }
}
