import { describe, expect, it } from "vitest";
import { getMiniPlayerDockPose } from "./miniPlayerDockGeometry";
import {
  getMiniPlayerEdgeRipple,
  type MiniPlayerLiquidPose,
} from "./miniPlayerLiquidGeometry";

const docked = getMiniPlayerDockPose(390, 58, 1, true);
const pose: MiniPlayerLiquidPose = {
  ...docked,
  halfWidth: docked.size / 2,
  halfHeight: docked.size / 2,
  radiusX: docked.radius,
  radiusY: docked.radius,
};

function bounds(path: string) {
  const values = path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
  const xs = values.filter((_, index) => index % 2 === 0);
  const ys = values.filter((_, index) => index % 2 === 1);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  };
}

describe("mini-player edge ripple", () => {
  it("makes a firm impact broader and deeper while retaining a softer light touch", () => {
    const firm = bounds(getMiniPlayerEdgeRipple(pose, 105, 1));
    const light = bounds(getMiniPlayerEdgeRipple(pose, 105, 0));
    // Roughly 9pt inward at peak, over 300pt of edge; the cover stays 56pt.
    expect(390 - firm.left).toBeGreaterThan(8);
    expect(390 - firm.left).toBeLessThan(9);
    expect(firm.bottom - firm.top).toBeGreaterThan(300);
    expect(firm.top).toBeGreaterThanOrEqual(-128);
    expect(firm.bottom).toBeLessThanOrEqual(186);
    expect(390 - light.left).toBeLessThan(4);
  });

  it("retires the finite ripple and never draws against an inset edge", () => {
    expect(getMiniPlayerEdgeRipple(pose, 820, 1)).toBe("");
    expect(
      getMiniPlayerEdgeRipple({ ...pose, atScreenEdge: false }, 105, 1),
    ).toBe("");
  });
});
