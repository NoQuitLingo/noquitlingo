import { describe, expect, it } from "vitest";

import { getReadingBenchmarkData } from "./readingBenchmarkData";
import {
  buildReadingBenchmarkDataReport,
  buildReadingBenchmarkScrollRunComparisonReport,
  buildReadingBenchmarkProfileReport,
  type ReadingBenchmarkScrollRunStats,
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
      corpusVariant: "baseline",
      repeatCount: 1,
      renderMode: "viewport",
      articleSentences: 228,
      lookupLogs: 117,
      collocationSentenceCount: 228,
      collocationCount: 771,
      emptyCollocationSentences: 5,
    });
  });

  it("includes long corpus identifiers in data reports", () => {
    const data = getReadingBenchmarkData({ repeatCount: 4 });

    expect(
      buildReadingBenchmarkDataReport({
        data,
        nodeCount: 728,
        renderMode: "viewport",
      }),
    ).toMatchObject({
      corpusVariant: "repeat-4x",
      repeatCount: 4,
      articleSentences: 912,
      articleBlocks: 284,
      renderNodes: 728,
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

  it("compares two scroll-run reports with signed deltas", () => {
    const baseline: ReadingBenchmarkScrollRunStats = {
      runId: 1,
      direction: "down",
      durationMs: 1000,
      startOffsetY: 10,
      endOffsetY: 210,
      deltaY: 200,
      startVisibleSentence: 2,
      endVisibleSentence: 9,
      startItemRange: {
        firstIndex: 1,
        lastIndex: 5,
        sentenceStartIndex: 2,
        sentenceEndIndex: 9,
      },
      endItemRange: {
        firstIndex: 3,
        lastIndex: 8,
        sentenceStartIndex: 6,
        sentenceEndIndex: 12,
      },
      profileStats: {
        commitCount: 3,
        mountActualMs: null,
        lastActualMs: 8,
        maxActualMs: 12,
        averageActualMs: 9,
        lastBaseMs: 44,
      },
      eventCounts: { scroll: 8, tap: 1, "cell-layout": 2 },
      layoutShiftCount: 2,
      maxAbsDeltaY: 4,
      maxAbsDeltaHeight: 10,
      lightweightRows: 5,
      hydratedRows: 2,
      tapCommits: 1,
      tapCancels: 0,
    };
    const candidate: ReadingBenchmarkScrollRunStats = {
      ...baseline,
      runId: 2,
      durationMs: 1180,
      deltaY: 260,
      endVisibleSentence: 13,
      profileStats: {
        ...baseline.profileStats,
        commitCount: 5,
        maxActualMs: 16,
        averageActualMs: 11.5,
      },
      eventCounts: { scroll: 11, tap: 4, "cell-layout": 1 },
      layoutShiftCount: 1,
      hydratedRows: 4,
      tapCommits: 2,
      tapCancels: 2,
    };

    expect(
      buildReadingBenchmarkScrollRunComparisonReport({ baseline, candidate }),
    ).toEqual({
      baselineRunId: 1,
      candidateRunId: 2,
      direction: "down",
      durationMsDelta: 180,
      deltaYDelta: 60,
      visibleSentenceDelta: 4,
      layoutShiftCountDelta: -1,
      hydratedRowsDelta: 2,
      tapCommitsDelta: 1,
      tapCancelsDelta: 2,
      profileMaxActualMsDelta: 4,
      profileAverageActualMsDelta: 2.5,
      profileCommitCountDelta: 2,
      eventCountDeltas: { "cell-layout": -1, scroll: 3, tap: 3 },
    });
  });
});
