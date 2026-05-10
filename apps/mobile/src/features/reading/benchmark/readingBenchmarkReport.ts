import type { ReadingBenchmarkData } from "./readingBenchmarkData";
import type {
  NativeReadingBenchmarkEvent,
  ReadingScrollDirection,
} from "../native/types";

export type ReadingBenchmarkRenderMode = "viewport";

export interface ReadingBenchmarkProfileStats {
  commitCount: number;
  mountActualMs: number | null;
  lastActualMs: number | null;
  maxActualMs: number | null;
  averageActualMs: number | null;
  lastBaseMs: number | null;
}

export interface ReadingBenchmarkItemRange {
  firstIndex: number | null;
  lastIndex: number | null;
  sentenceStartIndex: number | null;
  sentenceEndIndex: number | null;
}

type ReadingBenchmarkTapEvent = Extract<
  NativeReadingBenchmarkEvent,
  { type: "tap" }
>;

export interface ReadingBenchmarkRenderWindowStats {
  sampleCount: number;
  rangeChangeCount: number;
  firstIndexMoves: number;
  lastIndexMoves: number;
  minFirstIndex: number | null;
  maxLastIndex: number | null;
  maxVisibleItems: number | null;
  maxVisibleSentences: number | null;
  itemSpanDelta: number | null;
  sentenceSpanDelta: number | null;
}

export interface ReadingBenchmarkNumericSummary {
  count: number;
  average: number | null;
  max: number | null;
}

export interface ReadingBenchmarkTapSummary {
  pressOutCommits: number;
  pressOutCancels: number;
  commits: number;
  duplicateSuppressions: number;
  cancelReasons: {
    dragging: number;
    duration: number;
    moved: number;
    differentToken: number;
    unknown: number;
  };
  durationMs: ReadingBenchmarkNumericSummary;
  movePx: ReadingBenchmarkNumericSummary;
  draggingCancels: number;
  nearScrollCancels: number;
}

export interface ReadingBenchmarkScrollRunStats {
  runId: number;
  direction: ReadingScrollDirection;
  durationMs: number;
  startOffsetY: number | null;
  endOffsetY: number | null;
  deltaY: number | null;
  startVisibleSentence: number | null;
  endVisibleSentence: number | null;
  startItemRange: ReadingBenchmarkItemRange;
  endItemRange: ReadingBenchmarkItemRange;
  profileStats: ReadingBenchmarkProfileStats;
  eventCounts: Record<string, number>;
  layoutShiftCount: number;
  maxAbsDeltaY: number;
  maxAbsDeltaHeight: number;
  renderWindow: ReadingBenchmarkRenderWindowStats;
  lightweightRows: number;
  hydratedRows: number;
  tapCommits: number;
  tapCancels: number;
  tapSummary: ReadingBenchmarkTapSummary;
}

const nearScrollCancelThresholdMs = 100;

const summarizeNumbers = (values: number[]): ReadingBenchmarkNumericSummary => {
  if (values.length === 0) {
    return { count: 0, average: null, max: null };
  }

  return {
    count: values.length,
    average: values.reduce((sum, value) => sum + value, 0) / values.length,
    max: Math.max(...values),
  };
};

export function summarizeReadingBenchmarkTapEvents(
  events: ReadingBenchmarkTapEvent[],
): ReadingBenchmarkTapSummary {
  const durationSamples: number[] = [];
  const moveSamples: number[] = [];
  const summary: ReadingBenchmarkTapSummary = {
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
  };

  events.forEach((event) => {
    if (
      typeof event.durationMs === "number" &&
      Number.isFinite(event.durationMs)
    ) {
      durationSamples.push(event.durationMs);
    }
    if (typeof event.movePx === "number" && Number.isFinite(event.movePx)) {
      moveSamples.push(event.movePx);
    }

    if (event.phase === "press-out-commit") {
      summary.pressOutCommits += 1;
      return;
    }
    if (event.phase === "commit") {
      summary.commits += 1;
      return;
    }
    if (event.phase === "duplicate-suppressed") {
      summary.duplicateSuppressions += 1;
      return;
    }
    if (event.phase !== "press-out-cancel") {
      return;
    }

    summary.pressOutCancels += 1;
    if (event.isDragging) {
      summary.draggingCancels += 1;
    }
    if (
      typeof event.sinceScrollEndMs === "number" &&
      Number.isFinite(event.sinceScrollEndMs) &&
      event.sinceScrollEndMs <= nearScrollCancelThresholdMs
    ) {
      summary.nearScrollCancels += 1;
    }

    switch (event.cancelReason) {
      case "dragging":
        summary.cancelReasons.dragging += 1;
        break;
      case "duration":
        summary.cancelReasons.duration += 1;
        break;
      case "moved":
        summary.cancelReasons.moved += 1;
        break;
      case "different-token":
        summary.cancelReasons.differentToken += 1;
        break;
      default:
        summary.cancelReasons.unknown += 1;
        break;
    }
  });

  summary.durationMs = summarizeNumbers(durationSamples);
  summary.movePx = summarizeNumbers(moveSamples);

  return summary;
}

