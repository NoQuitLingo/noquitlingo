import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const BENCHMARK_RE = /\[ReadingBenchmark\]\s+([^\s]+)\s+(\{.*\})\s*$/;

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
    const match = line.match(BENCHMARK_RE);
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
  let layoutShiftCount = 0;
  let tapCommits = 0;
  let tapCancels = 0;

  for (const event of events) {
    increment(labels, event.label);

    if (event.label === "scroll-run") {
      const payload = event.payload ?? {};
      layoutShiftCount += payload.layoutShiftCount ?? 0;
      tapCommits += payload.tapCommits ?? 0;
      tapCancels += payload.tapCancels ?? 0;

      for (const [key, value] of Object.entries(payload.eventCounts ?? {})) {
        if (typeof value === "number" && Number.isFinite(value)) {
          increment(eventCounts, key, value);
        }
      }
    }

    if (event.label === "tap" && event.payload?.phase === "press-out-cancel") {
      if (typeof event.payload.cancelReason === "string") {
        increment(cancelReasons, event.payload.cancelReason);
      }
    }

    if (event.label === "tap" && event.payload?.phase === "commit") {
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
