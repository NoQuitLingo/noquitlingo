import ExpoModulesCore
import React
import UIKit

public final class ReadingEndAnchorModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ReadingEndAnchor")
    View(ReadingEndAnchorView.self) {
      Prop("horizontal") { (view, value: Bool?) in view.horizontal = value ?? false }
      Prop("followViewport") { (view, value: Bool?) in view.followViewport = value ?? false }
      Prop("fraction") { (view, fraction: CGFloat?) in view.fraction = fraction }
      Prop("sampleWidth") { (view, width: CGFloat?) in view.sampleWidth = width }
      Prop("rowOffset") { (view, value: CGFloat?) in view.rowOffset = value }
      Prop("returnOffset") { (view, offset: CGFloat?) in view.returnOffset = offset }
      Prop("endGap") { (view, gap: CGFloat?) in view.endGap = gap ?? 0 }
      Prop("section") { (view, section: SectionPosition?) in view.section = section }
    }
    Constant("canSampleParagraph") { true }
    Constant("canRestoreOffset") { true }
    Constant("canAnchorRow") { true }
    Constant("canAnchorViewport") { true }
    Constant("canSettleReflow") { true }
    View(ReflowBoundaryView.self) {}
    Constant("canPinSection") { true }
    View(PinnedSectionView.self) {}
    Constant("canFitReflow") { true }
    View(ReflowPaneView.self) {}
    Constant("canDrawUnderlines") { true }
    View(ReadingUnderlineView.self) {
      Prop("groups") { (view, groups: [[Int]]) in view.groups = groups }
      Prop("inkColor") { (view, color: UIColor) in view.ink.fillColor = color.cgColor }
      Prop("thickness") { (view, value: CGFloat) in view.thickness = value }
    }
    View(ReadingDecorationView.self) {
      Prop("measuredWidth") { (view, width: CGFloat) in view.measuredWidth = width }
      Prop("measuredFontScale") { (view, scale: CGFloat?) in view.measuredFontScale = scale }
    }
  }
}

// Keep text, touch handling and wrapping in Fabric. The only thing we draw
// here is the union of the committed non-space boxes on each visual line.
// A fold moves existing hosts without waiting for JS to measure each one.
private final class ReadingUnderlineView: ExpoView {
  let ink = CAShapeLayer()
  var groups: [[Int]] = [] {
    didSet {
      positions.removeAll()
      setNeedsLayout()
    }
  }
  var thickness: CGFloat = 0 { didSet { setNeedsLayout() } }
  private var positions: [NSKeyValueObservation] = []

  override func didMoveToWindow() {
    super.didMoveToWindow()
    positions.removeAll()
    if window != nil { setNeedsLayout() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let row = superview else { return }
    let scale = traitCollection.displayScale
    let height = max(1, (thickness * scale).rounded()) / scale
    func snap(_ x: CGFloat) -> CGFloat { (x * scale).rounded() / scale }
    let path = UIBezierPath()
    let bindPositions = positions.isEmpty && window != nil
    var watched = Set<ObjectIdentifier>()
    for tags in groups {
      var run = CGRect.null
      var band = CGRect.null
      func flush() {
        guard !run.isNull else { return }
        let left = snap(run.minX)
        let bar = CGRect(x: left, y: snap(run.maxY) - height,
                         width: snap(run.maxX) - left, height: height)
        path.append(UIBezierPath(roundedRect: bar, cornerRadius: height / 2))
        run = .null
      }
      for tag in tags {
        // Fabric already indexes mounted tags. A recursive search per word
        // would scan the whole paragraph once for every annotated token.
        guard tag > 0,
              let token = appContext?.findView(withTag: tag, ofType: UIView.self),
              token.isDescendant(of: row) else {
          flush()
          continue
        }
        if bindPositions {
          // A no-break group can move while its inner Text and the entire
          // paragraph keep the same bounds. Watch only annotated runs.
          var host: UIView? = token
          while let view = host, view !== row {
            if watched.insert(ObjectIdentifier(view)).inserted {
              positions.append(view.observe(\.center) { [weak self] _, _ in
                self?.setNeedsLayout()
              })
            }
            host = view.superview
          }
        }
        guard !token.bounds.isEmpty else { flush(); continue }
        let box = token.convert(token.bounds, to: self)
        // Intersect vertical bands, not box bottoms: italic and raised runs
        // can have different descents on the same baseline.
        let vertical = CGRect(x: 0, y: box.minY, width: 1, height: box.height)
        let overlap = band.intersection(vertical)
        if overlap.isEmpty { flush() }
        band = run.isNull ? vertical : overlap
        run = run.union(box)
      }
      flush()
    }
    if ink.superlayer == nil { layer.addSublayer(ink) }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    ink.frame = bounds
    ink.path = path.cgPath
    CATransaction.commit()
  }
}

// A wrapped line can already be on screen while JS is still measuring ink
// for the previous width. Never draw or hit-test those stale annotations.
private final class ReadingDecorationView: ExpoView {
  var measuredWidth: CGFloat = 0 {
    didSet { setNeedsLayout() }
  }

