import { useEffect, useRef } from "react";
import {
  getNavigationIconFrame,
  NAVIGATION_ICON_DURATION,
  NAVIGATION_ICON_PARTS,
  type NavigationIconId,
} from "@lumoralingo/shared/navigation-icon-motion";
import {
  consumeTopNavMotion,
  type TopNavMotionSelection,
} from "./appTopNavMotion";

interface AnimatedNavIconProps {
  icon: NavigationIconId;
  active: boolean;
  className?: string;
  selection?: TopNavMotionSelection | null;
}

export function AnimatedNavIcon({
  icon,
  active,
  className,
  selection,
}: AnimatedNavIconProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const parts = NAVIGATION_ICON_PARTS[icon];
  const duration = NAVIGATION_ICON_DURATION[icon];

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !active || selection?.tab !== icon) return;

    const paths = Array.from(svg.querySelectorAll("path"));
    const reducedMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    );
    let frame = 0;

    const paint = (elapsed: number) => {
      paths.forEach((path, index) => {
        const value = getNavigationIconFrame(icon, index, elapsed);
        path.setAttribute("d", value.d);
        path.setAttribute("opacity", String(value.opacity));
        path.setAttribute("stroke-dashoffset", String(value.strokeDashoffset));
        path.setAttribute("stroke-width", String(value.strokeWidth));
      });
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      paint(duration);
    };
    const onMotionChange = () => {
      if (reducedMotion?.matches) stop();
    };
    const onVisibilityChange = () => {
      if (document.hidden) stop();
    };

    // Consume on the first paint, not during effect setup: StrictMode's cleanup
    // must not swallow the handoff. Only the visible responsive nav can claim it.
    frame = requestAnimationFrame((startedAt) => {
      if (svg.getBoundingClientRect().width === 0) return;
      if (!consumeTopNavMotion(selection)) return;
      if (reducedMotion?.matches || document.hidden) return;

      paint(0);
      const tick = (now: number) => {
        const elapsed = Math.min(now - startedAt, duration);
        paint(elapsed);
        if (elapsed < duration) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    });

    reducedMotion?.addEventListener("change", onMotionChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      reducedMotion?.removeEventListener("change", onMotionChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active, duration, icon, selection]);

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      focusable="false"
      className={className}
      width={24}
      height={24}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {parts.map((part, index) => (
        <path
          key={index}
          d={part.d}
          fill={part.filled && active ? "currentColor" : "none"}
          stroke={part.filled ? "none" : undefined}
          strokeWidth={part.strokeWidth}
          opacity={part.opacity ?? 1}
          strokeDasharray={
            part.dashLength
              ? `${part.dashLength} ${part.dashLength}`
              : undefined
          }
          strokeDashoffset={0}
        />
      ))}
    </svg>
  );
}
