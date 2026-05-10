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
  lightweightRows: number;
  hydratedRows: number;
  tapCommits: number;
  tapCancels: number;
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

export function buildReadingBenchmarkDataReport({
  data,
  nodeCount,
  renderMode,
}: {
  data: ReadingBenchmarkData;
  nodeCount: number;
  renderMode: ReadingBenchmarkRenderMode;
}) {
  return {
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

export function buildReadingBenchmarkProfileReport({
  profileStats,
  renderMode,
}: {
  profileStats: ReadingBenchmarkProfileStats;
  renderMode: ReadingBenchmarkRenderMode;
}) {
  return {
    renderMode,
    ...profileStats,
  };
}

export function buildReadingBenchmarkEventReport({
  event,
  runId,
}: {
  event: NativeReadingBenchmarkEvent;
  runId: number | null;
}) {
  return {
    runId,
    ...event,
  };
}

export function buildReadingBenchmarkScrollRunReport({
  run,
}: {
  run: ReadingBenchmarkScrollRunStats;
}) {
  return run;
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