  var measuredFontScale: CGFloat? {
    didSet { setNeedsLayout() }
  }

  // Fabric can rewrap the passage at a new Dynamic Type size before the
  // dimensions event reaches JS. Suppress the old hints in that same frame.
  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if previous?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory {
      setNeedsLayout()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let staleType = measuredFontScale.map { abs($0 - RCTFontSizeMultiplier()) > 0.001 } ?? false
    isHidden = staleType || measuredWidth <= 0 || abs(bounds.width - measuredWidth) > 1
  }
}

// Fabric has already committed the wider line breaks, while the visible
// viewport is still growing. Fit the whole new layout (not individual glyphs)
// to that width, on UIKit's existing clock. Keep the scroll origin fixed.
private func fitExpansion(_ content: UIView, in viewport: UIView) {
  guard !UIAccessibility.isReduceMotionEnabled,
        let resize = viewport.layer.animation(forKey: "bounds.size")?.copy() as? CABasicAnimation,
        let shown = viewport.layer.presentation()?.bounds.width,
        shown > 0, shown + 1 < viewport.bounds.width,
        CATransform3DIsIdentity(content.layer.transform) else { return }
  // UIKit's additive bounds animation stores a size delta, not the
  // previous width. Derive the same endpoints even on a later layout pass.
  let from = (resize.fromValue as? NSValue)?.cgSizeValue.width
  let start = from.map { resize.isAdditive ? viewport.bounds.width + $0 : $0 } ?? shown
  guard start > 0, start < viewport.bounds.width, let parent = content.superview else { return }
  let scale = start / viewport.bounds.width
  let center = parent.convert(content.layer.position, to: viewport)
  // A scroller reveals content from its origin. A full-screen sheet is
  // centered in the rotating window, which grows equally on both sides.
  let x = viewport is UIWindow ? viewport.bounds.midX : viewport.bounds.minX
  let shift = CGPoint(x: x - center.x, y: viewport.bounds.minY - center.y)
  let fit = CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                              tx: shift.x * (1 - scale), ty: shift.y * (1 - scale))
  resize.keyPath = "transform"
  resize.fromValue = NSValue(caTransform3D: CATransform3DMakeAffineTransform(fit))
  resize.toValue = NSValue(caTransform3D: CATransform3DIdentity)
  resize.byValue = nil
  resize.isAdditive = false
  content.layer.add(resize, forKey: "fitExpansion")
}

private final class ReflowPaneView: ExpoView {
  override func layoutSubviews() {
    super.layoutSubviews()
    // The keyboard host commits its columns without animation. Its window
    // is the view that is still turning, not the focused field or the sheet.
    guard let window, let sheet = superview,
          abs(sheet.bounds.width - window.bounds.width) < 1 else { return }
    fitExpansion(self, in: window)
  }
}