export interface ReadingBenchmarkScrollRunComparisonReport {
  baselineRunId: number;
  candidateRunId: number;
  direction: ReadingScrollDirection | "mixed";
  durationMsDelta: number;
  deltaYDelta: number | null;
  visibleSentenceDelta: number | null;
  layoutShiftCountDelta: number;
  hydratedRowsDelta: number;
  tapCommitsDelta: number;
  tapCancelsDelta: number;
  profileMaxActualMsDelta: number | null;
  profileAverageActualMsDelta: number | null;
  profileCommitCountDelta: number;
  eventCountDeltas: Record<string, number>;
}

export interface ReadingBenchmarkReplayStepStats {
  replayId: number;
  stepIndex: number;
  targetSentenceIndex: number;
  finalVisibleSentence: number | null;
  sentenceDelta: number | null;
  finalItemRange: ReadingBenchmarkItemRange;
  durationMs: number;
}

export interface ReadingBenchmarkReplaySummaryStats {
  replayId: number;
  stepCount: number;
  settledCount: number;
  missedCount: number;
  maxAbsSentenceDelta: number | null;
  averageAbsSentenceDelta: number | null;
  totalDurationMs: number;
  slowestStepDurationMs: number | null;
}

const deltaOrNull = (
  baseline: number | null,
  candidate: number | null,
): number | null =>
  baseline === null || candidate === null ? null : candidate - baseline;

const buildEventCountDeltas = (
  baseline: Record<string, number>,
  candidate: Record<string, number>,
): Record<string, number> => {
  const eventTypes = Array.from(
    new Set([...Object.keys(baseline), ...Object.keys(candidate)]),
  ).sort();

  return Object.fromEntries(
    eventTypes.map((eventType) => [
      eventType,
      (candidate[eventType] ?? 0) - (baseline[eventType] ?? 0),
    ]),
  );
};

let captureSequence = 0;

export function createReadingBenchmarkCaptureId(now = Date.now()): string {
  captureSequence += 1;
  return `rb-${now.toString(36)}-${captureSequence.toString(36)}`;
}

export interface ReadingBenchmarkDataReport {
  captureId: string;
  sourceId: string;
  title: string;
  corpusVariant: string;
  repeatCount: number;
  renderMode: ReadingBenchmarkRenderMode;
  articleSentences: number;
  articleBlocks: number;
  renderNodes: number;
  lookupLogs: number;
  lookupItems: number;
  masteredLookupTexts: number;
  collocationSentenceCount: number;
  collocationCount: number;
  emptyCollocationSentences: number;
}

export interface ReadingBenchmarkHealthCheck {
  name: string;
  ok: boolean;
  value: number;
  threshold: number;
  operator: ">=" | "<=";
  severity: "warn";
}

export interface ReadingBenchmarkHealthReport {
  status: "pass" | "warn";
  failedCheckCount: number;
  checks: ReadingBenchmarkHealthCheck[];
  recommendations: string[];
}

export function buildReadingBenchmarkDataReport({
  captureId,
  data,
  nodeCount,
  renderMode,
}: {
  captureId: string;
  data: ReadingBenchmarkData;
  nodeCount: number;
  renderMode: ReadingBenchmarkRenderMode;
}): ReadingBenchmarkDataReport {
  return {
    captureId,
    sourceId: data.sourceId,
    title: data.harSummary.title,
    corpusVariant: data.corpusVariant,
    repeatCount: data.repeatCount,
    renderMode,
    articleSentences: data.allSentences.length,
    articleBlocks: data.article.blocks.length,
    renderNodes: nodeCount,
    lookupLogs: data.lookupLogs.length,
    lookupItems: data.lookupItems.length,
    masteredLookupTexts: data.masteredLookupTexts.size,
    collocationSentenceCount: data.collocationSentenceCount,
    collocationCount: data.collocationCount,
    emptyCollocationSentences: data.harSummary.emptyCollocationSentences ?? 0,
  };
}

