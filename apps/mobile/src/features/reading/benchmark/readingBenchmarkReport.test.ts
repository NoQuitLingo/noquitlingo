import { describe, expect, it } from "vitest";

import { getReadingBenchmarkData } from "./readingBenchmarkData";
import {
  buildReadingBenchmarkDataReport,
  buildReadingBenchmarkScrollRunComparisonReport,
  buildReadingBenchmarkProfileReport,
  buildReadingBenchmarkReplayStepReport,
  summarizeReadingBenchmarkRenderWindow,
  summarizeReadingBenchmarkReplaySteps,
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
      renderWindow: {
        sampleCount: 2,
        rangeChangeCount: 1,
        firstIndexMoves: 1,
        lastIndexMoves: 1,
        minFirstIndex: 1,
        maxLastIndex: 8,
        maxVisibleItems: 6,
        maxVisibleSentences: 7,
        itemSpanDelta: 0,
        sentenceSpanDelta: 0,
      },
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

  it("summarizes deterministic replay drift for logcat comparison", () => {
    const steps = [
      buildReadingBenchmarkReplayStepReport({
        replayId: 1,
        stepIndex: 0,
        targetSentenceIndex: 0,
        finalVisibleSentence: 0,
        finalItemRange: {
          firstIndex: 0,
          lastIndex: 5,
          sentenceStartIndex: 0,
          sentenceEndIndex: 12,
        },
        durationMs: 120,
      }),
      buildReadingBenchmarkReplayStepReport({
        replayId: 1,
        stepIndex: 1,
        targetSentenceIndex: 90,
        finalVisibleSentence: 93,
        finalItemRange: {
          firstIndex: 30,
          lastIndex: 35,
          sentenceStartIndex: 88,
          sentenceEndIndex: 99,
        },
        durationMs: 240,
      }),
      buildReadingBenchmarkReplayStepReport({
        replayId: 1,
        stepIndex: 2,
        targetSentenceIndex: 180,
        finalVisibleSentence: null,
        finalItemRange: {
          firstIndex: null,
          lastIndex: null,
          sentenceStartIndex: null,
          sentenceEndIndex: null,
        },
        durationMs: 360,
      }),
    ];

    expect(summarizeReadingBenchmarkReplaySteps({ replayId: 1, steps })).toEqual({
      replayId: 1,
      stepCount: 3,
      settledCount: 2,
      missedCount: 1,
      maxAbsSentenceDelta: 3,
      averageAbsSentenceDelta: 1.5,
      totalDurationMs: 720,
      slowestStepDurationMs: 360,
    });
  });

  it("summarizes render window movement across viewable range samples", () => {
    expect(
      summarizeReadingBenchmarkRenderWindow([
        {
          firstIndex: 2,
          lastIndex: 7,
          sentenceStartIndex: 4,
          sentenceEndIndex: 18,
        },
        {
          firstIndex: 3,
          lastIndex: 9,
          sentenceStartIndex: 7,
          sentenceEndIndex: 25,
        },
        {
          firstIndex: 5,
          lastIndex: 11,
          sentenceStartIndex: 12,
          sentenceEndIndex: 31,
        },
      ]),
    ).toEqual({
      sampleCount: 3,
      rangeChangeCount: 2,
      firstIndexMoves: 2,
      lastIndexMoves: 2,
      minFirstIndex: 2,
      maxLastIndex: 11,
      maxVisibleItems: 7,
      maxVisibleSentences: 20,
      itemSpanDelta: 1,
      sentenceSpanDelta: 5,
    });
  });
});
