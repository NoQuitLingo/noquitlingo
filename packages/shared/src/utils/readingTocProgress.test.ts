import { describe, expect, it } from "vitest";

import { buildReadingTocProgressBySourceId } from "./readingTocProgress";

describe("buildReadingTocProgressBySourceId", () => {
  it("uses the strongest available progress values for each source", () => {
    expect(
      buildReadingTocProgressBySourceId([
        {
          source_id: "epub:book:2",
          status: "in_progress",
          sentence_count: 20,
          progress_total: 30,
          content_progress: { current_index: 9, total: 40 },
          reading_progress: { current_index: 12, total: 50 },
        },
      ]),
    ).toEqual({
      "epub:book:2": {
        status: "in_progress",
        progressPercent: 24,
      },
    });
  });

  it("trims source ids, clamps percentages, and skips missing ids", () => {
    expect(
      buildReadingTocProgressBySourceId([
        {
          source_id: " epub:book:3 ",
          status: "completed",
          content_progress: { current_index: 11, total: 10 },
        },
        {
          source_id: "epub:book:4",
          status: "not_started",
        },
        { source_id: "  ", status: "in_progress" },
        { source_id: null, status: "in_progress" },
      ]),
    ).toEqual({
      "epub:book:3": {
        status: "completed",
        progressPercent: 100,
      },
      "epub:book:4": {
        status: "not_started",
        progressPercent: null,
      },
    });
  });
});
