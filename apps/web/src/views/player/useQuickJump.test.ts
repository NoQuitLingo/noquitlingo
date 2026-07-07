import { describe, expect, it } from "vitest";

import {
  buildQuickJumpLabels,
  layoutQuickJumpBadges,
  sortQuickJumpTargetsByVisualPosition,
  type QuickJumpLayoutTarget,
  type QuickJumpRect,
} from "./useQuickJump";

const rect = (
  left: number,
  top: number,
  width = 28,
  height = 18,
): QuickJumpRect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

describe("buildQuickJumpLabels", () => {
  it("uses home-row labels first, then two-key labels", () => {
    const labels = buildQuickJumpLabels(28);

    expect(labels.slice(0, 4)).toEqual(["a", "s", "d", "f"]);
    expect(labels[24]).toBe("m");
    expect(labels.slice(25)).toEqual(["aa", "as", "ad"]);
  });
});

describe("sortQuickJumpTargetsByVisualPosition", () => {
  it("orders targets by visual rows, then left-to-right within a row", () => {
    const ordered = sortQuickJumpTargetsByVisualPosition([
      { id: "second-row", rect: rect(20, 54) },
      { id: "first-row-right", rect: rect(120, 12) },
      { id: "first-row-left", rect: rect(40, 10) },
      { id: "third-row", rect: rect(10, 92) },
    ]);

    expect(ordered.map((target) => target.id)).toEqual([
      "first-row-left",
      "first-row-right",
      "second-row",
      "third-row",
    ]);
  });
});

describe("layoutQuickJumpBadges", () => {
  const target = (
    id: string,
    label: string,
    targetRect: QuickJumpRect,
  ): QuickJumpLayoutTarget => ({
    id,
    label,
    rect: targetRect,
    isSelected: false,
    isCollocation: false,
  });

  it("places every badge above its target instead of covering the target text", () => {
    const targets = [
      target("upper-a", "a", rect(32, 100, 24, 18)),
      target("upper-s", "s", rect(58, 100, 24, 18)),
      target("lower-d", "d", rect(32, 150, 24, 18)),
      target("lower-f", "f", rect(58, 150, 24, 18)),
    ];
    const badges = layoutQuickJumpBadges(
      targets,
      480,
    );

    for (const target of targets) {
      const badge = badges.find((item) => item.id === target.id);
      expect(badge).toBeDefined();
      expect((badge?.y ?? Infinity) + 18).toBeLessThanOrEqual(
        target.rect.top,
      );
    }
  });
});
