import { describe, expect, it } from "vitest";

import {
  getLogicalForwardDragDistance,
  getLogicalHorizontalScrollOffset,
  getMaximumHorizontalScroll,
  getPhysicalHorizontalScrollOffset,
} from "./logicalHorizontalScroll";

const metrics = { clientWidth: 300, scrollWidth: 900 };

describe("logical horizontal scrolling", () => {
  it("normalizes Chromium LTR and RTL offsets from inline-start", () => {
    expect(getMaximumHorizontalScroll(metrics)).toBe(600);
    expect(
      getLogicalHorizontalScrollOffset({ ...metrics, scrollLeft: 240 }, "ltr"),
    ).toBe(240);
    expect(
      getLogicalHorizontalScrollOffset({ ...metrics, scrollLeft: -240 }, "rtl"),
    ).toBe(240);
  });

  it("converts bounded logical offsets back to browser coordinates", () => {
    expect(getPhysicalHorizontalScrollOffset(240, metrics, "ltr")).toBe(240);
    expect(getPhysicalHorizontalScrollOffset(240, metrics, "rtl")).toBe(-240);
    expect(getPhysicalHorizontalScrollOffset(900, metrics, "rtl")).toBe(-600);
  });

  it("treats drag toward inline-end as forward in either direction", () => {
    expect(getLogicalForwardDragDistance(240, 180, "ltr")).toBe(60);
    expect(getLogicalForwardDragDistance(180, 240, "rtl")).toBe(60);
  });
});
