import { describe, expect, it } from "vitest";

import { getReadingBenchmarkData } from "./readingBenchmarkData";
import {
  buildReadingBenchmarkDataReport,
  buildReadingBenchmarkProfileReport,
} from "./readingBenchmarkReport";

describe("reading benchmark report", () => {
  it("formats full fixture coverage for adb logcat capture", () => {
    const data = getReadingBenchmarkData();

    expect(
      buildReadingBenchmarkDataReport({
        data,
        nodeCount: 182,
        renderMode: "viewport",
      }),
    ).toMatchObject({
      renderMode: "viewport",
      articleSentences: 228,
      lookupLogs: 117,
      collocationSentenceCount: 228,
      collocationCount: 771,
      emptyCollocationSentences: 5,
    });
  });

  it("formats profiler stats without rounding away raw timings", () => {
    expect(
      buildReadingBenchmarkProfileReport({
        renderMode: "viewport",
        profileStats: {
          commitCount: 2,
          mountActualMs: 12.345,
          lastActualMs: 3.21,
          maxActualMs: 12.345,
          averageActualMs: 7.777,
          lastBaseMs: 44.5,
        },
      }),
    ).toMatchObject({
      renderMode: "viewport",
      commitCount: 2,
      mountActualMs: 12.345,
      lastBaseMs: 44.5,
    });
  });
});
