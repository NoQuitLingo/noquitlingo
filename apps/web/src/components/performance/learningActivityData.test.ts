import { describe, expect, it } from "vitest";

import {
  buildLearningTrendsCsv,
  selectLearningActivityDailyData,
} from "./learningActivityData";

const csvHeaders = [
  "Period",
  "Total (min)",
  "Reading (min)",
  "Visual Reading (min)",
  "YouTube (min)",
  "Sentence (min)",
  "Voice (min)",
  "Review (min)",
  "Podcast Playback (min)",
  "Podcast Intensive Listening (min)",
] as const;

describe("selectLearningActivityDailyData", () => {
  it("exports ten columns with one merged Review value", () => {
    const csv = buildLearningTrendsCsv(
      [
        {
          date: "2026-08-23",
          total: 180,
          reading: 0,
          visual_reading: 0,
          youtube: 0,
          sentence_study: 0,
          voice: 0,
          sentence_review: 60,
          article_review: 120,
          review: 180,
          podcast_normal: 0,
          podcast_intensive: 0,
        },
      ],
      csvHeaders,
    );

    const [header, row] = csv.split("\n");
    expect(header?.split(",")).toHaveLength(10);
    expect(row?.split(",")).toHaveLength(10);
    expect(header).toContain("Review (min)");
    expect(header).not.toContain("Sentence Review");
    expect(header).not.toContain("Article Review");
  });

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