// A single mount may produce multiple additive animations for the same
// property (position, position-2, …). Match the key path, not the key.
private func settleGeometry(_ layer: CALayer, offsetOnly: Bool = false) {
  for key in layer.animationKeys() ?? [] {
    guard let path = (layer.animation(forKey: key) as? CAPropertyAnimation)?.keyPath else { continue }
    if offsetOnly ? path == "bounds.origin" : (path == "position" || path == "bounds.size") {
      layer.removeAnimation(forKey: key)
    }
  }
}

// Inside an animated rotation Fabric can reuse an offscreen host (or a
// completely different word) for a new row. Interpolating those rectangles
// leaves the viewport empty, or moves words through one another. Only the
// scroll viewport has a continuous geometry; its reflowed contents do not.
private final class ReflowBoundaryView: ExpoView {
  private weak var list: UIScrollView?
  private var contentObservation: NSKeyValueObservation?
  private var boundsObservation: NSKeyValueObservation?

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    // A fling's destination is in the old font's coordinate space. Don't
    // let UIKit carry its velocity through a shrinking content-size clamp.
    if #available(iOS 17.4, *), let previous,
       previous.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory,
       let list, list.isDecelerating, !list.isTracking {
      list.stopScrollingAndZooming()
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    contentObservation = nil
    boundsObservation = nil
    list = nil
    guard window != nil else { return }
    var ancestor = superview
    while let view = ancestor, !(view is UIScrollView) {
      ancestor = view.superview
    }
    guard let scroll = ancestor as? UIScrollView else { return }
    list = scroll
    contentObservation = scroll.observe(\.contentSize) { [weak self] _, _ in
      self?.setNeedsLayout()
    }
    boundsObservation = scroll.layer.observe(\.bounds, options: [.old, .new]) { [weak self] _, change in
      if change.oldValue?.width != change.newValue?.width { self?.setNeedsLayout() }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let list, !list.isDragging, !list.isDecelerating,
          let presented = list.layer.presentation(),
          abs(presented.bounds.width - list.bounds.width) > 1,
          list.layer.animationKeys() != nil else { return }
    var content: UIView = self
    while let parent = content.superview, parent !== list { content = parent }
    guard content.superview === list else { return }

    // The old and new scroll offsets belong to different coordinate spaces.
    // Leave the viewport's own size, rotation and navigation motion intact.
    func settleContent(_ view: UIView) {
      settleGeometry(view.layer)
      if view is UIScrollView { return }
      for child in view.subviews { settleContent(child) }
    }
    settleGeometry(list.layer, offsetOnly: true)
    settleContent(content)
    fitExpansion(content, in: list)
  }
}

// Keep a section header in normal flow until its origin crosses the top.
// Native bounds and the header position can both change inside one mounting
// transaction, before a scroll event reaches a JS or Reanimated listener.
private final class PinnedSectionView: ExpoView {
  private weak var list: UIScrollView?
  private var boundsObservation: NSKeyValueObservation?
  private var positionObservation: NSKeyValueObservation?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    boundsObservation = nil
    positionObservation = nil
    list = nil
    guard window != nil else { return }
    var ancestor = superview
    while let view = ancestor, !(view is UIScrollView) {
      ancestor = view.superview
    }
    guard let scroll = ancestor as? UIScrollView else { return }
    list = scroll
    boundsObservation = scroll.layer.observe(\.bounds) { [weak self] _, _ in
      self?.setNeedsLayout()
    }
    positionObservation = layer.observe(\.position) { [weak self] _, _ in
      self?.setNeedsLayout()
    }
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let list, let parent = superview else { return }
    // center is in parent coordinates and excludes our previous transform.
    let origin = parent.convert(center, to: list).y - bounds.height / 2
    let y = max(0, list.bounds.minY - origin)
    // A rewrap animates the normal-flow origin and UIKit's scroll clamp
    // by different amounts. Neither delta belongs to a pinned header,
    // including when the viewport width itself hasn't changed yet.
    if y > 0 && (layer.animationKeys() != nil || list.layer.animation(forKey: "bounds.origin") != nil) {
      settleGeometry(layer)
      settleGeometry(list.layer, offsetOnly: true)
    }
    if transform.ty != y {
      UIView.performWithoutAnimation {
        transform = CGAffineTransform(translationX: 0, y: y)
      }
    }
  }
}