function minCheck(
  name: string,
  value: number,
  threshold: number,
): ReadingBenchmarkHealthCheck {
  return {
    name,
    ok: value >= threshold,
    value,
    threshold,
    operator: ">=",
    severity: "warn",
  };
}

function maxCheck(
  name: string,
  value: number,
  threshold: number,
): ReadingBenchmarkHealthCheck {
  return {
    name,
    ok: value <= threshold,
    value,
    threshold,
    operator: "<=",
    severity: "warn",
  };
}

export function buildReadingBenchmarkHealthReport({
  dataReport,
}: {
  dataReport: ReadingBenchmarkDataReport;
}): ReadingBenchmarkHealthReport {
  const collocationCoverage =
    dataReport.articleSentences > 0
      ? dataReport.collocationSentenceCount / dataReport.articleSentences
      : 0;
  const checks = [
    minCheck("article-sentences", dataReport.articleSentences, 200),
    minCheck("render-nodes", dataReport.renderNodes, 100),
    minCheck("lookup-logs", dataReport.lookupLogs, 100),
    minCheck("collocation-coverage", collocationCoverage, 0.95),
    maxCheck(
      "empty-collocation-sentences",
      dataReport.emptyCollocationSentences,
      10,
    ),
  ];
  const failedCheckCount = checks.filter((check) => !check.ok).length;

  return {
    status: failedCheckCount === 0 ? "pass" : "warn",
    failedCheckCount,
    checks,
    recommendations:
      failedCheckCount === 0
        ? []
        : [
            "Regenerate or inspect the benchmark fixture before comparing performance branches.",
            "Treat profile and scroll-run captures as exploratory until fixture health passes.",
          ],
  };
}

export function buildReadingBenchmarkProfileReport({
  captureId,
  profileStats,
  renderMode,
}: {
  captureId: string;
  profileStats: ReadingBenchmarkProfileStats;
  renderMode: ReadingBenchmarkRenderMode;
}) {
  return {
    captureId,
    renderMode,
    ...profileStats,
  };
}

export function buildReadingBenchmarkEventReport({
  captureId,
  event,
  runId,
}: {
  captureId: string;
  event: NativeReadingBenchmarkEvent;
  runId: number | null;
}) {
  return {
    captureId,
    runId,
    ...event,
  };
}

const nullableInclusiveSpan = (
  start: number | null,
  end: number | null,
): number | null => {
  if (start === null || end === null) {
    return null;
  }
  return Math.max(0, end - start + 1);
};

export function summarizeReadingBenchmarkRenderWindow(
  ranges: ReadingBenchmarkItemRange[],
): ReadingBenchmarkRenderWindowStats {
  const validFirstIndices = ranges
    .map((range) => range.firstIndex)
    .filter((value): value is number => value !== null);
  const validLastIndices = ranges
    .map((range) => range.lastIndex)
    .filter((value): value is number => value !== null);

  let rangeChangeCount = 0;
  let firstIndexMoves = 0;
  let lastIndexMoves = 0;
  let maxVisibleItems: number | null = null;
  let maxVisibleSentences: number | null = null;

  ranges.forEach((range, index) => {
    const previousRange = ranges[index - 1];
    if (previousRange) {
      const firstMoved = range.firstIndex !== previousRange.firstIndex;
      const lastMoved = range.lastIndex !== previousRange.lastIndex;
      if (firstMoved || lastMoved) {
        rangeChangeCount += 1;
      }
      if (firstMoved) {
        firstIndexMoves += 1;
      }
      if (lastMoved) {
        lastIndexMoves += 1;
      }
    }

    const visibleItems = nullableInclusiveSpan(range.firstIndex, range.lastIndex);
    if (visibleItems !== null) {
      maxVisibleItems = Math.max(maxVisibleItems ?? 0, visibleItems);
    }

    const visibleSentences = nullableInclusiveSpan(
      range.sentenceStartIndex,
      range.sentenceEndIndex,
    );
    if (visibleSentences !== null) {
      maxVisibleSentences = Math.max(maxVisibleSentences ?? 0, visibleSentences);
    }
  });

  const firstRange = ranges[0];
  const lastRange = ranges[ranges.length - 1];
  const firstItemSpan = firstRange
    ? nullableInclusiveSpan(firstRange.firstIndex, firstRange.lastIndex)
    : null;
  const lastItemSpan = lastRange
    ? nullableInclusiveSpan(lastRange.firstIndex, lastRange.lastIndex)
    : null;
  const firstSentenceSpan = firstRange
    ? nullableInclusiveSpan(firstRange.sentenceStartIndex, firstRange.sentenceEndIndex)
    : null;
  const lastSentenceSpan = lastRange
    ? nullableInclusiveSpan(lastRange.sentenceStartIndex, lastRange.sentenceEndIndex)
    : null;

  return {
    sampleCount: ranges.length,
    rangeChangeCount,
    firstIndexMoves,
    lastIndexMoves,
    minFirstIndex: validFirstIndices.length ? Math.min(...validFirstIndices) : null,
    maxLastIndex: validLastIndices.length ? Math.max(...validLastIndices) : null,
    maxVisibleItems,
    maxVisibleSentences,
    itemSpanDelta:
      firstItemSpan !== null && lastItemSpan !== null
        ? lastItemSpan - firstItemSpan
        : null,
    sentenceSpanDelta:
      firstSentenceSpan !== null && lastSentenceSpan !== null
        ? lastSentenceSpan - firstSentenceSpan
        : null,
  };
}

