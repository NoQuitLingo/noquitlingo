import ExpoModulesCore

/// Expo owns registration/events only. The extension uses the identical UIKit
/// publisher and read-only interface without linking a React/Expo runtime.
public final class LocalDictionaryView: ExpoView {
  private let onDictionaryEvent = EventDispatcher()
  private let publisher = DictionaryPublisherView(store: DictionaryStore.shared)
  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    publisher.onDictionaryEvent = { [weak self] value in self?.onDictionaryEvent(value) }
    addSubview(publisher)
  }
  public override func layoutSubviews() { super.layoutSubviews(); publisher.frame = bounds }
  func setPage(_ raw: String?) { publisher.setPage(raw) }
  func restoreScroll(_ offset: Double) { publisher.restoreScroll(offset) }
  func retired() { publisher.retired() }
}
