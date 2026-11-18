import UIKit

extension LookupViewController {
  /// The same bounded eight-entry pages as the shared reader, with exactly one
  /// live publisher. Multiple matching records must not silently become first-only.
  func localPage(_ page: DictionaryPublisherView, row: LookupSourceRow, content: DictionaryJSON, documents: [DictionaryJSON]) -> UIView {
    guard (content["total"] as? Int ?? 0) > 1 else { return page }
    let controls = UIStackView(); controls.axis = .horizontal; controls.spacing = 6; controls.alignment = .center
    let formatter = NumberFormatter(); formatter.locale = Locale(identifier: settings.locale); formatter.numberStyle = .decimal
    func number(_ value: Int) -> String { formatter.string(from: NSNumber(value: value)) ?? String(value) }
    func button(_ title: String, id: String, selected: Bool = false, action: @escaping () -> Void) {
      let button = UIButton(type: .system); button.setTitle(title, for: .normal)
      button.accessibilityIdentifier = id; button.accessibilityTraits = .button
      if selected { button.accessibilityTraits.insert(.selected) }
      button.titleLabel?.font = LookupAppearance.font(14, bold: selected); button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.setTitleColor(LookupAppearance.color(selected ? palette.foreground : palette.muted), for: .normal)
      button.backgroundColor = selected ? LookupAppearance.color(palette.selectedBackground) : .clear
      button.layer.cornerRadius = 8; button.contentEdgeInsets = UIEdgeInsets(top: 8, left: 10, bottom: 8, right: 10)
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      button.addAction(UIAction { _ in action() }, for: .touchUpInside); controls.addArrangedSubview(button)
    }
    if row.offset > 0 {
      button(copy("previous"), id: "dictionary-previous-entries") { [weak self] in self?.loadLocalPage(row, offset: max(0, row.offset - 8)) }
    }
    for index in documents.indices {
      button(number(row.offset + index + 1), id: "dictionary-entry-" + String(row.offset + index), selected: index == row.selectedDocument) { [weak self] in
        guard let self = self, self.rows.contains(where: { $0 === row }), self.selected == row.id else { return }
        row.selectedDocument = index; self.showActiveSource(force: true)
      }
    }
    if let next = content["nextOffset"] as? Int, next > row.offset {
      button(copy("next"), id: "dictionary-next-entries") { [weak self] in self?.loadLocalPage(row, offset: next) }
    }
    let count = UILabel(); count.text = copy("entryCount").replacingOccurrences(of: "{{countLabel}}", with: number(content["total"] as? Int ?? documents.count))
    count.font = LookupAppearance.font(12); count.adjustsFontForContentSizeCategory = true; count.textColor = LookupAppearance.color(palette.muted)
    controls.addArrangedSubview(count)
    let scroll = UIScrollView(); scroll.showsHorizontalScrollIndicator = false; scroll.accessibilityLabel = copy("entries")
    controls.translatesAutoresizingMaskIntoConstraints = false; scroll.addSubview(controls)
    NSLayoutConstraint.activate([
      controls.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor), controls.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      controls.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor), controls.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      controls.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
      scroll.heightAnchor.constraint(equalToConstant: max(44, LookupAppearance.font(14).lineHeight + 20)),
    ])
    let container = UIStackView(arrangedSubviews: [scroll, page]); container.axis = .vertical; container.spacing = 8
    return container
  }
  func loadLocalPage(_ row: LookupSourceRow, offset: Int) {
    guard current(), rows.contains(where: { $0 === row }), selected == row.id,
      row.status == "found", let store = reader else { return }
    row.status = "pending"; row.selectedDocument = 0; row.version += 1
    readLocal(row, text: submitted, store: store, current: current, offset: offset)
    refreshSourceButtons(); showActiveSource()
  }
}