export function buildReadingBenchmarkScrollRunReport({
  captureId,
  run,
}: {
  captureId: string;
  run: ReadingBenchmarkScrollRunStats;
}) {
  return {
    captureId,
    ...run,
  };
}

export function buildReadingBenchmarkScrollRunComparisonReport({
  baseline,
  candidate,
}: {
  baseline: ReadingBenchmarkScrollRunStats;
  candidate: ReadingBenchmarkScrollRunStats;
}): ReadingBenchmarkScrollRunComparisonReport {
  return {
    baselineRunId: baseline.runId,
    candidateRunId: candidate.runId,
    direction:
      baseline.direction === candidate.direction ? baseline.direction : "mixed",
    durationMsDelta: candidate.durationMs - baseline.durationMs,
    deltaYDelta: deltaOrNull(baseline.deltaY, candidate.deltaY),
    visibleSentenceDelta: deltaOrNull(
      baseline.endVisibleSentence,
      candidate.endVisibleSentence,
    ),
    layoutShiftCountDelta:
      candidate.layoutShiftCount - baseline.layoutShiftCount,
    hydratedRowsDelta: candidate.hydratedRows - baseline.hydratedRows,
    tapCommitsDelta: candidate.tapCommits - baseline.tapCommits,
    tapCancelsDelta: candidate.tapCancels - baseline.tapCancels,
    profileMaxActualMsDelta: deltaOrNull(
      baseline.profileStats.maxActualMs,
      candidate.profileStats.maxActualMs,
    ),
    profileAverageActualMsDelta: deltaOrNull(
      baseline.profileStats.averageActualMs,
      candidate.profileStats.averageActualMs,
    ),
    profileCommitCountDelta:
      candidate.profileStats.commitCount - baseline.profileStats.commitCount,
    eventCountDeltas: buildEventCountDeltas(
      baseline.eventCounts,
      candidate.eventCounts,
    ),
  };
}

export function buildReadingBenchmarkReplayStepReport({
  replayId,
  stepIndex,
  targetSentenceIndex,
  finalVisibleSentence,
  finalItemRange,
  durationMs,
}: Omit<ReadingBenchmarkReplayStepStats, "sentenceDelta">) {
  return {
    replayId,
    stepIndex,
    targetSentenceIndex,
    finalVisibleSentence,
    sentenceDelta:
      finalVisibleSentence === null
        ? null
        : finalVisibleSentence - targetSentenceIndex,
    finalItemRange,
    durationMs,
  };
}

export function summarizeReadingBenchmarkReplaySteps({
  replayId,
  steps,
}: {
  replayId: number;
  steps: ReadingBenchmarkReplayStepStats[];
}): ReadingBenchmarkReplaySummaryStats {
  const settledDeltas = steps
    .map((step) => step.sentenceDelta)
    .filter((delta): delta is number => delta !== null);
  const absDeltas = settledDeltas.map((delta) => Math.abs(delta));

  return {
    replayId,
    stepCount: steps.length,
    settledCount: settledDeltas.length,
    missedCount: steps.length - settledDeltas.length,
    maxAbsSentenceDelta: absDeltas.length ? Math.max(...absDeltas) : null,
    averageAbsSentenceDelta: absDeltas.length
      ? absDeltas.reduce((sum, delta) => sum + delta, 0) / absDeltas.length
      : null,
    totalDurationMs: steps.reduce((sum, step) => sum + step.durationMs, 0),
    slowestStepDurationMs: steps.length
      ? Math.max(...steps.map((step) => step.durationMs))
      : null,
  };
}
