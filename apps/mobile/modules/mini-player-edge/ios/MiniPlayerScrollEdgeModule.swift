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
