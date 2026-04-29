import { describe, expect, it } from "vitest";

import { selectLearningActivityDailyData } from "./learningActivityData";

describe("selectLearningActivityDailyData", () => {
  it("does not fall back to aggregated trend buckets", () => {
    expect(
      selectLearningActivityDailyData({
        contributionDaily: [],
        trendDaily: [
          {
            date: "2026-04-01",
            label: "2026-04",
            total: 120,
            reading: 60,
            sentence_study: 60,
            voice: 0,
          },
        ],
      }),
    ).toEqual([]);
  });
});
