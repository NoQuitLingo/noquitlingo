import ExpoModulesCore
import UIKit

public final class MiniPlayerScrollEdgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MiniPlayerScrollEdge")
    // Dimensions can lead the safe-area provider on the first turn. Read
    // only the presenting window, never a detached tab's previous bounds.
    AsyncFunction("measureTabFrame") { () -> [String: Double]? in
      guard let window = self.appContext?.utilities?.currentViewController()?.viewIfLoaded?.window else {
        return nil
      }
      let edges = window.safeAreaInsets
      // sizeThatFits includes the home indicator on modern iOS. It is
      // a provisional *total*, not extra padding to add to the window.
      let bar = edges.top > 0 ? UITabBar().sizeThatFits(window.bounds.size).height : 0
      return [
        "width": window.bounds.width, "height": window.bounds.height,
        "top": edges.top, "left": edges.left, "bottom": edges.bottom, "right": edges.right,
        "bar": bar
      ]
    }.runOnQueue(.main)
    Constant("supportsTabTransitions") { true }
    View(MiniPlayerScrollEdgeView.self) {
      Prop("activeRoute") { (view, route: String?) in view.activeRoute = route }
      Prop("cornerRadius") { (view, radius: CGFloat) in view.radius = radius }
    }
    View(TabContentView.self) {}
    Constant("supportsDockViewport") { true }
    View(PlayerDockViewport.self) {
      Prop("tabBottom") { (view, value: CGFloat?) in view.tabBottom = value }
      Prop("measuredWidth") { (view, value: CGFloat) in view.measuredWidth = value }
    }
  }
}

// The global player lives outside the tabs. Its absolute JS offset can still
// describe the opposite panel when UIKit has already moved the tab bar. Bridge
// only that mismatch, using the same provisional total as measureTabFrame.
private final class PlayerDockViewport: ExpoView {
  var tabBottom: CGFloat? { didSet { setNeedsLayout() } }
  var measuredWidth: CGFloat = 0 { didSet { setNeedsLayout() } }
  private lazy var sizingBar = UITabBar()

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    var correction: CGFloat = 0
    if let window, let tabBottom, measuredWidth > 0,
       abs(window.bounds.width - bounds.width) < 1 {
      let edges = window.safeAreaInsets
      let changingWidth = abs(measuredWidth - bounds.width) > 1
      // The first turn after leaving a full-screen player can reuse cached
      // window edges before the newly attached tab reports its extra height.
      if edges.top > 0 && (changingWidth || tabBottom <= edges.bottom) {
        correction = sizingBar.sizeThatFits(window.bounds.size).height - tabBottom
      } else if changingWidth && edges.top == 0 && (edges.left > 0 || edges.right > 0) {
        correction = edges.bottom - tabBottom
      }
    }
    // Adjust the child coordinate space, including hit testing. Reset in
    // the same layout that commits the authoritative offset from React.
    if bounds.origin.y != correction {
      UIView.performWithoutAnimation { self.bounds.origin.y = correction }
    }
  }
}

// UIKit can remove the top status inset before the window starts turning.
// Animate only that lost distance, not the new columns or scroll position.
// Move the contents within the viewport. Moving the viewport itself would
// carry its bottom edge over the mini-player during the same transition.
private final class TabContentView: ExpoView {
  private var previousTop: CGFloat?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    previousTop = nil
    layer.removeAnimation(forKey: "tabTopInset")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let window, !bounds.isEmpty else { return }
    let top = frame.minY
    defer { previousTop = top }
    guard let previousTop, previousTop > 0, top == 0,
          !UIAccessibility.isReduceMotionEnabled,
          window.safeAreaInsets.top == 0,
          UIView.inheritedAnimationDuration == 0,
          let resize = layer.animation(forKey: "bounds.size") else { return }
    // The safe-area commit can land outside the UIKit animation block.
    // Reuse the *running* resize clock rather than starting a second turn.
    let shift = CABasicAnimation(keyPath: "bounds.origin.y")
    shift.isAdditive = true
    shift.fromValue = -previousTop
    shift.toValue = 0
    shift.beginTime = resize.beginTime
    shift.duration = resize.duration
    shift.timingFunction = resize.timingFunction
    layer.add(shift, forKey: "tabTopInset")
  }
}

