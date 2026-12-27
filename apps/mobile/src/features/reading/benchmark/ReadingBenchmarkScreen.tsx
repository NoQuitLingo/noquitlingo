import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import React, {
  Profiler,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";

import { normalizeArticleNodes } from "../native/normalizeArticleNodes";
import {
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
} from "../native/NativeReadingRenderer";
import type {
  NativeReadingBenchmarkEvent,
  NormalizedArticleNodes,
  ReadingScrollDirection,
} from "../native/types";
import {
  markMobilePerformance,
  measureMobilePerformance,
} from "../../../utils/mobilePerformanceMarks";
import {
  createReadingBenchmarkCollocationStore,
  getReadingBenchmarkData,
  type ReadingBenchmarkData,
} from "./readingBenchmarkData";
import { createReadingBenchmarkAsyncCollocationStore } from "./readingBenchmarkAsyncStore";
import { ReadingBenchmarkPinnedChunks } from "./ReadingBenchmarkPinnedChunks";
import { ReadingBenchmarkResumeHarness } from "./ReadingBenchmarkResumeHarness";
import {
  buildReadingBenchmarkDataReport,
  buildReadingBenchmarkEventReport,
  buildReadingBenchmarkHealthReport,
  buildReadingBenchmarkProfileReport,
  buildReadingBenchmarkReplayStepReport,
  buildReadingBenchmarkScrollRunReport,
  createReadingBenchmarkCaptureId,
  summarizeReadingBenchmarkBackgroundLoading,
  summarizeReadingBenchmarkLayoutShift,
  summarizeReadingBenchmarkReplaySteps,
  summarizeReadingBenchmarkRenderWindow,
  summarizeReadingBenchmarkRuntimeHealth,
  summarizeReadingBenchmarkTapDelivery,
  summarizeReadingBenchmarkTapEvents,
  type ReadingBenchmarkItemRange,
  type ReadingBenchmarkProfileStats,
  type ReadingBenchmarkReplayStepStats,
  type ReadingBenchmarkRenderMode,
  type ReadingBenchmarkScrollRunStats,
} from "./readingBenchmarkReport";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

type ReadingBenchmarkTapEvent = Extract<
  NativeReadingBenchmarkEvent,
  { type: "tap" }
>;

type BenchmarkStressMode =
  | "static"
  | "async-burst"
  | "scroll-down-loading"
  | "scroll-up-loading"
  | "tap-while-loading"
  | "pinned-chunks"
  | "real-resume";

type ProfileSample = {
  phase: "mount" | "update" | "nested-update";
  actualDuration: number;
  baseDuration: number;
  startTime: number;
  commitTime: number;
};

type ScrollRunDraft = {
  runId: number;
  startedAt: number;
  direction: ReadingScrollDirection;
  startOffsetY: number | null;
  endOffsetY: number | null;
  startVisibleSentence: number | null;
  endVisibleSentence: number | null;
  startItemRange: ReadingBenchmarkItemRange;
  endItemRange: ReadingBenchmarkItemRange;
  profileSamples: ProfileSample[];
  eventCounts: Record<string, number>;
  layoutShiftCount: number;
  maxAbsDeltaY: number;
  maxAbsDeltaHeight: number;
  viewableRangeSamples: ReadingBenchmarkItemRange[];
  lightweightRows: Set<number>;
  hydratedRows: number;
  rowModes: Map<number, boolean>;
  tapCommits: number;
  tapCancels: number;
  tapEvents: ReadingBenchmarkTapEvent[];
};

type BenchmarkProfileRenderHandler = (
  id: string,
  phase: "mount" | "update" | "nested-update",
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number,
) => void;

type NativeReadingRendererProps = React.ComponentProps<
  typeof NativeReadingRenderer
>;

const benchmarkCriticalSentenceRange = { startIndex: 0, endIndex: 21 };
const initialProfileLockMs = 1200;
const layoutShiftEpsilonPx = 1;
const scrollRunSettleMs = 900;
const replayStepSettleMs = 3500;
const stressHeartbeatIntervalMs = 100;
const stressBatchSize = 24;
const stressBatchDelayMs = 90;
const stressSummarySettleMs = 700;

const emptyItemRange: ReadingBenchmarkItemRange = {
  firstIndex: null,
  lastIndex: null,
  sentenceStartIndex: null,
  sentenceEndIndex: null,
};

const ProfiledReadingBenchmarkRenderer = React.memo(
  function ProfiledReadingBenchmarkRenderer({
    data,
    normalized,
    collocationStore,
    renderMode,
    rendererKey,
    rendererRef,
    highlightSet,
    onBenchmarkEvent,
    onProfileRender,
    onScrollActivityChange,
    onViewableItemRangeChange,
    onVisibleSentenceChange,
  }: {
    data: ReadingBenchmarkData;
    normalized: NormalizedArticleNodes;
    collocationStore: NativeReadingRendererProps["collocationStore"];
    renderMode: ReadingBenchmarkRenderMode;
    rendererKey: number;
    rendererRef: React.Ref<NativeReadingRendererHandle>;
    highlightSet: Set<string>;
    onBenchmarkEvent: NonNullable<
      NativeReadingRendererProps["onBenchmarkEvent"]
    >;
    onProfileRender: BenchmarkProfileRenderHandler;
    onScrollActivityChange: NonNullable<
      NativeReadingRendererProps["onScrollActivityChange"]
    >;
    onViewableItemRangeChange: NonNullable<
      NativeReadingRendererProps["onViewableItemRangeChange"]
    >;
    onVisibleSentenceChange: NonNullable<
      NativeReadingRendererProps["onVisibleSentenceChange"]
    >;
  }) {
    return (
      <Profiler
        id={`ReadingBenchmark:${renderMode}:${rendererKey}`}
        onRender={onProfileRender}
      >
        <NativeReadingRenderer
          ref={rendererRef}
          key={`${renderMode}:${rendererKey}`}
          nodes={normalized.nodes}
          sentenceToNodeIndex={normalized.sentenceToNodeIndex}
          collocationStore={collocationStore}
          criticalSentenceRange={benchmarkCriticalSentenceRange}
          sourceId={data.sourceId}
          baseUrl=""
          showHighlights
          highlightSet={highlightSet}
          studyWordSet={data.renderArticle.studyWordSet}
          studyPhraseSet={data.renderArticle.studyPhraseSet}
          knownWords={data.masteredLookupTexts}
          unclearSentenceMap={data.renderArticle.unclearSentenceMap}
          onBenchmarkEvent={onBenchmarkEvent}
          onScrollActivityChange={onScrollActivityChange}
          onViewableItemRangeChange={onViewableItemRangeChange}
          onVisibleSentenceChange={onVisibleSentenceChange}
        />
      </Profiler>
    );
  },
);

const initialStats: ReadingBenchmarkProfileStats = {
  commitCount: 0,
  mountActualMs: null,
  lastActualMs: null,
  maxActualMs: null,
  averageActualMs: null,
  lastBaseMs: null,
};

const STRESS_MODE_KEYS: Record<BenchmarkStressMode, MessageKey> = {
  static: "diagnostics:readingBenchmark.actions.static",
  "async-burst": "diagnostics:readingBenchmark.actions.asyncBurst",
  "scroll-down-loading":
    "diagnostics:readingBenchmark.actions.scrollDownLoading",
  "scroll-up-loading": "diagnostics:readingBenchmark.actions.scrollUpLoading",
  "tap-while-loading": "diagnostics:readingBenchmark.actions.tapWhileLoading",
  "pinned-chunks": "diagnostics:readingBenchmark.actions.pinnedChunks",
  "real-resume": "diagnostics:readingBenchmark.actions.realResume",
};

const getBenchmarkNow = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

const summarizeSamples = (
  samples: ProfileSample[],
): ReadingBenchmarkProfileStats => {
  if (!samples.length) {
    return initialStats;
  }

  const actualDurations = samples.map((sample) => sample.actualDuration);
  const mountSample = samples.find((sample) => sample.phase === "mount");
  const last = samples[samples.length - 1];

  return {
    commitCount: samples.length,
    mountActualMs: mountSample?.actualDuration ?? null,
    lastActualMs: last.actualDuration,
    maxActualMs: Math.max(...actualDurations),
    averageActualMs:
      actualDurations.reduce((sum, value) => sum + value, 0) /
      actualDurations.length,
    lastBaseMs: last.baseDuration,
  };
};

const cloneItemRange = (
  range: ReadingBenchmarkItemRange,
): ReadingBenchmarkItemRange => ({
  firstIndex: range.firstIndex,
  lastIndex: range.lastIndex,
  sentenceStartIndex: range.sentenceStartIndex,
  sentenceEndIndex: range.sentenceEndIndex,
});

const createSentenceBatches = (sentences: string[], batchSize: number) => {
  const batches: string[][] = [];
  for (let index = 0; index < sentences.length; index += batchSize) {
    batches.push(sentences.slice(index, index + batchSize));
  }
  return batches;
};

const createScrollRunDraft = ({
  runId,
  startedAt,
  startItemRange,
  startVisibleSentence,
}: {
  runId: number;
  startedAt: number;
  startItemRange: ReadingBenchmarkItemRange;
  startVisibleSentence: number | null;
}): ScrollRunDraft => ({
  runId,
  startedAt,
  direction: "idle",
  startOffsetY: null,
  endOffsetY: null,
  startVisibleSentence,
  endVisibleSentence: startVisibleSentence,
  startItemRange: cloneItemRange(startItemRange),
  endItemRange: cloneItemRange(startItemRange),
  profileSamples: [],
  eventCounts: {},
  layoutShiftCount: 0,
  maxAbsDeltaY: 0,
  maxAbsDeltaHeight: 0,
  viewableRangeSamples: [cloneItemRange(startItemRange)],
  lightweightRows: new Set<number>(),
  hydratedRows: 0,
  rowModes: new Map<number, boolean>(),
  tapCommits: 0,
  tapCancels: 0,
  tapEvents: [],
});

const finalizeScrollRun = (
  run: ScrollRunDraft,
  endedAt: number,
): ReadingBenchmarkScrollRunStats => ({
  runId: run.runId,
  direction: run.direction,
  durationMs: Math.max(0, endedAt - run.startedAt),
  startOffsetY: run.startOffsetY,
  endOffsetY: run.endOffsetY,
  deltaY:
    run.startOffsetY !== null && run.endOffsetY !== null
      ? run.endOffsetY - run.startOffsetY
      : null,
  startVisibleSentence: run.startVisibleSentence,
  endVisibleSentence: run.endVisibleSentence,
  startItemRange: cloneItemRange(run.startItemRange),
  endItemRange: cloneItemRange(run.endItemRange),
  profileStats: summarizeSamples(run.profileSamples),
  eventCounts: { ...run.eventCounts },
  layoutShiftCount: run.layoutShiftCount,
  maxAbsDeltaY: run.maxAbsDeltaY,
  maxAbsDeltaHeight: run.maxAbsDeltaHeight,
  renderWindow: summarizeReadingBenchmarkRenderWindow(run.viewableRangeSamples),
  lightweightRows: run.lightweightRows.size,
  hydratedRows: run.hydratedRows,
  tapCommits: run.tapCommits,
  tapCancels: run.tapCancels,
  tapSummary: summarizeReadingBenchmarkTapEvents(run.tapEvents),
});

const shouldLogBenchmarkEvent = (
  event: NativeReadingBenchmarkEvent,
  activeRun: ScrollRunDraft | null,
): boolean => {
  if (event.type === "cell-layout") {
    return (
      Math.abs(event.deltaY ?? 0) > layoutShiftEpsilonPx ||
      Math.abs(event.deltaHeight ?? 0) > layoutShiftEpsilonPx
    );
  }

  if (event.type === "paragraph-mode") {
    if (event.lightweight) {
      return true;
    }
    return (
      event.itemIndex !== null &&
      activeRun?.rowModes.get(event.itemIndex) === true
    );
  }

  return true;
};

function MetricPill({ label, value }: { label: string; value: string }) {
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View
      className="rounded-xl border border-border-default bg-surface-raised px-3 py-2"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-muted text-[10px] font-bold uppercase">
        {label}
      </Text>
      <Text className="mt-1 text-text-primary text-xs font-bold">{value}</Text>
    </View>
  );
}

