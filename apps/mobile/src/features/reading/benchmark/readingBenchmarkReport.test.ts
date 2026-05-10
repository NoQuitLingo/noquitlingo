import { describe, expect, it } from "vitest";

import { getReadingBenchmarkData } from "./readingBenchmarkData";
import {
  buildReadingBenchmarkDataReport,
  buildReadingBenchmarkEventReport,
  buildReadingBenchmarkHealthReport,
  buildReadingBenchmarkProfileReport,
  buildReadingBenchmarkReplayStepReport,
  buildReadingBenchmarkScrollRunComparisonReport,
  buildReadingBenchmarkScrollRunReport,
  summarizeReadingBenchmarkBackgroundLoading,
  summarizeReadingBenchmarkLayoutShift,
  summarizeReadingBenchmarkRenderWindow,
  summarizeReadingBenchmarkReplaySteps,
  summarizeReadingBenchmarkRuntimeHealth,
  summarizeReadingBenchmarkTapDelivery,
  summarizeReadingBenchmarkTapEvents,
  type ReadingBenchmarkScrollRunStats,
} from "./readingBenchmarkReport";
import type { NativeReadingBenchmarkEvent } from "../native/types";

const emptyRenderWindow = {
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
};

const emptyTapSummary = {
  pressOutCommits: 0,
  pressOutCancels: 0,
  commits: 0,
  duplicateSuppressions: 0,
  cancelReasons: {
    dragging: 0,
    duration: 0,
    moved: 0,
    differentToken: 0,
    unknown: 0,
  },
  durationMs: { count: 0, average: null, max: null },
  movePx: { count: 0, average: null, max: null },
  draggingCancels: 0,
  nearScrollCancels: 0,
  staleDraggingPressOutCommits: 0,
};

