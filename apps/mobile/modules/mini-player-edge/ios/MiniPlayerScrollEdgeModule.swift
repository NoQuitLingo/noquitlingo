import ExpoModulesCore
import UIKit

public final class MiniPlayerScrollEdgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MiniPlayerScrollEdge")
    View(MiniPlayerScrollEdgeView.self) {
      Prop("activeRoute") { (view, route: String?) in view.activeRoute = route }
      Prop("cornerRadius") { (view, radius: CGFloat) in view.radius = radius }
    }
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

  // The player is a sibling of the navigator. Sampling visible content lets
  // UIKit select the screen, rather than taking a list from a retained tab.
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
      if touchProbe.view !== window { window.addGestureRecognizer(touchProbe) }
      if lastRoute != activeRoute || lastWindowSize != window.bounds.size {
        lastRoute = activeRoute
        lastWindowSize = window.bounds.size
        visibilityDeadline = CACurrentMediaTime() + 2
        // Let Fabric finish mounting the destination before asking UIKit for it.
        DispatchQueue.main.async { [weak self] in self?.bindVisibleContent(afterTransition: true) }
      }
      updateGlass(in: window)
      return
    }
    #endif
    leavePresentation()
  }

  private var lastRoute: String?
  private var lastWindowSize: CGSize = .zero
  private var edgeInteraction: UIInteraction?
  private lazy var touchProbe: UITapGestureRecognizer = {
    let probe = UITapGestureRecognizer()
    probe.delegate = self
    return probe
  }()

  private func leavePresentation() {
    touchProbe.view?.removeGestureRecognizer(touchProbe)
    if let edgeInteraction { removeInteraction(edgeInteraction) }
    edgeInteraction = nil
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
    glass?.removeFromSuperview()
    // Establish the backdrop before switching to glass. Assigning glass to an
    // empty effect view here can leave sharp artwork behind the controls even
    // with a non-nil UIGlassEffect and a correctly bound scroll interaction.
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

  @available(iOS 26.0, *)
  private func bindVisibleContent(afterTransition: Bool) {
    guard activeRoute != nil, let window else { return }
    let center = CGPoint(x: window.bounds.midX, y: window.bounds.midY)
    let hit = window.hitTest(center, with: nil)
    var responder: UIResponder? = hit
    while let current = responder, !(current is UIViewController) { responder = current.next }
    let screen = responder as? UIViewController
    let registered = screen?.contentScrollView(for: .bottom)
    let scroll = registered.flatMap { candidate in
      candidate.window === window && screen?.viewIfLoaded.map { candidate.isDescendant(of: $0) } == true
        ? candidate : nil
    }
    bind(to: scroll ?? verticalScroller(containing: hit))
    if afterTransition {
      screen?.transitionCoordinator?.animate(alongsideTransition: nil) { [weak self] _ in
        self?.bindVisibleContent(afterTransition: false)
      }
    }
  }

  // A screen can swap its loading view for a list without navigating. Observe
  // the first actual scroll target without accepting, delaying, or cancelling
  // any touch, and without polling while the player is idle or animating.
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if needsGlass { setNeedsLayout() }
    if #available(iOS 26.0, *), activeRoute != nil,
       let hit = touch.view,
       let scroll = verticalScroller(containing: hit) {
      bind(to: scroll)
    }
    return false
  }

  private func verticalScroller(containing hit: UIView?) -> UIScrollView? {
    var view = hit
    while let current = view {
      if let scroll = current as? UIScrollView, scroll.isScrollEnabled,
         scroll.alwaysBounceVertical || scroll.contentSize.height > scroll.bounds.height {
        return scroll
      }
      view = current.superview
    }
    return nil
  }

  @available(iOS 26.0, *)
  private func bind(to scroll: UIScrollView?) {
    let existing = edgeInteraction as? UIScrollEdgeElementContainerInteraction
    guard let scroll else {
      if let existing { removeInteraction(existing); edgeInteraction = nil }
      return
    }
    guard existing?.scrollView !== scroll else { return }
    let interaction = existing ?? UIScrollEdgeElementContainerInteraction()
    interaction.edge = .bottom
    interaction.scrollView = scroll
    if existing == nil { addInteraction(interaction); edgeInteraction = interaction }
  }
  #endif
}
