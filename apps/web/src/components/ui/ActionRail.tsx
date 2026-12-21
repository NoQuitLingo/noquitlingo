import { useEffect, useRef, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  className?: string;
  scrollClassName?: string;
  testId?: string;
};

// Direct touch keeps the browser's native momentum and overscroll. Wheel and
// trackpad input can hit a hard stop instead. React only at the edge without
// hijacking scrolling, pinch zoom, keyboard focus or button clicks.
function addWheelRebound(rail: HTMLDivElement) {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let wheelEnd: number | undefined;
  let pull = 0;

  function release() {
    window.clearTimeout(wheelEnd);
    pull = 0;
    rail.style.overscrollBehaviorX = "";
    rail.style.transition = reduced?.matches
      ? "none"
      : "transform 380ms cubic-bezier(.16,1,.3,1)";
    rail.style.transform = "";
  }
  function wheel(event: WheelEvent) {
    if (event.ctrlKey || reduced?.matches) return;
    const dx = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!dx || (!event.shiftKey && Math.abs(event.deltaY) > Math.abs(dx)))
      return;
    const width = rail.clientWidth;
    const end = rail.scrollWidth - width;
    if (!width || end <= 1) return;
    // RTL scrollLeft ranges from -end to zero. Use physical coordinates here.
    const x =
      rail.scrollLeft + (getComputedStyle(rail).direction === "rtl" ? end : 0);
    // A passive handler may see the compositor's *post-scroll* position.
    // Predicting x + dx here would start the bounce before the visible edge.
    const atEdge = dx < 0 ? x <= 0.5 : x >= end - 0.5;
    if (!atEdge) {
      if (pull) release();
      return;
    }
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
    pull = (dx * pull < 0 ? pull : 0) - dx * unit;
    const resisted = pull * 0.55;
    const shift = resisted / (1 + Math.abs(resisted) / (width / 2));
    rail.style.overscrollBehaviorX = "none";
    rail.style.transition = "none";
    rail.style.transform = `translateX(${shift}px)`;
    window.clearTimeout(wheelEnd);
    wheelEnd = window.setTimeout(release, 65);
  }
  rail.addEventListener("wheel", wheel, { passive: true });
  reduced?.addEventListener("change", release);
  return () => {
    window.clearTimeout(wheelEnd);
    rail.removeEventListener("wheel", wheel);
    reduced?.removeEventListener("change", release);
  };
}

export function ActionRail({
  children,
  className = "",
  scrollClassName = "",
  testId,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) return addWheelRebound(ref.current);
  }, []);
  // Move the scrollport inside a stationary clip, not its contents: an
  // overflowing transformed child would change the boundary it's reacting to.
  return (
    <div className={`overflow-clip ${className}`} data-testid={testId}>
      <div
        ref={ref}
        className={`no-scrollbar overflow-x-auto overscroll-x-contain motion-reduce:overscroll-x-none ${scrollClassName}`}
      >
        {children}
      </div>
    </div>
  );
}
