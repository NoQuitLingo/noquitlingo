import type { TextDirection } from "@lumoralingo/i18n";

export interface HorizontalScrollMetrics {
  clientWidth: number;
  scrollLeft: number;
  scrollWidth: number;
}

export function getMaximumHorizontalScroll(
  metrics: Pick<HorizontalScrollMetrics, "clientWidth" | "scrollWidth">,
): number {
  return Math.max(0, metrics.scrollWidth - metrics.clientWidth);
}

/**
 * Returns distance from inline-start. Chromium exposes RTL scrollLeft as zero
 * at inline-start and negative values while moving toward inline-end.
 */
export function getLogicalHorizontalScrollOffset(
  metrics: HorizontalScrollMetrics,
  direction: TextDirection,
): number {
  const maximum = getMaximumHorizontalScroll(metrics);
  const rawOffset =
    direction === "rtl" ? -metrics.scrollLeft : metrics.scrollLeft;
  return Math.min(maximum, Math.max(0, rawOffset));
}

export function getPhysicalHorizontalScrollOffset(
  logicalOffset: number,
  metrics: Pick<HorizontalScrollMetrics, "clientWidth" | "scrollWidth">,
  direction: TextDirection,
): number {
  const maximum = getMaximumHorizontalScroll(metrics);
  const boundedOffset = Math.min(maximum, Math.max(0, logicalOffset));
  return direction === "rtl" ? -boundedOffset : boundedOffset;
}

export function getLogicalForwardDragDistance(
  startClientX: number,
  currentClientX: number,
  direction: TextDirection,
): number {
  const physicalLeftwardDistance = startClientX - currentClientX;
  return direction === "rtl"
    ? -physicalLeftwardDistance
    : physicalLeftwardDistance;
}
