import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildLearningTrendsCsv } from "./learningActivityData";

describe("PerformanceReport", () => {
  it("does not render a Visual Reading summary panel on the Stats page", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PerformanceReport.tsx"),
      "utf8",
    );

    expect(source).not.toContain('title="Visual Reading"');
  });

  it("does not render the Problem Distribution panel on the Stats page", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PerformanceReport.tsx"),
      "utf8",
    );

    expect(source).not.toContain('title="Problem Distribution"');
  });

  it("exports a backward-compatible YouTube study-time column", () => {
    const csv = buildLearningTrendsCsv([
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
    ]);

    expect(csv.split("\n")).toEqual([
      "Period,Total (min),Reading (min),Visual Reading (min),YouTube (min),Sentence (min),Voice (min),Review (min),Podcast Normal (min),Podcast Intensive (min)",
      "2026-07-25,11,1,2,3,1,1,1,1,1",
      "2026-07-26,1,1,0,0,0,0,0,0,0",
    ]);
  });

  it("keeps stats section headers icon-free and Export icon-only", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "PerformanceReport.tsx"),
      "utf8",
    );

    expect(source).not.toContain('title="Learning Trends"\n                  icon=');
    expect(source).not.toContain('title="Learning Activity" icon=');
    expect(source).not.toContain('title="Podcast Listening Ranking" icon=');
    expect(source).toContain('aria-label="Export Learning Trends"');
    expect(source).not.toContain("Export\n                    </button>");
  });
});