private final class MiniPlayerScrollEdgeView: ExpoView, UIGestureRecognizerDelegate {
  var activeRoute: String? {
    didSet {
      guard activeRoute != oldValue else { return }
      needsGlass = true
      setNeedsLayout()
    }
  }
  var radius: CGFloat = 0 { didSet { setNeedsLayout() } }
  private var glass: UIVisualEffectView?
  private var needsGlass = true
  private var retry: DispatchWorkItem?
  private var visibilityDeadline: CFTimeInterval = 0

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      leavePresentation()
      glass?.removeFromSuperview()
      glass = nil
      needsGlass = true
    } else {
      setNeedsLayout()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), let window, let activeRoute {
      if needsGlass, touchProbe.view !== window { window.addGestureRecognizer(touchProbe) }
      if lastRoute != activeRoute || lastWindowSize != window.bounds.size {
        lastRoute = activeRoute
        lastWindowSize = window.bounds.size
        visibilityDeadline = CACurrentMediaTime() + 2
      }
      updateGlass(in: window)
      return
    }
    #endif
    leavePresentation()
  }

  private var lastRoute: String?
  private var lastWindowSize: CGSize = .zero
  private lazy var touchProbe: UITapGestureRecognizer = {
    let probe = UITapGestureRecognizer()
    probe.delegate = self
    return probe
  }()

  private func leavePresentation() {
    touchProbe.view?.removeGestureRecognizer(touchProbe)
    retry?.cancel()
    retry = nil
    lastRoute = nil
  }

  #if compiler(>=6.2)
  @available(iOS 26.0, *)
  private func updateGlass(in window: UIWindow) {
    let corners = UICornerConfiguration.uniformCorners(radius: .init(floatLiteral: radius))
    glass?.frame = bounds
    glass?.cornerConfiguration = corners
    guard needsGlass, !bounds.isEmpty else { return }

    // UIKit can accept a glass effect under a fading ancestor without ever
    // drawing its backdrop. Install a fresh effect in a visible layout pass,
    // not while the full player has the floating bar hidden for the handoff.
    var ancestor: UIView? = self
    var opacity: Float = 1
    while let view = ancestor {
      opacity *= view.isHidden ? 0 : (view.layer.presentation() ?? view.layer).opacity
      ancestor = view.superview
    }
    guard opacity >= 0.99, convert(bounds, to: window).intersects(window.bounds) else {
      if retry == nil && CACurrentMediaTime() < visibilityDeadline {
        let work = DispatchWorkItem { [weak self] in
          self?.retry = nil
          self?.setNeedsLayout()
        }
        retry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: work)
      }
      return
    }
    needsGlass = false
    touchProbe.view?.removeGestureRecognizer(touchProbe)
    glass?.removeFromSuperview()
    // Prime the capsule's own backdrop. Don't register the player as a scroll
    // edge element: UIKit would also fade the list outside the capsule.
    let effectView = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
    effectView.frame = bounds
    effectView.cornerConfiguration = corners
    effectView.contentView.isUserInteractionEnabled = false
    addSubview(effectView)
    glass = effectView
    DispatchQueue.main.async { [weak effectView] in
      guard let effectView, effectView.window != nil else { return }
      effectView.effect = UIGlassEffect(style: .regular)
    }
  }

  // A long handoff can outlast the visibility retries. On the next touch, try
  // laying out the glass again without accepting the gesture or changing the list.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if needsGlass { setNeedsLayout() }
    return false
  }
  #endif
}
