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
