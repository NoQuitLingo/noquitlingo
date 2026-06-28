import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  getPerformanceWindowDays,
  PERFORMANCE_GRANULARITY_OPTIONS,
} from "@lumoralingo/shared";

describe("performance granularity helpers", () => {
  it("maps granularity options to the default reporting windows", () => {
    expect(getPerformanceWindowDays("day")).toBe(30);
    expect(getPerformanceWindowDays("week")).toBe(84);
    expect(getPerformanceWindowDays("month")).toBe(365);
  });

  it("exposes the selector labels in display order", () => {
    expect(PERFORMANCE_GRANULARITY_OPTIONS.map((option) => option.label)).toEqual(
      ["Day", "Week", "Month"],
    );
  });

  it("does not render the Memory Curve card in the performance report", () => {
    const performanceReportSource = readFileSync(
      fileURLToPath(new URL("./PerformanceReport.tsx", import.meta.url)),
      "utf8",
    );

    expect(performanceReportSource).not.toContain('title="Memory Curve"');
  });
});