export default function ReadingBenchmarkScreen() {
  const { formatter, t } = useI18n();
  const { surfaces, nativeWindFallbacks } = useMobileTheme();
  const formatMilliseconds = (value: number | null): string =>
    value === null
      ? "-"
      : t("diagnostics:readingBenchmark.milliseconds", {
          value: formatter.formatNumber(value, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        });
  const router = useRouter();
  const [benchmarkRepeatCount, setBenchmarkRepeatCount] = useState(1);
  const [stressMode, setStressMode] = useState<BenchmarkStressMode>("static");
  const data = useMemo(
    () => getReadingBenchmarkData({ repeatCount: benchmarkRepeatCount }),
    [benchmarkRepeatCount],
  );
  const normalized = useMemo(
    () => normalizeArticleNodes(data.renderArticle),
    [data.renderArticle],
  );
  const highlightSet = useMemo(
    () => new Set(Object.keys(data.renderArticle.highlightSet || {})),
    [data.renderArticle.highlightSet],
  );
  const staticCollocationStore = useMemo(
    () => createReadingBenchmarkCollocationStore("full"),
    [],
  );
  const asyncCollocationStore = useMemo(
    () => createReadingBenchmarkAsyncCollocationStore({ data }),
    [data],
  );
  const usesAsyncCollocationStore =
    stressMode === "async-burst" ||
    stressMode === "scroll-down-loading" ||
    stressMode === "scroll-up-loading" ||
    stressMode === "tap-while-loading";
  const collocationStore = usesAsyncCollocationStore
    ? asyncCollocationStore
    : staticCollocationStore;
  const renderMode: ReadingBenchmarkRenderMode =
    stressMode === "pinned-chunks" ? "pinned-chunks" : "viewport";
  const [captureId, setCaptureId] = useState(() =>
    createReadingBenchmarkCaptureId(),
  );
  const [rendererKey, setRendererKey] = useState(0);
  const [profileStats, setProfileStats] =
    useState<ReadingBenchmarkProfileStats>(initialStats);
  const [isInitialProfileLocked, setIsInitialProfileLocked] = useState(false);
  const [latestScrollRunStats, setLatestScrollRunStats] =
    useState<ReadingBenchmarkScrollRunStats | null>(null);
  const [currentVisibleSentence, setCurrentVisibleSentence] = useState<
    number | null
  >(null);
  const [currentItemRange, setCurrentItemRange] =
    useState<ReadingBenchmarkItemRange>(emptyItemRange);
  const rendererRef = useRef<NativeReadingRendererHandle>(null);
  const samplesRef = useRef<ProfileSample[]>([]);
  const scrollRunRef = useRef<ScrollRunDraft | null>(null);
  const nextScrollRunIdRef = useRef(1);
  const latestVisibleSentenceRef = useRef<number | null>(null);
  const latestItemRangeRef = useRef<ReadingBenchmarkItemRange>(emptyItemRange);
  const statsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const profileLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const scrollRunFinishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const restoreProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const replayTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
  const backgroundLoadTimerRefs = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stressSummaryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const stressHeartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );
  const stressEventsRef = useRef<NativeReadingBenchmarkEvent[]>([]);
  const stressActiveRef = useRef(false);
  const lastHeartbeatAtRef = useRef(0);
  const nextReplayIdRef = useRef(1);
  const statsRefreshRenderRef = useRef(false);
  const initialProfileLockedRef = useRef(false);

  useEffect(() => {
    const dataReport = buildReadingBenchmarkDataReport({
      captureId,
      data,
      nodeCount: normalized.nodes.length,
      renderMode,
    });
    console.info("[ReadingBenchmark] data", JSON.stringify(dataReport));
    console.info(
      "[ReadingBenchmark] health",
      JSON.stringify(buildReadingBenchmarkHealthReport({ dataReport })),
    );
  }, [captureId, data, normalized.nodes.length, renderMode]);

  const scheduleStatsRefresh = useCallback(() => {
    if (statsTimerRef.current !== null) {
      return;
    }
    statsTimerRef.current = setTimeout(() => {
      statsTimerRef.current = null;
      statsRefreshRenderRef.current = true;
      setProfileStats(summarizeSamples(samplesRef.current));
    }, 160);
  }, []);

  const scheduleInitialProfileLock = useCallback(() => {
    if (profileLockTimerRef.current !== null) {
      clearTimeout(profileLockTimerRef.current);
    }

    profileLockTimerRef.current = setTimeout(() => {
      profileLockTimerRef.current = null;
      const lockedProfileStats = summarizeSamples(samplesRef.current);
      initialProfileLockedRef.current = true;
      setIsInitialProfileLocked(true);
      console.info(
        "[ReadingBenchmark] profile-locked",
        JSON.stringify(
          buildReadingBenchmarkProfileReport({
            profileStats: lockedProfileStats,
            captureId,
            renderMode,
          }),
        ),
      );
    }, initialProfileLockMs);
  }, [captureId, renderMode]);

  const handleProfileRender = useCallback(
    (
      _id: string,
      phase: "mount" | "update" | "nested-update",
      actualDuration: number,
      baseDuration: number,
      startTime: number,
      commitTime: number,
    ) => {
      if (statsRefreshRenderRef.current) {
        return;
      }

      const sample = {
        phase,
        actualDuration,
        baseDuration,
        startTime,
        commitTime,
      };

      if (initialProfileLockedRef.current) {
        scrollRunRef.current?.profileSamples.push(sample);
        return;
      }

      samplesRef.current.push(sample);
      scheduleStatsRefresh();
      scheduleInitialProfileLock();
    },
    [scheduleInitialProfileLock, scheduleStatsRefresh],
  );

  useEffect(() => {
    if (statsRefreshRenderRef.current) {
      statsRefreshRenderRef.current = false;
    }
  }, [profileStats]);

  useEffect(() => {
    if (profileStats.commitCount > 0) {
      console.info(
        "[ReadingBenchmark] profile",
        JSON.stringify(
          buildReadingBenchmarkProfileReport({
            captureId,
            profileStats,
            renderMode,
          }),
        ),
      );
    }
  }, [captureId, profileStats, renderMode]);

  const finishScrollRun = useCallback(() => {
    if (scrollRunFinishTimerRef.current !== null) {
      clearTimeout(scrollRunFinishTimerRef.current);
      scrollRunFinishTimerRef.current = null;
    }
    const run = scrollRunRef.current;
    if (!run) {
      return;
    }

    scrollRunRef.current = null;
    const stats = finalizeScrollRun(run, getBenchmarkNow());
    setLatestScrollRunStats(stats);
    console.info(
      "[ReadingBenchmark] scroll-run",
      JSON.stringify(
        buildReadingBenchmarkScrollRunReport({ captureId, run: stats }),
      ),
    );
  }, [captureId]);

  const recordScrollRunEvent = useCallback(
    (event: NativeReadingBenchmarkEvent, run: ScrollRunDraft) => {
      run.eventCounts[event.type] = (run.eventCounts[event.type] || 0) + 1;

      if (event.type === "scroll") {
        if (run.startOffsetY === null) {
          run.startOffsetY = event.offsetY;
        }
        run.endOffsetY = event.offsetY;
        if (event.direction !== "idle") {
          run.direction = event.direction;
        }
        run.endVisibleSentence = event.activeSentenceIndex;
        return;
      }

      if (event.type === "active-sentence") {
        run.endVisibleSentence = event.sentenceIndex;
        return;
      }

      if (event.type === "viewable-range") {
        const nextRange = {
          firstIndex: event.firstIndex,
          lastIndex: event.lastIndex,
          sentenceStartIndex: event.sentenceStartIndex,
          sentenceEndIndex: event.sentenceEndIndex,
        };
        run.endItemRange = nextRange;
        run.viewableRangeSamples.push(nextRange);
        if (event.direction !== "idle") {
          run.direction = event.direction;
        }
        return;
      }

      if (event.type === "cell-layout") {
        const absDeltaY = Math.abs(event.deltaY ?? 0);
        const absDeltaHeight = Math.abs(event.deltaHeight ?? 0);
        if (
          absDeltaY > layoutShiftEpsilonPx ||
          absDeltaHeight > layoutShiftEpsilonPx
        ) {
          run.layoutShiftCount += 1;
          run.maxAbsDeltaY = Math.max(run.maxAbsDeltaY, absDeltaY);
          run.maxAbsDeltaHeight = Math.max(
            run.maxAbsDeltaHeight,
            absDeltaHeight,
          );
        }
        return;
      }

      if (event.type === "paragraph-mode" && event.itemIndex !== null) {
        const previousMode = run.rowModes.get(event.itemIndex);
        if (event.lightweight) {
          run.lightweightRows.add(event.itemIndex);
        }
        if (previousMode === true && !event.lightweight) {
          run.hydratedRows += 1;
        }
        run.rowModes.set(event.itemIndex, event.lightweight);
        return;
      }

      if (event.type === "tap") {
        run.tapEvents.push(event);
        if (event.phase === "commit") {
          run.tapCommits += 1;
        } else if (event.phase === "press-out-cancel") {
          run.tapCancels += 1;
        }
      }
    },
    [],
  );

  const handleBenchmarkEvent = useCallback(
    (event: NativeReadingBenchmarkEvent) => {
      if (stressActiveRef.current) {
        stressEventsRef.current.push(event);
      }

      if (event.type === "active-sentence") {
        latestVisibleSentenceRef.current = event.sentenceIndex;
        setCurrentVisibleSentence(event.sentenceIndex);
      }

      if (event.type === "viewable-range") {
        const nextRange = {
          firstIndex: event.firstIndex,
          lastIndex: event.lastIndex,
          sentenceStartIndex: event.sentenceStartIndex,
          sentenceEndIndex: event.sentenceEndIndex,
        };
        latestItemRangeRef.current = nextRange;
        setCurrentItemRange(nextRange);
      }

      if (event.type === "scroll-activity" && event.isScrolling) {
        if (scrollRunFinishTimerRef.current !== null) {
          clearTimeout(scrollRunFinishTimerRef.current);
          scrollRunFinishTimerRef.current = null;
        }
        if (initialProfileLockedRef.current && !scrollRunRef.current) {
          scrollRunRef.current = createScrollRunDraft({
            runId: nextScrollRunIdRef.current,
            startedAt: getBenchmarkNow(),
            startItemRange: latestItemRangeRef.current,
            startVisibleSentence: latestVisibleSentenceRef.current,
          });
          nextScrollRunIdRef.current += 1;
        }
      }

      const activeRun = scrollRunRef.current;
      const shouldLogEvent = shouldLogBenchmarkEvent(event, activeRun);
      if (activeRun) {
        recordScrollRunEvent(event, activeRun);
      }

      if (shouldLogEvent) {
        console.info(
          "[ReadingBenchmark] event",
          JSON.stringify(
            buildReadingBenchmarkEventReport({
              captureId,
              event,
              runId: scrollRunRef.current?.runId ?? null,
            }),
          ),
        );
      }

      if (event.type === "scroll-activity" && !event.isScrolling) {
        if (scrollRunFinishTimerRef.current !== null) {
          clearTimeout(scrollRunFinishTimerRef.current);
        }
        scrollRunFinishTimerRef.current = setTimeout(
          finishScrollRun,
          scrollRunSettleMs,
        );
      }
    },
    [captureId, finishScrollRun, recordScrollRunEvent],
  );

  const handleVisibleSentenceChange = useCallback((sentenceIndex: number) => {
    latestVisibleSentenceRef.current = sentenceIndex;
    setCurrentVisibleSentence(sentenceIndex);
  }, []);

  const handleViewableItemRangeChange = useCallback(
    (range: {
      firstIndex: number;
      lastIndex: number;
      direction: ReadingScrollDirection;
    }) => {
      latestItemRangeRef.current = {
        firstIndex: range.firstIndex,
        lastIndex: range.lastIndex,
        sentenceStartIndex: latestItemRangeRef.current.sentenceStartIndex,
        sentenceEndIndex: latestItemRangeRef.current.sentenceEndIndex,
      };
    },
    [],
  );

  const handleScrollActivityChange = useCallback(
    (_isScrolling: boolean) => {},
    [],
  );

  const clearReplayTimers = useCallback(() => {
    replayTimerRefs.current.forEach((timer) => clearTimeout(timer));
    replayTimerRefs.current = [];
  }, []);

  const runRestoreProbe = useCallback(() => {
    const resumeIndex = data.article.metadata?.resume_anchor?.index;
    const targetSentenceIndex =
      typeof resumeIndex === "number" && Number.isFinite(resumeIndex)
        ? resumeIndex
        : Math.min(
            Math.floor(data.allSentences.length * 0.66),
            data.allSentences.length - 1,
          );

    if (targetSentenceIndex < 0) {
      return;
    }

    if (restoreProbeTimerRef.current !== null) {
      clearTimeout(restoreProbeTimerRef.current);
      restoreProbeTimerRef.current = null;
    }

    const startedAt = getBenchmarkNow();
    console.info(
      "[ReadingBenchmark] restore-probe",
      JSON.stringify({
        captureId,
        targetSentenceIndex,
        startVisibleSentence: latestVisibleSentenceRef.current,
        startItemRange: latestItemRangeRef.current,
      }),
    );
    rendererRef.current?.jumpToSentence(targetSentenceIndex, {
      animated: false,
      align: "center",
    });

    restoreProbeTimerRef.current = setTimeout(() => {
      restoreProbeTimerRef.current = null;
      console.info(
        "[ReadingBenchmark] restore-result",
        JSON.stringify({
          captureId,
          targetSentenceIndex,
          finalVisibleSentence: latestVisibleSentenceRef.current,
          sentenceDelta:
            latestVisibleSentenceRef.current === null
              ? null
              : latestVisibleSentenceRef.current - targetSentenceIndex,
          finalItemRange: latestItemRangeRef.current,
          durationMs: getBenchmarkNow() - startedAt,
        }),
      );
    }, 1400);
  }, [
    captureId,
    data.allSentences.length,
    data.article.metadata?.resume_anchor,
  ]);

  const runReplayProbe = useCallback(() => {
    clearReplayTimers();

    const lastSentenceIndex = data.allSentences.length - 1;
    const targets = Array.from(
      new Set(
        [
          0,
          Math.floor(lastSentenceIndex * 0.25),
          Math.floor(lastSentenceIndex * 0.5),
          Math.floor(lastSentenceIndex * 0.75),
          lastSentenceIndex,
        ].filter((index) => index >= 0),
      ),
    );
    if (!targets.length) {
      return;
    }

    const replayId = nextReplayIdRef.current;
    nextReplayIdRef.current += 1;
    const steps: ReadingBenchmarkReplayStepStats[] = [];
    console.info(
      "[ReadingBenchmark] replay-start",
      JSON.stringify({ captureId, replayId, targets }),
    );

    const runStep = (stepIndex: number) => {
      const targetSentenceIndex = targets[stepIndex];
      if (targetSentenceIndex === undefined) {
        console.info(
          "[ReadingBenchmark] replay-summary",
          JSON.stringify({
            captureId,
            ...summarizeReadingBenchmarkReplaySteps({ replayId, steps }),
          }),
        );
        return;
      }

      const startedAt = getBenchmarkNow();
      rendererRef.current?.jumpToSentence(targetSentenceIndex, {
        animated: false,
        align: "center",
      });

      const timer = setTimeout(() => {
        replayTimerRefs.current = replayTimerRefs.current.filter(
          (currentTimer) => currentTimer !== timer,
        );
        const step = buildReadingBenchmarkReplayStepReport({
          replayId,
          stepIndex,
          targetSentenceIndex,
          finalVisibleSentence: latestVisibleSentenceRef.current,
          finalItemRange: cloneItemRange(latestItemRangeRef.current),
          durationMs: getBenchmarkNow() - startedAt,
        });
        steps.push(step);
        console.info(
          "[ReadingBenchmark] replay-step",
          JSON.stringify({ captureId, ...step }),
        );
        runStep(stepIndex + 1);
      }, replayStepSettleMs);

      replayTimerRefs.current.push(timer);
    };

    runStep(0);
  }, [captureId, clearReplayTimers, data.allSentences.length]);

  const stopStressHeartbeat = useCallback(() => {
    if (stressHeartbeatTimerRef.current !== null) {
      clearInterval(stressHeartbeatTimerRef.current);
      stressHeartbeatTimerRef.current = null;
    }
  }, []);

  const clearStressTimers = useCallback(() => {
    backgroundLoadTimerRefs.current.forEach((timer) => clearTimeout(timer));
    backgroundLoadTimerRefs.current = [];
    if (stressSummaryTimerRef.current !== null) {
      clearTimeout(stressSummaryTimerRef.current);
      stressSummaryTimerRef.current = null;
    }
    stopStressHeartbeat();
    stressActiveRef.current = false;
  }, [stopStressHeartbeat]);

  const logStressSummaries = useCallback(
    (mode: BenchmarkStressMode) => {
      const events = stressEventsRef.current;
      console.info(
        "[ReadingBenchmark] background-load-summary",
        JSON.stringify({
          captureId,
          mode,
          ...summarizeReadingBenchmarkBackgroundLoading(events),
        }),
      );
      console.info(
        "[ReadingBenchmark] runtime-health",
        JSON.stringify({
          captureId,
          mode,
          ...summarizeReadingBenchmarkRuntimeHealth(events),
        }),
      );
      console.info(
        "[ReadingBenchmark] layout-shift-summary",
        JSON.stringify({
          captureId,
          mode,
          ...summarizeReadingBenchmarkLayoutShift(events),
        }),
      );
      console.info(
        "[ReadingBenchmark] tap-delivery",
        JSON.stringify({
          captureId,
          mode,
          ...summarizeReadingBenchmarkTapDelivery(events),
        }),
      );
    },
    [captureId],
  );

  const startStressHeartbeat = useCallback(() => {
    if (stressHeartbeatTimerRef.current !== null) {
      return;
    }
    lastHeartbeatAtRef.current = getBenchmarkNow();
    stressHeartbeatTimerRef.current = setInterval(() => {
      const now = getBenchmarkNow();
      const elapsedMs = now - lastHeartbeatAtRef.current;
      lastHeartbeatAtRef.current = now;
      handleBenchmarkEvent({
        type: "js-heartbeat",
        lagMs: Math.max(0, elapsedMs - stressHeartbeatIntervalMs),
        isScrolling: scrollRunRef.current !== null,
        pendingBackgroundUpdates:
          asyncCollocationStore.getSnapshot().pendingBatchCount,
        eventTimeMs: now,
      });
    }, stressHeartbeatIntervalMs);
  }, [asyncCollocationStore, handleBenchmarkEvent]);

  const finishStressRun = useCallback(
    (mode: BenchmarkStressMode, totalSentenceCount: number) => {
      markMobilePerformance("reading:benchmark:run:end");
      measureMobilePerformance(
        "reading:benchmark:run",
        "reading:benchmark:run:start",
        "reading:benchmark:run:end",
      );
      handleBenchmarkEvent({
        type: "background-load-end",
        batchId: null,
        sentenceCount: totalSentenceCount,
        listenerCount: 0,
        pendingBatchCount: 0,
        delayMs: 0,
        cpuBurnMs: 0,
        reason: mode,
        eventTimeMs: getBenchmarkNow(),
      });
      logStressSummaries(mode);
      stopStressHeartbeat();
      stressActiveRef.current = false;
      stressSummaryTimerRef.current = null;
    },
    [handleBenchmarkEvent, logStressSummaries, stopStressHeartbeat],
  );

  const startStressRun = useCallback(
    (
      mode: Exclude<
        BenchmarkStressMode,
        "static" | "real-resume" | "pinned-chunks"
      >,
    ) => {
      clearStressTimers();
      markMobilePerformance("reading:benchmark:run:start");
      asyncCollocationStore.reset();
      stressEventsRef.current = [];
      stressActiveRef.current = true;
      setStressMode(mode);
      startStressHeartbeat();

      const sentences = data.allSentences;
      const batches = createSentenceBatches(sentences, stressBatchSize);
      handleBenchmarkEvent({
        type: "background-load-start",
        batchId: null,
        sentenceCount: sentences.length,
        listenerCount: 0,
        pendingBatchCount: batches.length,
        delayMs: 0,
        cpuBurnMs: 0,
        reason: mode,
        eventTimeMs: getBenchmarkNow(),
      });

      if (mode === "scroll-down-loading") {
        rendererRef.current?.jumpToSentence(0, {
          animated: false,
          align: "center",
        });
        const timer = setTimeout(() => {
          rendererRef.current?.jumpToSentence(
            Math.max(0, Math.floor(sentences.length * 0.82)),
            { animated: true, align: "center" },
          );
        }, stressBatchDelayMs);
        backgroundLoadTimerRefs.current.push(timer);
      }

      if (mode === "scroll-up-loading") {
        rendererRef.current?.jumpToSentence(
          Math.max(0, Math.floor(sentences.length * 0.9)),
          { animated: false, align: "center" },
        );
        const timer = setTimeout(() => {
          rendererRef.current?.jumpToSentence(
            Math.max(0, Math.floor(sentences.length * 0.18)),
            { animated: true, align: "center" },
          );
        }, stressBatchDelayMs);
        backgroundLoadTimerRefs.current.push(timer);
      }

      if (mode === "tap-while-loading") {
        rendererRef.current?.jumpToSentence(
          Math.max(0, latestVisibleSentenceRef.current ?? 0),
          { animated: false, align: "center" },
        );
      }

      batches.forEach((batch, index) => {
        const delayMs = stressBatchDelayMs * (index + 1);
        const timer = setTimeout(() => {
          backgroundLoadTimerRefs.current =
            backgroundLoadTimerRefs.current.filter(
              (currentTimer) => currentTimer !== timer,
            );
          const report = asyncCollocationStore.publishBatch(batch, {
            batchId: index + 1,
            delayMs,
            cpuBurnMs: mode === "async-burst" ? 8 : 16,
            reason: mode,
          });
          handleBenchmarkEvent({
            type: "background-load-batch",
            batchId: report.batchId,
            sentenceCount: report.sentenceCount,
            listenerCount: report.listenerCount,
            pendingBatchCount: Math.max(0, batches.length - index - 1),
            delayMs: report.delayMs,
            cpuBurnMs: report.cpuBurnMs,
            reason: report.reason,
            eventTimeMs: getBenchmarkNow(),
          });
        }, delayMs);
        backgroundLoadTimerRefs.current.push(timer);
      });

      stressSummaryTimerRef.current = setTimeout(
        () => finishStressRun(mode, sentences.length),
        stressBatchDelayMs * (batches.length + 1) + stressSummarySettleMs,
      );
    },
    [
      asyncCollocationStore,
      clearStressTimers,
      data.allSentences,
      finishStressRun,
      handleBenchmarkEvent,
      startStressHeartbeat,
    ],
  );

  const switchToStaticMode = useCallback(() => {
    clearStressTimers();
    asyncCollocationStore.reset();
    stressEventsRef.current = [];
    setStressMode("static");
  }, [asyncCollocationStore, clearStressTimers]);

  const switchToRealResumeHarness = useCallback(() => {
    clearStressTimers();
    asyncCollocationStore.reset();
    stressEventsRef.current = [];
    setStressMode("real-resume");
  }, [asyncCollocationStore, clearStressTimers]);

  const switchToPinnedChunks = useCallback(() => {
    clearStressTimers();
    asyncCollocationStore.reset();
    stressEventsRef.current = [];
    setStressMode("pinned-chunks");
    setRendererKey((value) => value + 1);
  }, [asyncCollocationStore, clearStressTimers]);

  useEffect(() => {
    return () => {
      if (statsTimerRef.current !== null) {
        clearTimeout(statsTimerRef.current);
      }
      if (profileLockTimerRef.current !== null) {
        clearTimeout(profileLockTimerRef.current);
      }
      if (scrollRunFinishTimerRef.current !== null) {
        clearTimeout(scrollRunFinishTimerRef.current);
      }
      if (restoreProbeTimerRef.current !== null) {
        clearTimeout(restoreProbeTimerRef.current);
      }
      clearReplayTimers();
      clearStressTimers();
    };
  }, [clearReplayTimers, clearStressTimers]);

  const resetBenchmark = useCallback(() => {
    clearStressTimers();
    asyncCollocationStore.reset();
    if (statsTimerRef.current !== null) {
      clearTimeout(statsTimerRef.current);
      statsTimerRef.current = null;
    }
    if (profileLockTimerRef.current !== null) {
      clearTimeout(profileLockTimerRef.current);
      profileLockTimerRef.current = null;
    }
    if (scrollRunFinishTimerRef.current !== null) {
      clearTimeout(scrollRunFinishTimerRef.current);
      scrollRunFinishTimerRef.current = null;
    }
    if (restoreProbeTimerRef.current !== null) {
      clearTimeout(restoreProbeTimerRef.current);
      restoreProbeTimerRef.current = null;
    }
    clearReplayTimers();
    statsRefreshRenderRef.current = false;
    initialProfileLockedRef.current = false;
    scrollRunRef.current = null;
    latestVisibleSentenceRef.current = null;
    latestItemRangeRef.current = emptyItemRange;
    stressEventsRef.current = [];
    nextScrollRunIdRef.current = 1;
    setCaptureId(createReadingBenchmarkCaptureId());
    setStressMode("static");
    setIsInitialProfileLocked(false);
    setLatestScrollRunStats(null);
    setCurrentVisibleSentence(null);
    setCurrentItemRange(emptyItemRange);
    samplesRef.current = [];
    setProfileStats(initialStats);
    setRendererKey((value) => value + 1);
  }, [asyncCollocationStore, clearReplayTimers, clearStressTimers]);

  const switchCorpusVariant = useCallback(() => {
    resetBenchmark();
    setBenchmarkRepeatCount((value) => (value === 1 ? 4 : 1));
  }, [resetBenchmark]);

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <View
        className="border-b border-border-default bg-surface-card px-4 pb-3 pt-3"
        style={nativeWindFallbacks.borderDefault}
      >
        <View className="flex-row items-center justify-between">
          <TouchableOpacity
            className="rounded-full border border-border-default bg-surface-raised px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => router.back()}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.back")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default bg-surface-raised px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={resetBenchmark}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.resetRun")}
            </Text>
          </TouchableOpacity>
        </View>

        <Text className="mt-3 text-text-primary text-xl font-bold">
          {t("diagnostics:readingBenchmark.title")}
        </Text>
        <Text className="mt-1 text-text-muted text-xs leading-5">
          {data.harSummary.title}
        </Text>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mt-3"
          contentContainerStyle={{ gap: 8, paddingRight: 12 }}
        >
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.corpus")}
            value={data.corpusVariant}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.sentences")}
            value={formatter.formatNumber(data.allSentences.length)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.nodes")}
            value={formatter.formatNumber(normalized.nodes.length)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.lookups")}
            value={formatter.formatNumber(data.lookupItems.length)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.collocations")}
            value={`${formatter.formatNumber(data.collocationCount)}/${formatter.formatNumber(data.collocationSentenceCount)}`}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.commits")}
            value={formatter.formatNumber(profileStats.commitCount)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.mount")}
            value={formatMilliseconds(profileStats.mountActualMs)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.last")}
            value={formatMilliseconds(profileStats.lastActualMs)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.max")}
            value={formatMilliseconds(profileStats.maxActualMs)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.average")}
            value={formatMilliseconds(profileStats.averageActualMs)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.base")}
            value={formatMilliseconds(profileStats.lastBaseMs)}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.initial")}
            value={t(
              isInitialProfileLocked
                ? "diagnostics:readingBenchmark.states.locked"
                : "diagnostics:readingBenchmark.states.capturing",
            )}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.stress")}
            value={t(STRESS_MODE_KEYS[stressMode])}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.visible")}
            value={
              currentVisibleSentence === null
                ? "-"
                : formatter.formatNumber(currentVisibleSentence)
            }
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.items")}
            value={
              currentItemRange.firstIndex === null
                ? "-"
                : `${formatter.formatNumber(currentItemRange.firstIndex)}-${formatter.formatNumber(currentItemRange.lastIndex ?? currentItemRange.firstIndex)}`
            }
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.capture")}
            value={captureId}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.scrollRun")}
            value={
              latestScrollRunStats
                ? `#${formatter.formatNumber(latestScrollRunStats.runId)} ${formatter.formatNumber(latestScrollRunStats.deltaY ?? 0)}`
                : "-"
            }
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.scrollMax")}
            value={
              latestScrollRunStats
                ? formatMilliseconds(
                    latestScrollRunStats.profileStats.maxActualMs,
                  )
                : "-"
            }
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.layoutShifts")}
            value={formatter.formatNumber(
              latestScrollRunStats?.layoutShiftCount ?? 0,
            )}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.hydrate")}
            value={formatter.formatNumber(
              latestScrollRunStats?.hydratedRows ?? 0,
            )}
          />
          <MetricPill
            label={t("diagnostics:readingBenchmark.metrics.tapCommitCancel")}
            value={`${formatter.formatNumber(latestScrollRunStats?.tapCommits ?? 0)}/${formatter.formatNumber(latestScrollRunStats?.tapCancels ?? 0)}`}
          />
        </ScrollView>

        <View className="mt-3 flex-row flex-wrap gap-2">
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={switchCorpusVariant}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t(
                benchmarkRepeatCount === 1
                  ? "diagnostics:readingBenchmark.actions.longX4"
                  : "diagnostics:readingBenchmark.actions.baseline",
              )}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={switchToStaticMode}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.static")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => startStressRun("async-burst")}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.asyncBurst")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => startStressRun("scroll-down-loading")}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.scrollDownLoading")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => startStressRun("scroll-up-loading")}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.scrollUpLoading")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => startStressRun("tap-while-loading")}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.tapWhileLoading")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={switchToRealResumeHarness}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.realResume")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={switchToPinnedChunks}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.pinnedChunks")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={runRestoreProbe}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.restoreProbe")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            className="rounded-full border border-border-default px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
            onPress={runReplayProbe}
          >
            <Text className="text-text-secondary text-[11px] font-bold uppercase">
              {t("diagnostics:readingBenchmark.actions.replayProbe")}
            </Text>
          </TouchableOpacity>
          <Text className="self-center text-text-muted text-[11px] leading-4">
            {t("diagnostics:readingBenchmark.hint")}
          </Text>
        </View>
      </View>

      <View className="flex-1 bg-surface-canvas" style={surfaces.page}>
        {stressMode === "real-resume" ? (
          <ReadingBenchmarkResumeHarness
            captureId={captureId}
            data={data}
            onBenchmarkEvent={handleBenchmarkEvent}
          />
        ) : stressMode === "pinned-chunks" ? (
          <Profiler
            id={`ReadingBenchmark:${renderMode}:${rendererKey}`}
            onRender={handleProfileRender}
          >
            <ReadingBenchmarkPinnedChunks
              ref={rendererRef}
              captureId={captureId}
              data={data}
              normalized={normalized}
              collocationStore={staticCollocationStore}
              highlightSet={highlightSet}
              onBenchmarkEvent={handleBenchmarkEvent}
              onScrollActivityChange={handleScrollActivityChange}
              onViewableItemRangeChange={handleViewableItemRangeChange}
              onVisibleSentenceChange={handleVisibleSentenceChange}
            />
          </Profiler>
        ) : (
          <ProfiledReadingBenchmarkRenderer
            data={data}
            normalized={normalized}
            collocationStore={collocationStore}
            renderMode={renderMode}
            rendererKey={rendererKey}
            rendererRef={rendererRef}
            highlightSet={highlightSet}
            onBenchmarkEvent={handleBenchmarkEvent}
            onProfileRender={handleProfileRender}
            onScrollActivityChange={handleScrollActivityChange}
            onViewableItemRangeChange={handleViewableItemRangeChange}
            onVisibleSentenceChange={handleVisibleSentenceChange}
          />
        )}
      </View>
    </SafeAreaView>
  );
}
