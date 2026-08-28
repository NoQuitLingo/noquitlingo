import { describe, expect, it } from "vitest";

import {
  buildLearningActivityScale,
  getLearningActivityLevel,
} from "./learningActivityScale";

describe("learning activity scale", () => {
  it("spreads high-activity days across relative quartiles", () => {
    const scale = buildLearningActivityScale([0, 95 * 60, 120 * 60, 180 * 60]);

    expect(scale.mode).toBe("relative");
    expect(getLearningActivityLevel(0, scale)).toBe(0);
    expect(
      new Set(
        [95, 120, 180].map((minutes) =>
          getLearningActivityLevel(minutes * 60, scale),
        ),
      ).size,
    ).toBeGreaterThan(1);
    expect(getLearningActivityLevel(95 * 60, scale)).toBe(1);
    expect(getLearningActivityLevel(120 * 60, scale)).toBe(2);
    expect(getLearningActivityLevel(180 * 60, scale)).toBe(4);
  });

  it("excludes zero and invalid totals from the active-day distribution", () => {
    const withoutEmptyDays = buildLearningActivityScale([
      15 * 60,
      30 * 60,
      45 * 60,
      60 * 60,
    ]);
    const withEmptyDays = buildLearningActivityScale([
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -60,
      0,
      0,
      15 * 60,
      30 * 60,
      45 * 60,
      60 * 60,
    ]);

    expect(withEmptyDays).toEqual(withoutEmptyDays);
  });

  it("uses one honest shade when every active day has the same duration", () => {
    const scale = buildLearningActivityScale([120 * 60, 120 * 60, 120 * 60]);

    expect(scale.mode).toBe("uniform");
    expect(getLearningActivityLevel(120 * 60, scale)).toBe(4);
  });

  it("calculates quartile thresholds for the active-day distribution", () => {
    const scale = buildLearningActivityScale([
      15 * 60,
      30 * 60,
      45 * 60,
      60 * 60,
    ]);

    expect(scale).toEqual({
      mode: "relative",
      thresholds: [26, 38, 49],
    });
  });
});
