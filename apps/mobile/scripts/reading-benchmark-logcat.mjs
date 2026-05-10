import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const BENCHMARK_RE = /\[ReadingBenchmark\]\s+([^\s]+)\s+(\{.*\})\s*$/;
const REACT_NATIVE_BENCHMARK_RE =
  /\[ReadingBenchmark\]\s+([^'",\s]+)['"]?\s*,\s*['"](\{.*\})['"]\s*$/;

function increment(map, key, amount = 1) {
  map[key] = (map[key] ?? 0) + amount;
}

function numericValues(events, label, key) {
  return events
    .filter((event) => event.label === label)
    .map((event) => event.payload?.[key])
    .filter((value) => typeof value === "number" && Number.isFinite(value));
}

function summarizeNumbers(values) {
  if (values.length === 0) {
    return { min: null, max: null, average: null };
  }

  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    min: Math.min(...values),
    max: Math.max(...values),
    average: total / values.length,
  };
}

export function parseReadingBenchmarkLogcat(text) {
  const events = [];
  const errors = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((line, index) => {
    const match = line.match(REACT_NATIVE_BENCHMARK_RE) || line.match(BENCHMARK_RE);
    if (!match) {
      return;
    }

    const [, label, jsonText] = match;
    const lineNumber = index + 1;

    try {
      events.push({ label, payload: JSON.parse(jsonText), lineNumber });
    } catch (error) {
      errors.push({
        label,
        lineNumber,
        message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  });

  return { events, errors };
}

export function summarizeReadingBenchmarkEvents(events) {
  const labels = {};
  const cancelReasons = {};
  const eventCounts = {};
  const captures = {};
  let layoutShiftCount = 0;
  let tapCommits = 0;
  let tapCancels = 0;
  let pinnedChunkAppends = 0;
  let pinnedChunkFinalMountedCount = 0;

  function getCapture(payload) {
    const captureId =
      typeof payload?.captureId === "string" ? payload.captureId : null;
    if (!captureId) {
      return null;
    }

      captures[captureId] ||= {
        labels: {},
        scrollRuns: 0,
        layoutShiftCount: 0,
        tapCommits: 0,
        tapCancels: 0,
        pinnedChunkAppends: 0,
        pinnedChunkFinalMountedCount: 0,
        pinnedChunkTotalCount: 0,
        backgroundLoadSummary: null,
        runtimeHealth: null,
        layoutShiftSummary: null,
      tapDelivery: null,
      realResumeSummary: null,
    };
    return captures[captureId];
  }

  for (const event of events) {
    increment(labels, event.label);
    const payload = event.payload ?? {};
    const capture = getCapture(payload);
    if (capture) {
      increment(capture.labels, event.label);
    }

    if (event.label === "scroll-run") {
      layoutShiftCount += payload.layoutShiftCount ?? 0;
      tapCommits += payload.tapCommits ?? 0;
      tapCancels += payload.tapCancels ?? 0;
      if (capture) {
        capture.scrollRuns += 1;
        capture.layoutShiftCount += payload.layoutShiftCount ?? 0;
        capture.tapCommits += payload.tapCommits ?? 0;
        capture.tapCancels += payload.tapCancels ?? 0;
      }

      for (const [key, value] of Object.entries(payload.eventCounts ?? {})) {
        if (typeof value === "number" && Number.isFinite(value)) {
          increment(eventCounts, key, value);
        }
      }
    }

    if (event.label === "background-load-summary" && capture) {
      capture.backgroundLoadSummary = payload;
    }

    if (event.label === "event" && payload.type === "pinned-chunk-append") {
      pinnedChunkAppends += 1;
      if (
        typeof payload.mountedChunkCount === "number" &&
        Number.isFinite(payload.mountedChunkCount)
      ) {
        pinnedChunkFinalMountedCount = Math.max(
          pinnedChunkFinalMountedCount,
          payload.mountedChunkCount,
        );
      }
      if (capture) {
        capture.pinnedChunkAppends += 1;
        if (
          typeof payload.mountedChunkCount === "number" &&
          Number.isFinite(payload.mountedChunkCount)
        ) {
          capture.pinnedChunkFinalMountedCount = Math.max(
            capture.pinnedChunkFinalMountedCount,
            payload.mountedChunkCount,
          );
        }
        if (
          typeof payload.totalChunkCount === "number" &&
          Number.isFinite(payload.totalChunkCount)
        ) {
          capture.pinnedChunkTotalCount = Math.max(
            capture.pinnedChunkTotalCount,
            payload.totalChunkCount,
          );
        }
      }
    }

    if (event.label === "runtime-health" && capture) {
      capture.runtimeHealth = payload;
    }

    if (event.label === "layout-shift-summary" && capture) {
      capture.layoutShiftSummary = payload;
    }

    if (event.label === "tap-delivery" && capture) {
      capture.tapDelivery = payload;
    }

    if (event.label === "real-resume-summary" && capture) {
      capture.realResumeSummary = payload;
    }

    const isTapEvent = event.label === "tap" || payload.type === "tap";
    if (isTapEvent && payload.phase === "press-out-cancel") {
      if (typeof payload.cancelReason === "string") {
        increment(cancelReasons, payload.cancelReason);
      }
    }

    if (isTapEvent && payload.phase === "commit") {
      tapCommits += 1;
    }
  }

  return {
    totalEvents: events.length,
    labels,
    scrollRuns: labels["scroll-run"] ?? 0,
    scrollDurationMs: summarizeNumbers(
      numericValues(events, "scroll-run", "durationMs"),
    ),
    layoutShiftCount,
    tapCommits,
    tapCancels,
    cancelReasons,
    eventCounts,
    backgroundLoadSummaries: labels["background-load-summary"] ?? 0,
    runtimeHealthSummaries: labels["runtime-health"] ?? 0,
    tapDeliverySummaries: labels["tap-delivery"] ?? 0,
    realResumeSummaries: labels["real-resume-summary"] ?? 0,
    pinnedChunkAppends,
    pinnedChunkFinalMountedCount,
    captures,
  };
}

function readInput(inputPath) {
  if (!inputPath || inputPath === "-") {
    return fs.readFileSync(0, "utf8");
  }

  return fs.readFileSync(inputPath, "utf8");
}

function runCli() {
  const inputPath = process.argv[2];
  const result = parseReadingBenchmarkLogcat(readInput(inputPath));
  const summary = summarizeReadingBenchmarkEvents(result.events);

  console.log(
    JSON.stringify(
      {
        ...summary,
        parseErrors: result.errors,
      },
      null,
      2,
    ),
  );

  if (result.errors.length > 0) {
    process.exitCode = 1;
  }
}

const isCli = process.argv[1]
  ? fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  : false;

if (isCli) {
  runCli();
}
