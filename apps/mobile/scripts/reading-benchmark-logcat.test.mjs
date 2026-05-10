import { describe, expect, it } from "vitest";

import {
  parseReadingBenchmarkLogcat,
  summarizeReadingBenchmarkEvents,
} from "./reading-benchmark-logcat.mjs";

describe("reading-benchmark-logcat", () => {
  it("extracts tagged JSON payloads from noisy logcat lines", () => {
    const input = [
      "05-10 12:00:00.000 I ReactNativeJS: unrelated line",
      '05-10 12:00:00.010 I ReactNativeJS: \'[ReadingBenchmark] data\', \'{"renderMode":"viewport","articleSentences":228}\'',
      '05-10 12:00:00.020 I ReactNativeJS: [ReadingBenchmark] tap {"phase":"press-out-cancel","cancelReason":"moved","isDragging":true}',
      "05-10 12:00:00.030 I ReactNativeJS: [ReadingBenchmark] malformed {not json}",
    ].join("\n");

    const result = parseReadingBenchmarkLogcat(input);

    expect(result.events).toEqual([
      {
        label: "data",
        payload: { renderMode: "viewport", articleSentences: 228 },
        lineNumber: 2,
      },
      {
        label: "tap",
        payload: {
          phase: "press-out-cancel",
          cancelReason: "moved",
          isDragging: true,
        },
        lineNumber: 3,
      },
    ]);
    expect(result.errors).toEqual([
      {
        label: "malformed",
        lineNumber: 4,
        message: expect.stringContaining("JSON"),
      },
    ]);
  });

  it("summarizes scroll runs, taps, cancellations, and layout shifts", () => {
    const events = parseReadingBenchmarkLogcat(
      [
        '[ReadingBenchmark] scroll-run {"durationMs":420,"layoutShiftCount":2,"tapCommits":1,"tapCancels":1,"eventCounts":{"layout":2,"tap":3}}',
        '[ReadingBenchmark] scroll-run {"durationMs":360,"layoutShiftCount":1,"tapCommits":0,"tapCancels":2,"eventCounts":{"layout":1,"tap":4}}',
        '[ReadingBenchmark] tap {"phase":"press-out-cancel","cancelReason":"moved"}',
        '[ReadingBenchmark] tap {"phase":"press-out-cancel","cancelReason":"long-press"}',
        '[ReadingBenchmark] tap {"phase":"commit"}',
      ].join("\n"),
    ).events;

    expect(summarizeReadingBenchmarkEvents(events)).toEqual({
      totalEvents: 5,
      labels: { "scroll-run": 2, tap: 3 },
      scrollRuns: 2,
      scrollDurationMs: { min: 360, max: 420, average: 390 },
      layoutShiftCount: 3,
      tapCommits: 2,
      tapCancels: 3,
      cancelReasons: { moved: 1, "long-press": 1 },
      eventCounts: { layout: 3, tap: 7 },
      backgroundLoadSummaries: 0,
      runtimeHealthSummaries: 0,
      tapDeliverySummaries: 0,
      realResumeSummaries: 0,
      pinnedChunkAppends: 0,
      pinnedChunkFinalMountedCount: 0,
      captures: {},
    });
  });

  it("groups new benchmark summaries by capture id", () => {
    const events = parseReadingBenchmarkLogcat(
      [
        '[ReadingBenchmark] background-load-summary {"captureId":"rb-1","mode":"async-burst","batchCount":3,"totalPublishedSentences":72}',
        '[ReadingBenchmark] runtime-health {"captureId":"rb-1","mode":"async-burst","maxJsLagMs":155,"scrollGapOver250msCount":1}',
        '[ReadingBenchmark] tap-delivery {"captureId":"rb-1","mode":"tap-while-loading","tapCommits":2,"tapWithoutHandlerCount":1}',
        '[ReadingBenchmark] real-resume-summary {"captureId":"rb-2","targetSentenceIndex":120,"sentenceDelta":0}',
      ].join("\n"),
    ).events;

    expect(summarizeReadingBenchmarkEvents(events)).toMatchObject({
      totalEvents: 4,
      backgroundLoadSummaries: 1,
      runtimeHealthSummaries: 1,
      tapDeliverySummaries: 1,
      realResumeSummaries: 1,
      captures: {
        "rb-1": {
          labels: {
            "background-load-summary": 1,
            "runtime-health": 1,
            "tap-delivery": 1,
          },
          backgroundLoadSummary: {
            batchCount: 3,
            totalPublishedSentences: 72,
          },
          runtimeHealth: {
            maxJsLagMs: 155,
            scrollGapOver250msCount: 1,
          },
          tapDelivery: {
            tapCommits: 2,
            tapWithoutHandlerCount: 1,
          },
        },
        "rb-2": {
          labels: { "real-resume-summary": 1 },
          realResumeSummary: {
            targetSentenceIndex: 120,
            sentenceDelta: 0,
          },
        },
      },
    });
  });

  it("summarizes pinned chunk append events by capture id", () => {
    const events = parseReadingBenchmarkLogcat(
      [
        '[ReadingBenchmark] event {"captureId":"rb-pinned","type":"pinned-chunk-append","chunkIndex":0,"mountedChunkCount":2,"totalChunkCount":22}',
        '[ReadingBenchmark] event {"captureId":"rb-pinned","type":"pinned-chunk-append","chunkIndex":1,"mountedChunkCount":2,"totalChunkCount":22}',
        '[ReadingBenchmark] event {"captureId":"rb-pinned","type":"pinned-chunk-append","chunkIndex":2,"mountedChunkCount":3,"totalChunkCount":22}',
      ].join("\n"),
    ).events;

    expect(summarizeReadingBenchmarkEvents(events)).toMatchObject({
      totalEvents: 3,
      pinnedChunkAppends: 3,
      pinnedChunkFinalMountedCount: 3,
      captures: {
        "rb-pinned": {
          pinnedChunkAppends: 3,
          pinnedChunkFinalMountedCount: 3,
          pinnedChunkTotalCount: 22,
        },
      },
    });
  });

  it("summarizes wrapped React Native event tap payloads", () => {
    const events = parseReadingBenchmarkLogcat(
      [
        '[ReadingBenchmark] event {"captureId":"rb-tap","type":"tap","phase":"press-in","lookupText":"flow of funds"}',
        '[ReadingBenchmark] event {"captureId":"rb-tap","type":"tap","phase":"commit","lookupText":"flow of funds"}',
        '[ReadingBenchmark] event {"captureId":"rb-tap","type":"tap","phase":"press-out-cancel","cancelReason":"moved"}',
      ].join("\n"),
    ).events;

    expect(summarizeReadingBenchmarkEvents(events)).toMatchObject({
      totalEvents: 3,
      tapCommits: 1,
      cancelReasons: { moved: 1 },
    });
  });
});
