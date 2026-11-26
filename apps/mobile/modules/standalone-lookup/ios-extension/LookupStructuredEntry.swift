import UIKit

extension LookupViewController {
  /// Match the in-app entry card without loading React or changing the Share sheet.
  func structuredEntry(_ entry: DictionaryJSON) -> UIView {
    let foreground = LookupAppearance.color(palette.foreground)
    let secondary = LookupAppearance.color(palette.secondary)
    let border = LookupAppearance.color(palette.border)
    let primary = LookupAppearance.color(palette.primaryBackground)
    let bodyFont = LookupAppearance.font(16)
    let smallFont = LookupAppearance.font(14, textStyle: .subheadline)
    let captionFont = LookupAppearance.font(12, textStyle: .caption1)
    let exampleFont = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .italicSystemFont(ofSize: 14))
    let language = settings.explanationLocale.split(separator: "-").first?.lowercased() ?? "en"

    func records(_ value: Any?) -> [DictionaryJSON] { value as? [DictionaryJSON] ?? [] }
    func string(_ value: Any?) -> String? {
      guard let text = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
      return text
    }
    func column(_ spacing: CGFloat, padding: NSDirectionalEdgeInsets? = nil) -> UIStackView {
      let stack = UIStackView()
      stack.axis = .vertical
      stack.spacing = spacing
      if let padding = padding {
        stack.isLayoutMarginsRelativeArrangement = true
        stack.insetsLayoutMarginsFromSafeArea = false
        stack.directionalLayoutMargins = padding
      }
      return stack
    }
    func label(_ value: String, font: UIFont, color: UIColor) -> UILabel {
      let label = UILabel()
      label.text = value
      label.font = font
      label.textColor = color
      label.numberOfLines = 0
      label.adjustsFontForContentSizeCategory = true
      label.setContentCompressionResistancePriority(.required, for: .vertical)
      return label
    }
    func disclosure(_ title: String, content: @escaping () -> UIView) -> UIView {
      let group = column(4)
      var appearance = UIButton.Configuration.plain()
      appearance.title = title
      appearance.titleLineBreakMode = .byWordWrapping
      appearance.image = UIImage(systemName: "chevron.down")
      appearance.imagePlacement = .trailing
      appearance.imagePadding = 6
      appearance.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 10, weight: .semibold)
      appearance.baseForegroundColor = secondary
      appearance.contentInsets = .zero
      appearance.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
        var styled = attributes; styled.font = captionFont; return styled
      }
      let button = UIButton(configuration: appearance)
      button.contentHorizontalAlignment = .leading
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      group.addArrangedSubview(button)
      button.addAction(UIAction { [weak group, weak button] _ in
        guard let group = group, let button = button else { return }
        // Mount expanded content only when requested; hidden arranged rows with
        // required text heights cannot be collapsed reliably by UIStackView.
        if let detail = group.arrangedSubviews.dropFirst().first {
          detail.removeFromSuperview()
          button.isSelected = false
        } else {
          group.addArrangedSubview(content())
          button.isSelected = true
        }
        button.configuration?.image = UIImage(systemName: button.isSelected ? "chevron.up" : "chevron.down")
      }, for: .touchUpInside)
      return group
    }
    func append(_ value: Any?, to output: NSMutableAttributedString, font: UIFont? = nil, color: UIColor? = nil, indent: CGFloat = 0) {
      guard let text = string(value) else { return }
      let paragraph = NSMutableParagraphStyle()
      paragraph.paragraphSpacing = 4
      paragraph.lineSpacing = 2
      paragraph.firstLineHeadIndent = indent
      paragraph.headIndent = indent
      output.append(NSAttributedString(string: text + "\n", attributes: [
        .font: font ?? bodyFont, .foregroundColor: color ?? foreground, .paragraphStyle: paragraph,
      ]))
    }
    func translations(_ value: Any?) -> [String] {
      records(value).compactMap { item in
        if let locale = item["language"] as? String, !locale.lowercased().hasPrefix(language) { return nil }
        return string(item["text"])
      }
    }
    func appendTranslations(_ value: Any?, to output: NSMutableAttributedString, indent: CGFloat = 0) {
      for text in translations(value) { append(text, to: output, font: smallFont, color: secondary, indent: indent) }
    }
    func appendDefinition(_ definition: DictionaryJSON, to output: NSMutableAttributedString) {
      append(definition["text"], to: output)
      appendTranslations(definition["translations"], to: output)
    }
    func appendExamples(_ value: Any?, to output: NSMutableAttributedString) {
      for example in records(value) {
        append(example["text"], to: output, font: exampleFont, indent: 10)
        appendTranslations(example["translations"], to: output, indent: 10)
      }
    }
    func appendSense(_ sense: DictionaryJSON, to output: NSMutableAttributedString, includeExamples: Bool = true) {
      let grammar = [string(sense["part_of_speech"]), string(sense["grammar"])].compactMap { $0 }.joined(separator: " · ")
      append(grammar, to: output, font: captionFont, color: secondary)
      for definition in records(sense["definitions"]) { appendDefinition(definition, to: output) }
      appendTranslations(sense["translations"], to: output)
      if includeExamples { appendExamples(sense["examples"], to: output) }
      if let note = sense["note"] as? DictionaryJSON { append(note["text"], to: output, font: smallFont, color: secondary) }
    }
    func selectableText(_ content: NSMutableAttributedString) -> UITextView {
      // Use plain, selectable text with no data detectors. Optional sections
      // are built lazily without capturing the Share controller.
      let text = UITextView()
      text.backgroundColor = .clear
      text.isEditable = false
      text.isSelectable = true
      text.isScrollEnabled = false
      text.dataDetectorTypes = []
      text.textContainerInset = .zero
      text.textContainer.lineFragmentPadding = 0
      text.attributedText = content.attributedSubstring(from: NSRange(location: 0, length: content.length - 1))
      text.setContentCompressionResistancePriority(.required, for: .vertical)
      return text
    }
    func examples(_ value: Any?) -> [DictionaryJSON] {
      records(value).filter { string($0["text"]) != nil || !translations($0["translations"]).isEmpty }
    }
    func exampleRow(_ example: DictionaryJSON) -> UIView {
      let content = NSMutableAttributedString(string: "")
      append(example["text"], to: content, font: exampleFont)
      appendTranslations(example["translations"], to: content)
      let rule = UIView()
      rule.backgroundColor = border
      rule.widthAnchor.constraint(equalToConstant: 2).isActive = true
      let row = UIStackView(arrangedSubviews: [rule, selectableText(content)])
      row.spacing = 10
      return row
    }
    let moreExamplesTitle = copy("extraExamples")
    func addExamples(_ items: [DictionaryJSON], to section: UIStackView) {
      let previewCount = 2
      for example in items.prefix(previewCount) { section.addArrangedSubview(exampleRow(example)) }
      if items.count > previewCount {
        let extra = items.dropFirst(previewCount)
        section.addArrangedSubview(disclosure(moreExamplesTitle) {
          let list = column(8)
          for example in extra { list.addArrangedSubview(exampleRow(example)) }
          return list
        })
      }
    }

    let senses = records(entry["senses"])
    let header = column(4, padding: NSDirectionalEdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
    header.backgroundColor = LookupAppearance.color(palette.raised ?? palette.card)
    let title = UIStackView()
    let largeText = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
    title.axis = largeText ? .vertical : .horizontal
    title.alignment = largeText ? .leading : .center
    title.spacing = 8
    let name = label(string(entry["headword"]) ?? submitted, font: LookupAppearance.font(16, bold: true, textStyle: .headline), color: foreground)
    name.accessibilityTraits.insert(.header)
    title.addArrangedSubview(name)
    if largeText { name.widthAnchor.constraint(lessThanOrEqualTo: title.widthAnchor).isActive = true }
    if let part = string(entry["part_of_speech"]) ?? senses.lazy.compactMap({ string($0["part_of_speech"]) }).first {
      let info = LookupAppearance.color(palette.infoBackground ?? palette.primaryBackground)
      let chip = column(0, padding: NSDirectionalEdgeInsets(top: 2, leading: 6, bottom: 2, trailing: 6))
      chip.backgroundColor = info.withAlphaComponent(info.cgColor.alpha * 0.15)
      chip.layer.cornerRadius = 4
      let partLabel = label(part, font: captionFont, color: info)
      partLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
      chip.addArrangedSubview(partLabel)
      title.addArrangedSubview(chip)
      if largeText { chip.widthAnchor.constraint(lessThanOrEqualTo: title.widthAnchor).isActive = true }
    }
    if !largeText { title.addArrangedSubview(UIView()) }
    header.addArrangedSubview(title)

    let accentMarkers = ["received-pronunciation": "UK", "general-american": "US", "general-australian": "AU",
                         "uk": "UK", "us": "US", "au": "AU"]
    let pronunciations = records(entry["pronunciations"]).compactMap { item -> String? in
      guard let raw = string(item["value"]),
        let value = string(raw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))) else { return nil }
      if let region = string(item["region"]) {
        let marker = accentMarkers[region.lowercased()] ?? region.replacingOccurrences(of: "-", with: " ").capitalized
        return "\(marker)\u{00a0}/\(value)/"
      }
      return "/\(value)/"
    }
    if !pronunciations.isEmpty {
      header.addArrangedSubview(label(pronunciations.joined(separator: " · "), font: smallFont, color: secondary))
    }
    let forms = records(entry["forms"]).compactMap { item -> String? in
      let form = string(item["form"]), label = string(item["label"])
      if let form = form, let label = label { return "\(form) (\(label))" }
      return form ?? label
    }
    if forms.count > 2 {
      header.addArrangedSubview(disclosure(copy("forms")) {
        label(forms.joined(separator: "\n"), font: smallFont, color: secondary)
      })
    } else if !forms.isEmpty {
      header.addArrangedSubview(label(forms.joined(separator: " · "), font: smallFont, color: secondary))
    }

    typealias Meaning = (text: NSMutableAttributedString, examples: [DictionaryJSON])
    var meanings = senses.compactMap { sense -> Meaning? in
      let content = NSMutableAttributedString(string: "")
      let items = examples(sense["examples"])
      appendSense(sense, to: content, includeExamples: false)
      return content.length > 0 || !items.isEmpty ? (content, items) : nil
    }
    // As in the in-app card, entry-level definitions are the fallback for entries without senses.
    if meanings.isEmpty {
      meanings = records(entry["definitions"]).compactMap { definition -> Meaning? in
        let content = NSMutableAttributedString(string: "")
        appendDefinition(definition, to: content)
        return content.length > 0 ? (content, []) : nil
      }
    }
    let supplemental = NSMutableAttributedString(string: "")
    var entryTranslations = translations(entry["translations"])
    var entryExamples = examples(entry["examples"])
    if meanings.isEmpty, !entryTranslations.isEmpty {
      // When translations are the only definitions, keep them visible.
      let content = NSMutableAttributedString(string: "")
      for translation in entryTranslations { append(translation, to: content) }
      meanings = [(content, entryExamples)]
      entryTranslations = []; entryExamples = []
    }
    for key in ["phrases", "idioms", "collocations"] {
      for phrase in records(entry[key]) {
        append(phrase["phrase"] ?? phrase["text"], to: supplemental, font: LookupAppearance.font(16, bold: true))
        for definition in records(phrase["definitions"]) { appendDefinition(definition, to: supplemental) }
        for sense in records(phrase["senses"]) { appendSense(sense, to: supplemental) }
        appendTranslations(phrase["translations"], to: supplemental)
        appendExamples(phrase["examples"], to: supplemental)
      }
    }
    for key in ["etymology", "encyclopedia"] {
      if let section = entry[key] as? DictionaryJSON {
        append(section["text"], to: supplemental)
        appendTranslations(section["translations"], to: supplemental)
      }
    }

    let card = column(0)
    card.backgroundColor = LookupAppearance.color(palette.card)
    card.layer.borderColor = border.cgColor
    card.layer.borderWidth = 1
    card.layer.cornerRadius = 8
    card.clipsToBounds = true
    card.addArrangedSubview(header)
    if !meanings.isEmpty || supplemental.length > 0 || !entryTranslations.isEmpty || !entryExamples.isEmpty {
      let divider = UIView()
      divider.backgroundColor = border
      divider.heightAnchor.constraint(equalToConstant: 1).isActive = true
      card.addArrangedSubview(divider)
      let body = column(12, padding: NSDirectionalEdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
      let formatter = NumberFormatter()
      formatter.locale = Locale(identifier: settings.locale)
      formatter.numberStyle = .decimal
      let numbers = meanings.indices.map { formatter.string(from: NSNumber(value: $0 + 1)) ?? "\($0 + 1)" }
      let badgeFont = LookupAppearance.font(12, bold: true, textStyle: .caption1)
      let numberWidth = numbers.map { ($0 as NSString).size(withAttributes: [.font: badgeFont]).width }.max() ?? 0
      let diameter = ceil(max(24, max(numberWidth, badgeFont.lineHeight) + 8))
      for (number, meaning) in zip(numbers, meanings) {
        let badge = label(number, font: badgeFont, color: primary)
        badge.numberOfLines = 1
        badge.textAlignment = .center
        badge.backgroundColor = primary.withAlphaComponent(primary.cgColor.alpha * 0.2)
        badge.layer.cornerRadius = diameter / 2
        badge.clipsToBounds = true
        badge.widthAnchor.constraint(equalToConstant: diameter).isActive = true
        badge.heightAnchor.constraint(equalToConstant: diameter).isActive = true
        let details = column(8)
        if meaning.text.length > 0 { details.addArrangedSubview(selectableText(meaning.text)) }
        addExamples(meaning.examples, to: details)
        let row = UIStackView(arrangedSubviews: [badge, details])
        row.alignment = .top
        row.spacing = 8
        body.addArrangedSubview(row)
      }
      if !entryTranslations.isEmpty {
        body.addArrangedSubview(disclosure(copy("translate")) { [entryTranslations] in
          let content = NSMutableAttributedString(string: "")
          for translation in entryTranslations { append(translation, to: content, font: smallFont, color: secondary) }
          return selectableText(content)
        })
      }
      addExamples(entryExamples, to: body)
      if supplemental.length > 0 { body.addArrangedSubview(selectableText(supplemental)) }
      card.addArrangedSubview(body)
    }

    let result = UIView()
    card.translatesAutoresizingMaskIntoConstraints = false
    result.addSubview(card)
    NSLayoutConstraint.activate([
      card.leadingAnchor.constraint(equalTo: result.leadingAnchor),
      card.trailingAnchor.constraint(equalTo: result.trailingAnchor),
      card.topAnchor.constraint(equalTo: result.topAnchor),
      // A short card must not stretch to fill the result area's minimum height.
      card.bottomAnchor.constraint(lessThanOrEqualTo: result.bottomAnchor, constant: -12),
    ])
    return result
  }
}