private struct SectionPosition: Record {
  @Field var y: CGFloat = 0
  @Field var width: CGFloat = 0
  @Field var body: CGFloat = 0
}

// One marker, mounted in the selected paragraph, at a section boundary or in the footer.
// A single fold can resize the viewport and replace several virtual spacers.
// Follow those changes before presentation, not on the next JS layout event.
private final class ReadingEndAnchorView: ExpoView {
  private var restingFraction: CGFloat?
  var sampleWidth: CGFloat?
  var fraction: CGFloat? {
    didSet {
      restingFraction = nil
      setNeedsLayout()
    }
  }
  var rowOffset: CGFloat? {
    didSet { setNeedsLayout() }
  }
  var returnOffset: CGFloat? {
    didSet { setNeedsLayout() }
  }
  var followViewport = false
  var horizontal = false {
    didSet { setNeedsLayout() }
  }
  var endGap: CGFloat = 0 {
    didSet { setNeedsLayout() }
  }
  var section: SectionPosition? {
    didSet { setNeedsLayout() }
  }
  private weak var scroll: UIScrollView?
  private var contentObservation: NSKeyValueObservation?
  private var boundsObservation: NSKeyValueObservation?
  private var cellObservation: NSKeyValueObservation?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    detach()
    guard window != nil else { return }
    var ancestor = superview
    while let view = ancestor, !(view is UIScrollView) {
      ancestor = view.superview
    }
    guard let list = ancestor as? UIScrollView else { return }
    scroll = list
    // Virtual spacers can trade height above and below a cell without
    // changing the list's total size or the marker's local bounds.
    cellObservation = superview?.observe(\.center) { [weak self] _, _ in
      self?.setNeedsLayout()
    }
    list.panGestureRecognizer.addTarget(self, action: #selector(dragged))
    contentObservation = list.observe(\.contentSize) { [weak self] _, _ in
      self?.setNeedsLayout()
    }
    // React Native resizes the internal scroller by setting frame. That
    // can bypass the UIView bounds setter, but not the backing layer.
    boundsObservation = list.layer.observe(\.bounds, options: [.old, .new]) { [weak self] _, change in
      if change.oldValue?.size != change.newValue?.size { self?.setNeedsLayout() }
    }
    setNeedsLayout()
  }

