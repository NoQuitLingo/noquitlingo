import { describe, expect, it } from "vitest";

import { buildLearningTrendsCsv } from "./learningActivityData";

describe("PerformanceReport", () => {
  it("exports a backward-compatible YouTube study-time column", () => {
    const csv = buildLearningTrendsCsv(
      [
        {
          date: "2026-07-25",
          total: 660,
          reading: 60,
          visual_reading: 120,
          youtube: 180,
          sentence_study: 60,
          voice: 60,
          review: 60,
          podcast_normal: 60,
          podcast_intensive: 60,
        },
        {
          date: "2026-07-26",
          total: 60,
          reading: 60,
          sentence_study: 0,
          voice: 0,
        },
      ],
      [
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
      ],
    );

    expect(csv.split("\n")).toEqual([
      "Period,Total (min),Reading (min),Visual Reading (min),YouTube (min),Sentence (min),Voice (min),Review (min),Podcast Playback (min),Podcast Intensive Listening (min)",
      "2026-07-25,11,1,2,3,1,1,1,1,1",
      "2026-07-26,1,1,0,0,0,0,0,0,0",
    ]);
  });
});
