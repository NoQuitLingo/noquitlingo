import { describe, expect, it } from "vitest";

import {
  parseReadingBenchmarkLogcat,
  summarizeReadingBenchmarkEvents,
} from "./reading-benchmark-logcat.mjs";

describe("reading-benchmark-logcat", () => {
  it("extracts tagged JSON payloads from noisy logcat lines", () => {
    const input = [
      "05-10 12:00:00.000 I ReactNativeJS: unrelated line",
      '05-10 12:00:00.010 I ReactNativeJS: [ReadingBenchmark] data {"renderMode":"viewport","articleSentences":228}',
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
    });
  });
});
