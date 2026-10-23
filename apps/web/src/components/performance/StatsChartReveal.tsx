import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { useStatsEntrance } from "./useStatsEntrance";
import "./statsMotion.css";

type Bounds = { top: number; left: number; width: number; height: number };

/** A single decorative cover; chart DOM, scrolling and labels never scale or remount. */
export function StatsChartReveal({
  visitKey,
  children,
  cells,
}: {
  visitKey?: string;
  children: ReactNode;
  /** Calendar cells locate the graph without including SVG month/weekday labels. */
  cells?: string;
}) {
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const { ref, entered, reducedMotion } = useStatsEntrance(
    visitKey,
    !cells || !!bounds,
  );
  const [settledKey, setSettledKey] = useState<string>();
  useEffect(() => {
    if (reducedMotion && visitKey) setSettledKey(visitKey);
  }, [reducedMotion, visitKey]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !cells || !visitKey) return;
    const measure = () => {
      const blocks = Array.from(root.querySelectorAll(cells));
      if (!blocks.length) return;
      // The first/last seven dates contain every weekday and both horizontal ends.
      // Never measure all 365 cells or rebuild the calendar during an entrance.
      const rects = [...blocks.slice(0, 7), ...blocks.slice(-7)].map((block) =>
        block.getBoundingClientRect(),
      );
      const frame = root.getBoundingClientRect();
      const left = Math.max(
        0,
        Math.min(...rects.map((rect) => rect.left)) - frame.left,
      );
      const right = Math.min(
        frame.width,
        Math.max(...rects.map((rect) => rect.right)) - frame.left,
      );
      const top = Math.min(...rects.map((rect) => rect.top)) - frame.top;
      const height =
        Math.max(...rects.map((rect) => rect.bottom)) - frame.top - top;
      if (right <= left || height <= 0) return;
      const next = { top, left, width: right - left, height };
      setBounds((old) =>
        old &&
        Object.keys(next).every(
          (key) => old[key as keyof Bounds] === next[key as keyof Bounds],
        )
          ? old
          : next,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(root);
    const svg = root.querySelector("svg");
    if (svg) observer?.observe(svg);
    root.addEventListener("scroll", measure, true);
    return () => {
      observer?.disconnect();
      root.removeEventListener("scroll", measure, true);
    };
  }, [cells, ref, visitKey]);

  return (
    <div ref={ref} className="relative" data-stats-chart="">
      {children}
      {visitKey &&
      !reducedMotion &&
      settledKey !== visitKey &&
      (!cells || bounds) ? (
        <div
          aria-hidden="true"
          className="stats-reveal-clip"
          style={cells && bounds ? bounds : { inset: 0 }}
          data-testid="stats-graph-cover"
        >
          <div
            key={visitKey}
            className={`stats-reveal-cover ${entered ? "stats-reveal-entered" : ""}`}
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) setSettledKey(visitKey);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