describe("reading benchmark report", () => {
  it("formats full fixture coverage for adb logcat capture", () => {
    const data = getReadingBenchmarkData();

    expect(
      buildReadingBenchmarkDataReport({
        captureId: "rb-test-capture",
        data,
        nodeCount: 182,
        renderMode: "viewport",
      }),
    ).toMatchObject({
      captureId: "rb-test-capture",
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
        captureId: "rb-test-capture",
        data,
        nodeCount: 728,
        renderMode: "viewport",
      }),
    ).toMatchObject({
      captureId: "rb-test-capture",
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
        captureId: "rb-test-capture",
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
      captureId: "rb-test-capture",
      renderMode: "viewport",
      commitCount: 2,
      mountActualMs: 12.345,
      lastBaseMs: 44.5,
    });
  });

  it("marks the bundled benchmark fixture healthy for route smoke captures", () => {
    const data = getReadingBenchmarkData();
    const dataReport = buildReadingBenchmarkDataReport({
      captureId: "rb-test-capture",
      data,
      nodeCount: 182,
      renderMode: "viewport",
    });

    expect(buildReadingBenchmarkHealthReport({ dataReport })).toMatchObject({
      status: "pass",
      failedCheckCount: 0,
      checks: expect.arrayContaining([
        expect.objectContaining({ name: "article-sentences", ok: true }),
        expect.objectContaining({ name: "lookup-logs", ok: true }),
        expect.objectContaining({ name: "collocation-coverage", ok: true }),
      ]),
      recommendations: [],
    });
  });

  it("keeps repeated long corpus captures healthy when baseline fixture coverage is complete", () => {
    const data = getReadingBenchmarkData({ repeatCount: 4 });
    const dataReport = buildReadingBenchmarkDataReport({
      captureId: "rb-test-capture",
      data,
      nodeCount: 540,
      renderMode: "viewport",
    });

    expect(buildReadingBenchmarkHealthReport({ dataReport })).toMatchObject({
      status: "pass",
      failedCheckCount: 0,
      checks: expect.arrayContaining([
        expect.objectContaining({ name: "collocation-coverage", ok: true }),
      ]),
      recommendations: [],
    });
  });

  it("returns actionable warnings when fixture observability is too small", () => {
    expect(
      buildReadingBenchmarkHealthReport({
        dataReport: {
          captureId: "rb-tiny",
          sourceId: "benchmark:tiny",
          title: "Tiny fixture",
          corpusVariant: "tiny",
          repeatCount: 1,
          renderMode: "viewport",
          articleSentences: 24,
          articleBlocks: 8,
          renderNodes: 18,
          lookupLogs: 4,
          lookupItems: 4,
          masteredLookupTexts: 0,
          collocationSentenceCount: 10,
          collocationCount: 12,
          emptyCollocationSentences: 14,
        },
      }),
    ).toMatchObject({
      status: "warn",
      failedCheckCount: 5,
      checks: expect.arrayContaining([
        expect.objectContaining({ name: "article-sentences", ok: false }),
        expect.objectContaining({ name: "render-nodes", ok: false }),
        expect.objectContaining({ name: "lookup-logs", ok: false }),
        expect.objectContaining({ name: "collocation-coverage", ok: false }),
        expect.objectContaining({
          name: "empty-collocation-sentences",
          ok: false,
        }),
      ]),
      recommendations: expect.arrayContaining([
        "Regenerate or inspect the benchmark fixture before comparing performance branches.",
      ]),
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
      renderWindow: emptyRenderWindow,
      lightweightRows: 5,
      hydratedRows: 2,
      tapCommits: 1,
      tapCancels: 0,
      tapSummary: { ...emptyTapSummary, commits: 1 },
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

  it("summarizes tap latency and cancellation reasons", () => {
    expect(
      summarizeReadingBenchmarkTapEvents([
        {
          type: "tap",
          phase: "press-out-commit",
          sentenceIndex: 1,
          lookupText: "focus",
          wordIndex: 0,
          tokenIndex: 0,
          durationMs: 52,
          movePx: 1.5,
          isDragging: false,
          isMomentum: false,
          sinceScrollEndMs: 300,
          sinceMomentumEndMs: null,
        },
        {
          type: "tap",
          phase: "commit",
          sentenceIndex: 1,
          lookupText: "focus",
          wordIndex: 0,
          tokenIndex: 0,
          durationMs: null,
          movePx: null,
          isDragging: false,
          isMomentum: false,
          sinceScrollEndMs: 302,
          sinceMomentumEndMs: null,
        },
        {
          type: "tap",
          phase: "press-out-cancel",
          sentenceIndex: 2,
          lookupText: "trend",
          wordIndex: 4,
          tokenIndex: 4,
          durationMs: 410,
          movePx: 22,
          isDragging: true,
          isMomentum: false,
          sinceScrollEndMs: 12,
          sinceMomentumEndMs: null,
          cancelReason: "moved",
        },
        {
          type: "tap",
          phase: "press-out-cancel",
          sentenceIndex: 3,
          lookupText: "in academia",
          wordIndex: 1,
          tokenIndex: 1,
          durationMs: 180,
          movePx: 4,
          isDragging: true,
          isMomentum: false,
          sinceScrollEndMs: 0,
          sinceMomentumEndMs: null,
          cancelReason: "dragging",
        },
      ]),
    ).toEqual({
      pressOutCommits: 1,
      pressOutCancels: 2,
      commits: 1,
      duplicateSuppressions: 0,
      cancelReasons: {
        dragging: 1,
        duration: 0,
        moved: 1,
        differentToken: 0,
        unknown: 0,
      },
      durationMs: {
        count: 3,
        average: 214,
        max: 410,
      },
      movePx: {
        count: 3,
        average: 9.166666666666666,
        max: 22,
      },
      draggingCancels: 2,
      nearScrollCancels: 2,
      staleDraggingPressOutCommits: 0,
    });
  });

  it("summarizes runtime heartbeat and scroll event gaps", () => {
    const events: NativeReadingBenchmarkEvent[] = [
      {
        type: "js-heartbeat",
        lagMs: 12,
        isScrolling: false,
        pendingBackgroundUpdates: 0,
        eventTimeMs: 0,
      },
      {
        type: "scroll",
        offsetY: 0,
        direction: "down",
        viewportHeight: 600,
        contentHeight: 2400,
        activeSentenceIndex: 1,
        eventTimeMs: 100,
      },
      {
        type: "js-heartbeat",
        lagMs: 155,
        isScrolling: true,
        pendingBackgroundUpdates: 4,
        eventTimeMs: 180,
      },
      {
        type: "scroll",
        offsetY: 140,
        direction: "down",
        viewportHeight: 600,
        contentHeight: 2400,
        activeSentenceIndex: 4,
        eventTimeMs: 420,
      },
    ];

    expect(summarizeReadingBenchmarkRuntimeHealth(events)).toEqual({
      jsHeartbeatCount: 2,
      activeScrollingHeartbeatCount: 1,
      maxJsLagMs: 155,
      averageJsLagMs: 83.5,
      jsLagOver100msCount: 1,
      maxPendingBackgroundUpdates: 4,
      scrollEventCount: 2,
      scrollTimestampedEventCount: 2,
      maxScrollEventGapMs: 320,
      scrollGapOver250msCount: 1,
    });
  });

  it("summarizes background loading batches", () => {
    const events: NativeReadingBenchmarkEvent[] = [
      {
        type: "background-load-start",
        batchId: null,
        sentenceCount: 40,
        listenerCount: 0,
        pendingBatchCount: 2,
        delayMs: 0,
        cpuBurnMs: 0,
        reason: "async-burst",
      },
      {
        type: "background-load-batch",
        batchId: 1,
        sentenceCount: 20,
        listenerCount: 3,
        pendingBatchCount: 1,
        delayMs: 40,
        cpuBurnMs: 18,
        reason: "async-burst",
      },
      {
        type: "background-load-batch",
        batchId: 2,
        sentenceCount: 20,
        listenerCount: 5,
        pendingBatchCount: 0,
        delayMs: 80,
        cpuBurnMs: 24,
        reason: "async-burst",
      },
      {
        type: "background-load-end",
        batchId: null,
        sentenceCount: 40,
        listenerCount: 8,
        pendingBatchCount: 0,
        delayMs: 0,
        cpuBurnMs: 0,
        reason: "async-burst",
      },
    ];

    expect(summarizeReadingBenchmarkBackgroundLoading(events)).toEqual({
      startCount: 1,
      batchCount: 2,
      endCount: 1,
      totalPublishedSentences: 40,
      totalListenerNotifications: 8,
      maxPendingBatchCount: 2,
      totalCpuBurnMs: 42,
      maxCpuBurnMs: 24,
      reasons: { "async-burst": 4 },
    });
  });

  it("classifies layout shifts by viewport position", () => {
    const base = {
      type: "cell-layout" as const,
      itemIndex: 1,
      nodeKind: "paragraph" as const,
      y: 0,
      height: 100,
      previousY: 0,
      previousHeight: 100,
      sentenceStartIndex: 0,
      sentenceEndIndex: 3,
      viewportTop: 100,
      viewportBottom: 700,
      contentHeight: 2000,
      activeSentenceIndex: 2,
    };
    const events: NativeReadingBenchmarkEvent[] = [
      { ...base, deltaY: 8, deltaHeight: 0, positionRelativeToViewport: "above" },
      {
        ...base,
        itemIndex: 2,
        deltaY: -4,
        deltaHeight: 12,
        positionRelativeToViewport: "inside",
      },
      {
        ...base,
        itemIndex: 3,
        deltaY: 0.5,
        deltaHeight: 0,
        positionRelativeToViewport: "below",
      },
    ];

    expect(summarizeReadingBenchmarkLayoutShift(events)).toEqual({
      cellLayoutCount: 3,
      shiftCount: 2,
      aboveViewportShiftCount: 1,
      insideViewportShiftCount: 1,
      belowViewportShiftCount: 0,
      unknownViewportShiftCount: 0,
      totalAbsDeltaYPx: 12,
      totalAbsDeltaHeightPx: 12,
      maxAbsDeltaYPx: 8,
      maxAbsDeltaHeightPx: 12,
      absDeltaYPxByPosition: {
        above: 8,
        inside: 4,
        below: 0,
        unknown: 0,
      },
    });
  });

  it("summarizes tap delivery to lookup handlers", () => {
    const tapBase = {
      type: "tap" as const,
      sentenceIndex: 4,
      lookupText: "focus",
      wordIndex: 0,
      tokenIndex: 0,
      durationMs: null,
      movePx: null,
      isDragging: false,
      isMomentum: false,
      sinceScrollEndMs: 240,
      sinceMomentumEndMs: null,
    };
    const handlerBase = {
      sentenceIndex: 4,
      lookupText: "focus",
      handlerDurationMs: null,
      isDragging: false,
      isMomentum: false,
      sinceScrollEndMs: 240,
      sinceMomentumEndMs: null,
    };
    const events: NativeReadingBenchmarkEvent[] = [
      { ...tapBase, phase: "press-out-commit", durationMs: 80, eventTimeMs: 100 },
      { ...tapBase, phase: "commit", eventTimeMs: 112 },
      { ...handlerBase, type: "lookup-handler-start", eventTimeMs: 130 },
      {
        ...handlerBase,
        type: "lookup-handler-end",
        handlerDurationMs: 22,
        eventTimeMs: 152,
      },
      {
        ...tapBase,
        sentenceIndex: 5,
        lookupText: "missed",
        phase: "commit",
        eventTimeMs: 200,
      },
    ];

    expect(summarizeReadingBenchmarkTapDelivery(events)).toEqual({
      pressOutCommits: 1,
      tapCommits: 2,
      lookupHandlerStartCount: 1,
      lookupHandlerEndCount: 1,
      matchedTapHandlerCount: 1,
      tapWithoutHandlerCount: 1,
      staleDraggingPressOutCommits: 0,
      maxTapToHandlerLatencyMs: 18,
      averageTapToHandlerLatencyMs: 18,
      handlerDurationMs: { count: 1, average: 22, max: 22 },
    });
  });

  it("counts stale drag fallback commits in tap delivery summaries", () => {
    const events: NativeReadingBenchmarkEvent[] = [
      {
        type: "tap",
        phase: "press-out-commit",
        sentenceIndex: 4,
        lookupText: "focus",
        wordIndex: 0,
        tokenIndex: 0,
        durationMs: 72,
        movePx: 1,
        dragState: "stale",
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 220,
        eventTimeMs: 100,
      },
      {
        type: "tap",
        phase: "commit",
        sentenceIndex: 4,
        lookupText: "focus",
        wordIndex: 0,
        tokenIndex: 0,
        durationMs: null,
        movePx: null,
        dragState: "stale",
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 221,
        eventTimeMs: 101,
      },
      {
        type: "lookup-handler-start",
        sentenceIndex: 4,
        lookupText: "focus",
        handlerDurationMs: null,
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 222,
        eventTimeMs: 102,
      },
    ];

    expect(
      summarizeReadingBenchmarkTapEvents(
        events.filter(
          (event): event is Extract<NativeReadingBenchmarkEvent, { type: "tap" }> =>
            event.type === "tap",
        ),
      ),
    ).toMatchObject({
      pressOutCommits: 1,
      staleDraggingPressOutCommits: 1,
    });
    expect(summarizeReadingBenchmarkTapDelivery(events)).toMatchObject({
      tapCommits: 1,
      lookupHandlerStartCount: 1,
      tapWithoutHandlerCount: 0,
      staleDraggingPressOutCommits: 1,
      maxTapToHandlerLatencyMs: 1,
    });
  });

  it("keeps capture id stable while scroll run id stays per gesture", () => {
    expect(
      buildReadingBenchmarkScrollRunReport({
        captureId: "rb-test-capture",
        run: {
          runId: 3,
          direction: "down",
          durationMs: 1200,
          startOffsetY: 10,
          endOffsetY: 90,
          deltaY: 80,
          startVisibleSentence: 1,
          endVisibleSentence: 5,
          startItemRange: {
            firstIndex: 0,
            lastIndex: 4,
            sentenceStartIndex: 1,
            sentenceEndIndex: 4,
          },
          endItemRange: {
            firstIndex: 2,
            lastIndex: 8,
            sentenceStartIndex: 3,
            sentenceEndIndex: 7,
          },
          profileStats: {
            commitCount: 1,
            mountActualMs: null,
            lastActualMs: 8,
            maxActualMs: 8,
            averageActualMs: 8,
            lastBaseMs: 20,
          },
          eventCounts: { scroll: 2 },
          layoutShiftCount: 1,
          maxAbsDeltaY: 2,
          maxAbsDeltaHeight: 0,
          renderWindow: emptyRenderWindow,
          lightweightRows: 2,
          hydratedRows: 1,
          tapCommits: 0,
          tapCancels: 0,
          tapSummary: emptyTapSummary,
        },
      }),
    ).toMatchObject({
      captureId: "rb-test-capture",
      runId: 3,
      deltaY: 80,
      eventCounts: { scroll: 2 },
    });
  });

  it("adds capture ids to individual event reports without dropping raw event fields", () => {
    expect(
      buildReadingBenchmarkEventReport({
        captureId: "rb-test-capture",
        runId: 3,
        event: {
          type: "scroll",
          offsetY: 90,
          direction: "down",
          viewportHeight: 660,
          contentHeight: 2552,
          activeSentenceIndex: 5,
        },
      }),
    ).toMatchObject({
      captureId: "rb-test-capture",
      runId: 3,
      type: "scroll",
      offsetY: 90,
      direction: "down",
    });
  });
});