  // Both setters may run in one mounting transaction. Reconcile once, when
  // UIKit has applied its own viewport clamp, and never inside a setter.
  override func layoutSubviews() {
    super.layoutSubviews()
    guard let scroll, !scroll.isDragging, !scroll.isDecelerating,
          scroll.bounds.height > 0, scroll.contentSize.height > 0 else { return }
    let inset = scroll.adjustedContentInset
    if horizontal {
      // Fabric mirrors both the scroller and its content in RTL. Native x
      // is already measured from the leading edge in either direction.
      let end = max(0, scroll.contentSize.width - scroll.bounds.width)
      let x = min(end, max(0, returnOffset ?? end))
      guard abs(scroll.contentOffset.x - x) > 0.5 else { return }
      UIView.performWithoutAnimation {
        scroll.setContentOffset(CGPoint(x: x, y: scroll.contentOffset.y), animated: false)
      }
      return
    }
    // Assistive focus can scroll without starting a pan. A retained marker
    // must not pull focus back to a previous row, paragraph or footer.
    if UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning {
      detach()
      return
    }
    let end = max(-inset.top, scroll.contentSize.height - scroll.bounds.height + inset.bottom)
    let target: CGFloat
    if let rowOffset {
      // The TOC keeps the opening selection near the top as the rows above
      // it wrap. Ignore offscreen recycling positions and yield on drag.
      let start = convert(CGPoint.zero, to: scroll).y
      guard start >= 0, start < scroll.contentSize.height, bounds.height > 0 else { return }
      let context = min(rowOffset, max(0, scroll.bounds.height - bounds.height))
      target = min(end, max(-inset.top, start - context))
    } else if let returnOffset {
      // The original row grouping has returned, but the viewport's safe
      // area can still change after Legend clamps its first scroll request.
      target = min(end, max(-inset.top, returnOffset))
    } else if let section {
      // The explanation rewraps independently of the dictionary below it.
      // Preserve distance from the section boundary, not the page origin.
      let start = convert(CGPoint(x: 0, y: bounds.maxY), to: scroll).y
      let body = scroll.contentSize.height - start
      guard body > 0, section.body > 0 else { return }
      let rewrapped = abs(section.width - scroll.bounds.width) > 1
      let y = section.y * (rewrapped ? body / section.body : 1)
      target = min(end, max(-inset.top, start + y))
    } else if let fraction {
      // The marker fills the real cell. Both its origin and its height
      // may change in the same commit as the virtual spacers above it.
      guard bounds.height > 0, abs(bounds.width - scroll.bounds.width) < 1 else { return }
      // With retained chunks, the last momentum event can precede a
      // native prepend or a line breaking differently. Arming the marker
      // isn't navigation: sample the displayed paragraph without moving it.
      // A turn that already changed the width still needs the event sample.
      if restingFraction == nil, let sampleWidth {
        let center = convert(CGPoint(x: 0, y: scroll.bounds.midY), from: scroll).y
        if abs(sampleWidth - scroll.bounds.width) < 1 {
          // A JS layout can name the previous cell after a prepend. Don't
          // arm its stale fraction for the next same-width content update.
          guard center >= 0 && center <= bounds.height else { return }
          restingFraction = center / bounds.height
          return
        }
        restingFraction = fraction
      }
      let point = convert(CGPoint(x: 0, y: bounds.height * (restingFraction ?? fraction)), to: scroll)
      target = min(end, max(-inset.top, point.y - scroll.bounds.height / 2))
    } else {
      // A fully visible continuation can still have part of its trailing
      // padding below the viewport. Don't promote it to an absolute end.
      target = max(-inset.top, end - max(0, endGap))
    }
    guard abs(scroll.contentOffset.y - target) > 0.5 else { return }
    // A marker can run after the reflow boundary in the same transaction.
    // Never interpolate a paragraph's old offset in its new coordinate
    // space. Keep UIKit's own viewport and navigation animations intact.
    let before = scroll.layer.presentation()?.bounds.origin ?? scroll.contentOffset
    let offset = CGPoint(x: scroll.contentOffset.x, y: target)
    UIView.performWithoutAnimation {
      scroll.setContentOffset(offset, animated: false)
    }
    // A fixed-height report tail should move with the rotating viewport,
    // not jump to its destination while the old height is still visible.
    // Reuse UIKit's actual resize clock; wrapping prose deliberately snaps.
    if followViewport, !UIAccessibility.isReduceMotionEnabled,
       let resize = scroll.layer.animation(forKey: "bounds.size")?.copy() as? CABasicAnimation {
      resize.keyPath = "bounds.origin"
      resize.fromValue = NSValue(cgPoint: before)
      resize.toValue = NSValue(cgPoint: offset)
      resize.byValue = nil
      resize.isAdditive = false
      scroll.layer.add(resize, forKey: "bounds.origin")
    }
  }

  @objc private func dragged() {
    // A short horizontal gesture can begin and end in one JS batch.
    // Keep the header's observations if React reuses the same marker.
    if !horizontal, scroll?.panGestureRecognizer.state == .began { detach() }
  }

  private func detach() {
    scroll?.panGestureRecognizer.removeTarget(self, action: #selector(dragged))
    contentObservation = nil
    boundsObservation = nil
    cellObservation = nil
    restingFraction = nil
    scroll = nil
  }
}
