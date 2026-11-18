import { describe, expect, it } from "vitest";

import {
  getPerformanceWindowDays,
  PERFORMANCE_GRANULARITY_OPTIONS,
} from "./performanceGranularity";

describe("performance granularity helpers", () => {
  it("maps granularity options to the default reporting windows", () => {
    expect(getPerformanceWindowDays("day")).toBe(30);
    expect(getPerformanceWindowDays("week")).toBe(84);
    expect(getPerformanceWindowDays("month")).toBe(365);
  });

  it("keeps the selector contract locale-neutral and in display order", () => {
    expect(PERFORMANCE_GRANULARITY_OPTIONS).toEqual([
      { value: "day", windowDays: 30 },
      { value: "week", windowDays: 84 },
      { value: "month", windowDays: 365 },
    ]);
  });
});
