import { useI18n } from "@noquitlingo/i18n/react";
import {
  nativeProseColumn,
  ProseWidthContext,
  useProseTypeChange,
} from "./proseLayout";
import { NativeFirstLineIndent } from "./NativeFirstLineIndent";
import { hasAuthoredTitle, NativeArticleHeader } from "./NativeArticleHeader";
import { getNativeSourceTextStyle } from "./sourceTextLayout";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  startTransition,
  useState,
} from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type NativeScrollEvent,
} from "react-native";
import { LayoutText as Text } from "../../../components/ui/ChromeText";
import {
  canSampleParagraph,
  ReadingAnchor,
  ReflowBoundary,
} from "../../../../modules/reading-end-anchor";
import { GestureDetector } from "react-native-gesture-handler";
import type { Collocation, CollocationStore } from "@noquitlingo/shared";
import {
  markMobilePerformance,
  measureMobilePerformance,
} from "../../../utils/mobilePerformanceMarks";
import { rgbaToken } from "../../../styles";
import { useToolbarScrollsToTop } from "../../../lib/mobileWindowInsets";
import { buildReadingAssetUrl } from "../readingAssetUrl";
import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import { NativeMathImageCompanion } from "./NativeMathImageCompanion";
import {
  getNativeInlineSemanticStyle,
  type NativeInteractiveLookupScope,
} from "./NativeSentence";
import { buildNativeInlineTextRuns } from "./inlineSemantics";
import {
  ReadingContinuationFooter,
  useReadingContinuation,
  type ReadingContinuationLink,
} from "./ReadingContinuation";
import { ReadingFinaleFooter } from "./ReadingFinalePull";
import type {
  NativeReadingBenchmarkEvent,
  NativeReadingNode,
  ReadingScrollDirection,
  ReadingTouchState,
} from "./types";
import type { NativeReadingRendererHandle } from "./NativeReadingRenderer";
import {
  buildPinnedChunkPlan,
  collectPinnedChunkSentences,
  findPinnedChunkForSentence,
  selectInitialPinnedChunks,
  type PinnedReadingChunk,
} from "./pinnedReadingChunks";
import {
  resolvePinnedCurrentSentenceAnchor,
  shouldPublishPinnedAnchor,
} from "./pinnedAnchorSelection";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

interface NativePinnedReadingRendererProps {
  nodes: NativeReadingNode[];
  sentenceToNodeIndex: Record<number, number>;
  collocationStore?: CollocationStore;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
  showHighlights?: boolean;
  interactiveLookupScope?: NativeInteractiveLookupScope;
  emphasizedStudyWordSet?: Set<string>;
  emphasizedStudyPhraseSet?: Set<string>;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, unknown>;
  getCollocations?: (sentence: string) => Collocation[];
  onWordPress?: (
    word: string,
    sentence: string,
    sentenceIndex: number,
    keyWord?: string,
  ) => void;
  onSentencePress?: (
    sentence: string,
    sentenceIndex: number,
    unclearInfo?: unknown,
  ) => void;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisibleSentenceChange?: (sentenceIndex: number) => void;
  onViewableSentenceAnchorChange?: (sentenceIndex: number) => void;
  onViewableItemRangeChange?: (range: {
    firstIndex: number;
    lastIndex: number;
    direction: ReadingScrollDirection;
  }) => void;
  onScrollActivityChange?: (isScrolling: boolean) => void;
  onUserScrollBegin?: () => void;
  onScrollPositionChange?: (
    offset: number,
    viewportHeight?: number,
    userDriven?: boolean,
    hasEarlierChunks?: boolean,
  ) => void;
  contentTopInset?: number;
  contentBottomInset?: number;
  onBenchmarkEvent?: (event: NativeReadingBenchmarkEvent) => void;
  debugLabel?: string;
  showChunkMarkers?: boolean;
  maxParagraphsPerChunk?: number;
  initialChunkCount?: number;
  initialSentenceIndex?: number | null;
  initialAfterChunkCount?: number;
  nextSection?: ReadingContinuationLink | null;
  onNavigateToSection?: (sourceId: string) => void | Promise<void>;
}

type ItemLayout = {
  y: number;
  height: number;
};

type PendingJump = {
  sentenceIndex: number;
  animated: boolean;
  align: "start" | "center";
  expiresAt: number;
  coarseScrolled: boolean;
  explicitTarget?: boolean;
  onSettled?: () => void;
};

type ItemLocalLayout = {
  chunkIndex: number;
  layout: ItemLayout;
};

type SentenceLocalLayout = {
  itemIndex: number;
  localY: number;
  height: number;
};

type MountedChunkRange = {
  start: number;
  end: number;
};

type PendingPrependCompensation = {
  startIndex: number;
  endIndex: number;
  previousOffsetY: number;
};

const pinnedChunkReason = "pinned-chunks";
const defaultMaxParagraphsPerPinnedChunk = 4;
const defaultInitialPinnedChunkCount = 2;
const defaultInitialAfterPinnedChunkCount = 1;
const appendThresholdMinPx = 900;
const appendThresholdViewportMultiplier = 1.25;
const prependThresholdMinPx = 120;
const prependThresholdViewportMultiplier = 0.18;
const appendBufferChunkCount = 1;
const scrollActivityIdleMs = 220;
const benchmarkScrollReportIntervalMs = 120;

const emptyMountedChunkRange: MountedChunkRange = { start: 0, end: -1 };

const getNow = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

const scheduleAfterCurrentFrame = (callback: () => void) => {
  let cancelled = false;
  let frameId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const run = () => {
    if (!cancelled) {
      callback();
    }
  };

  if (typeof requestAnimationFrame === "function") {
    frameId = requestAnimationFrame(() => {
      frameId = null;
      timerId = setTimeout(() => {
        timerId = null;
        run();
      }, 0);
    });
  } else {
    timerId = setTimeout(() => {
      timerId = null;
      run();
    }, 0);
  }

  return () => {
    cancelled = true;
    if (frameId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(frameId);
      frameId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };
};

const getNodeSentenceRange = (node: NativeReadingNode | undefined) => {
  if (node?.kind !== "paragraph") {
    return { sentenceStartIndex: null, sentenceEndIndex: null };
  }
  return {
    sentenceStartIndex: node.sentenceStartIndex,
    sentenceEndIndex: node.sentenceEndIndex,
  };
};

const getChunkDisplayRange = (chunk: PinnedReadingChunk) => {
  const start =
    chunk.sentenceStartIndex === null ? "-" : String(chunk.sentenceStartIndex);
  const end =
    chunk.sentenceEndIndex === null ? "-" : String(chunk.sentenceEndIndex);
  return `${start}-${end}`;
};

const getVisibleItemRange = ({
  itemLayouts,
  nodes,
  offsetY,
  viewportHeight,
}: {
  itemLayouts: Map<number, ItemLayout>;
  nodes: NativeReadingNode[];
  offsetY: number;
  viewportHeight: number;
}) => {
  const viewportTop = offsetY;
  const viewportBottom = offsetY + viewportHeight;
  let firstIndex: number | null = null;
  let lastIndex: number | null = null;
  let sentenceStartIndex: number | null = null;
  let sentenceEndIndex: number | null = null;

  itemLayouts.forEach((layout, index) => {
    if (layout.y + layout.height < viewportTop || layout.y > viewportBottom) {
      return;
    }

    firstIndex = firstIndex === null ? index : Math.min(firstIndex, index);
    lastIndex = lastIndex === null ? index : Math.max(lastIndex, index);

    const range = getNodeSentenceRange(nodes[index]);
    if (range.sentenceStartIndex !== null) {
      sentenceStartIndex =
        sentenceStartIndex === null
          ? range.sentenceStartIndex
          : Math.min(sentenceStartIndex, range.sentenceStartIndex);
    }
    if (range.sentenceEndIndex !== null) {
      sentenceEndIndex =
        sentenceEndIndex === null
          ? range.sentenceEndIndex
          : Math.max(sentenceEndIndex, range.sentenceEndIndex);
    }
  });

  if (firstIndex === null || lastIndex === null) {
    return null;
  }

  return {
    firstIndex,
    lastIndex,
    sentenceStartIndex,
    sentenceEndIndex,
  };
};

const NativePinnedReadingRendererBase = forwardRef<
  NativeReadingRendererHandle,
  NativePinnedReadingRendererProps
>(function NativePinnedReadingRenderer(
  {
    nodes,
    sentenceToNodeIndex,
    collocationStore,
    sourceId,
    baseUrl = "",
    accessToken,
    documentRevision,
    imageDeliveryUrls,
    showHighlights = true,
    interactiveLookupScope = "all",
    emphasizedStudyWordSet,
    emphasizedStudyPhraseSet,
    highlightSet,
    studyWordSet,
    studyPhraseSet,
    wordbookPhraseSet,
    knownWords,
    unclearSentenceMap,
    getCollocations,
    onWordPress,
    onSentencePress,
    onImagePress,
    onVisibleSentenceChange,
    onViewableSentenceAnchorChange,
    onViewableItemRangeChange,
    onScrollActivityChange,
    onUserScrollBegin,
    onScrollPositionChange,
    contentTopInset = 0,
    contentBottomInset,
    onBenchmarkEvent,
    debugLabel,
    showChunkMarkers = false,
    maxParagraphsPerChunk = defaultMaxParagraphsPerPinnedChunk,
    initialChunkCount = defaultInitialPinnedChunkCount,
    initialSentenceIndex,
    initialAfterChunkCount = defaultInitialAfterPinnedChunkCount,
    nextSection,
    onNavigateToSection,
  },
  ref,
) {
  const { themeId } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const plan = useMemo(
    () => buildPinnedChunkPlan(nodes, { maxParagraphsPerChunk }),
    [maxParagraphsPerChunk, nodes],
  );
  const initialChunkRange = useMemo<MountedChunkRange>(() => {
    const targetSentenceIndex =
      typeof initialSentenceIndex === "number" &&
      Number.isFinite(initialSentenceIndex)
        ? initialSentenceIndex
        : null;
    const initialChunkIndexes = selectInitialPinnedChunks(plan, {
      targetSentenceIndex,
      initialChunkCount,
      afterTargetChunkCount: initialAfterChunkCount,
    });
    if (!initialChunkIndexes.length) {
      return emptyMountedChunkRange;
    }

    return {
      start: initialChunkIndexes[0],
      end: initialChunkIndexes[initialChunkIndexes.length - 1],
    };
  }, [initialAfterChunkCount, initialChunkCount, initialSentenceIndex, plan]);
  const [mountedChunkRange, setMountedChunkRange] =
    useState<MountedChunkRange>(initialChunkRange);
  const mountedChunkRangeRef = useRef<MountedChunkRange>(initialChunkRange);
  const [preservePrepends, setPreservePrepends] = useState(
    initialChunkRange.start > 0,
  );
  const pendingTop = useRef(false);
  const isFinalChunkMounted =
    plan.chunks.length === 0 || mountedChunkRange.end >= plan.chunks.length - 1;
  const visibleNextSection = isFinalChunkMounted ? nextSection : null;
  const continuation = useReadingContinuation({
    contentKey: `${nodes.length}:${nodes.at(-1)?.nodeId || "empty"}`,
    nextSection: visibleNextSection,
    onNavigateToSection,
    allowFinale: isFinalChunkMounted,
  });
  const scrollsToTop = useToolbarScrollsToTop();
  const scrollRef = useRef<ScrollView | null>(null);
  const chunkLayoutsRef = useRef<Map<number, ItemLayout>>(new Map());
  const itemLayoutsRef = useRef<Map<number, ItemLayout>>(new Map());
  const itemLocalLayoutsRef = useRef<Map<number, ItemLocalLayout>>(new Map());
  const sentenceLayoutsRef = useRef<Map<number, ItemLayout>>(new Map());
  const sentenceLocalLayoutsRef = useRef<Map<number, SentenceLocalLayout>>(
    new Map(),
  );
  // Reverse index: itemIndex -> set of sentenceIndices belonging to that item.
  // Lets `recordItemLayout` update only the sentences inside the changed item
  // instead of iterating every measured sentence, which was O(total_sentences)
  // per item layout and the dominant cost for resume-from-home on long
  // articles (collectively O(N²) across initial chunk mounts).
  const itemIndexToSentenceIndicesRef = useRef<Map<number, Set<number>>>(
    new Map(),
  );
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const scrollDirectionRef = useRef<ReadingScrollDirection>("idle");
  const lastScrollEventAtRef = useRef(0);
  const lastBenchmarkScrollReportAtRef = useRef(0);
  const isScrollActiveRef = useRef(false);
  const [anchor, setAnchor] = useState<
    "end" | { index: number; fraction: number; width?: number } | null
  >(null);
  const holdSentence = useRef(false);
  const releaseAnchor = useCallback(() => {
    holdSentence.current = false;
    setAnchor(null);
  }, []);
  const isDraggingRef = useRef(false);
  const isMomentumRef = useRef(false);
  const lastDragStartAtRef = useRef<number | null>(null);
  const lastScrollEndAtRef = useRef<number | null>(null);
  const lastMomentumEndAtRef = useRef<number | null>(null);
  const pendingJumpRef = useRef<PendingJump | null>(null);
  const jumpExpiry = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduledAppendCancelRef = useRef<(() => void) | null>(null);
  const scheduledAppendTargetRef = useRef<number | null>(null);
  const scheduledAppendReasonRef = useRef(pinnedChunkReason);
  // A scheduled transition updates mountedChunkRangeRef before React commits the
  // matching tree. Without this gate, repeated layout/scroll callbacks can use
  // that speculative range to queue every remaining chunk into one commit.
  const appendAwaitingCommitRef = useRef(false);
  const appendedChunksRef = useRef<Set<number>>(new Set());
  const pendingPrependCompensationRef =
    useRef<PendingPrependCompensation | null>(null);
  const lastVisibleSentenceRef = useRef<number | null>(null);
  const onBenchmarkEventRef = useRef(onBenchmarkEvent);
  const onScrollActivityChangeRef = useRef(onScrollActivityChange);
  const onVisibleSentenceChangeRef = useRef(onVisibleSentenceChange);
  const onViewableSentenceAnchorChangeRef = useRef(
    onViewableSentenceAnchorChange,
  );
  const onViewableItemRangeChangeRef = useRef(onViewableItemRangeChange);

  const mountedChunks = useMemo(
    () =>
      mountedChunkRange.end >= mountedChunkRange.start
        ? plan.chunks.slice(mountedChunkRange.start, mountedChunkRange.end + 1)
        : [],
    [mountedChunkRange, plan.chunks],
  );

  useEffect(() => {
    onBenchmarkEventRef.current = onBenchmarkEvent;
  }, [onBenchmarkEvent]);

  useEffect(() => {
    onScrollActivityChangeRef.current = onScrollActivityChange;
  }, [onScrollActivityChange]);

  useEffect(() => {
    onVisibleSentenceChangeRef.current = onVisibleSentenceChange;
  }, [onVisibleSentenceChange]);

  useEffect(() => {
    onViewableSentenceAnchorChangeRef.current = onViewableSentenceAnchorChange;
  }, [onViewableSentenceAnchorChange]);

  useEffect(() => {
    onViewableItemRangeChangeRef.current = onViewableItemRangeChange;
  }, [onViewableItemRangeChange]);

  const emitBenchmarkEvent = useCallback(
    (event: NativeReadingBenchmarkEvent) => {
      if (event.type === "tap" && event.phase === "press-in") {
        markMobilePerformance("reading:lookup:start");
      }
      if (event.type === "lookup-handler-end") {
        markMobilePerformance("reading:lookup:end");
        measureMobilePerformance(
          "reading:lookup:latency",
          "reading:lookup:start",
          "reading:lookup:end",
        );
      }
      onBenchmarkEventRef.current?.(event);
    },
    [],
  );

  useEffect(() => {
    mountedChunkRangeRef.current = mountedChunkRange;
    appendAwaitingCommitRef.current = false;
  }, [mountedChunkRange]);

  const setScrollActivity = useCallback(
    (isScrolling: boolean) => {
      if (isScrollActiveRef.current === isScrolling) {
        return;
      }

      if (isScrolling) {
        markMobilePerformance("reading:scroll:start");
      } else {
        markMobilePerformance("reading:scroll:end");
        measureMobilePerformance(
          "reading:scroll:active",
          "reading:scroll:start",
          "reading:scroll:end",
        );
      }
      isScrollActiveRef.current = isScrolling;
      onScrollActivityChangeRef.current?.(isScrolling);
      emitBenchmarkEvent({
        type: "scroll-activity",
        isScrolling,
        offsetY: scrollOffsetRef.current,
        direction: scrollDirectionRef.current,
        lightweightRowsPending: 0,
      });
    },
    [emitBenchmarkEvent],
  );

  const scheduleScrollIdle = useCallback(() => {
    if (scrollIdleTimerRef.current !== null) {
      clearTimeout(scrollIdleTimerRef.current);
    }
    scrollIdleTimerRef.current = setTimeout(() => {
      scrollIdleTimerRef.current = null;
      if (!isDraggingRef.current && !isMomentumRef.current) {
        setScrollActivity(false);
      }
    }, scrollActivityIdleMs);
  }, [setScrollActivity]);

  const getScrollTouchState = useCallback((): ReadingTouchState => {
    const now = getNow();
    return {
      isScrollActive: isScrollActiveRef.current,
      isDragging: isDraggingRef.current,
      isMomentum: isMomentumRef.current,
      sinceScrollEndMs:
        lastScrollEndAtRef.current === null
          ? null
          : now - lastScrollEndAtRef.current,
      sinceMomentumEndMs:
        lastMomentumEndAtRef.current === null
          ? null
          : now - lastMomentumEndAtRef.current,
      sinceLastScrollEventMs:
        lastScrollEventAtRef.current === 0
          ? null
          : now - lastScrollEventAtRef.current,
      sinceDragStartMs:
        !isDraggingRef.current || lastDragStartAtRef.current === null
          ? null
          : Math.max(0, now - lastDragStartAtRef.current),
    };
  }, []);

  const prepareChunkSentences = useCallback(
    (chunk: PinnedReadingChunk) => {
      const chunkSentences = collectPinnedChunkSentences(chunk);
      chunkSentences.forEach((sentence) => {
        if (collocationStore) {
          collocationStore.getCollocations(sentence);
        } else {
          getCollocations?.(sentence);
        }
      });
      collocationStore?.getSentencesSnapshot(chunkSentences);
    },
    [collocationStore, getCollocations],
  );

  const publishChunkAppendEvents = useCallback(
    (
      mountedRange: MountedChunkRange,
      reason = pinnedChunkReason,
      changedRange: MountedChunkRange = mountedRange,
    ) => {
      const mountedStart = Math.max(0, mountedRange.start);
      const mountedEnd = Math.min(plan.chunks.length - 1, mountedRange.end);
      if (mountedEnd < mountedStart) {
        return;
      }
      const start = Math.max(mountedStart, changedRange.start);
      const end = Math.min(mountedEnd, changedRange.end);
      if (end < start) return;

      const mountedChunkCount = mountedEnd - mountedStart + 1;
      const unmountedChunkCount =
        mountedStart + Math.max(0, plan.chunks.length - mountedEnd - 1);

      for (let index = start; index <= end; index += 1) {
        const chunk = plan.chunks[index];
        if (!chunk || appendedChunksRef.current.has(index)) {
          continue;
        }

        prepareChunkSentences(chunk);
        appendedChunksRef.current.add(index);
        const now = getNow();
        emitBenchmarkEvent({
          type: "background-load-batch",
          batchId: index + 1,
          sentenceCount: chunk.sentenceCount,
          listenerCount: 0,
          pendingBatchCount: unmountedChunkCount,
          delayMs: 0,
          cpuBurnMs: 0,
          reason,
          eventTimeMs: now,
        });
        emitBenchmarkEvent({
          type: "pinned-chunk-append",
          chunkIndex: index,
          mountedChunkCount,
          totalChunkCount: plan.chunks.length,
          nodeStartIndex: chunk.nodeStartIndex,
          nodeEndIndex: chunk.nodeEndIndex,
          sentenceStartIndex: chunk.sentenceStartIndex,
          sentenceEndIndex: chunk.sentenceEndIndex,
          sentenceCount: chunk.sentenceCount,
          reason,
          eventTimeMs: now,
        });
      }
    },
    [emitBenchmarkEvent, plan.chunks, prepareChunkSentences],
  );

  const appendChunksThrough = useCallback(
    (chunkIndex: number, reason = pinnedChunkReason) => {
      if (!plan.chunks.length) {
        return;
      }
      const current = mountedChunkRangeRef.current;
      const requestedEnd = Math.min(
        plan.chunks.length - 1,
        Math.max(0, chunkIndex),
      );
      const nextRange = {
        start: Math.max(0, Math.min(current.start, requestedEnd)),
        end: Math.max(current.end, requestedEnd),
      };
      if (nextRange.start === current.start && nextRange.end === current.end) {
        return;
      }
      mountedChunkRangeRef.current = nextRange;
      setMountedChunkRange(nextRange);
      publishChunkAppendEvents(nextRange, reason, {
        start: Math.max(nextRange.start, current.end + 1),
        end: nextRange.end,
      });
    },
    [plan.chunks.length, publishChunkAppendEvents],
  );

  const prependChunksThrough = useCallback(
    (
      chunkIndex: number,
      reason = "pinned-prepend",
      options: { preserveVisiblePosition?: boolean } = {},
    ) => {
      if (!plan.chunks.length) {
        return;
      }
      const current = mountedChunkRangeRef.current;
      const requestedStart = Math.max(
        0,
        Math.min(chunkIndex, plan.chunks.length - 1),
      );
      const nextRange = {
        start: Math.min(current.start, requestedStart),
        end: Math.max(current.end, requestedStart),
      };
      if (nextRange.start === current.start && nextRange.end === current.end) {
        return;
      }

      if (Platform.OS === "ios") {
        // A jump supplies its own destination; ordinary prepends are
        // compensated in the native mount, before any new row is visible.
        setPreservePrepends(options.preserveVisiblePosition !== false);
      } else if (
        options.preserveVisiblePosition !== false &&
        nextRange.start < current.start
      ) {
        const pending = pendingPrependCompensationRef.current;
        pendingPrependCompensationRef.current = {
          startIndex: Math.min(
            pending?.startIndex ?? nextRange.start,
            nextRange.start,
          ),
          endIndex: Math.max(
            pending?.endIndex ?? current.start - 1,
            current.start - 1,
          ),
          previousOffsetY: pending?.previousOffsetY ?? scrollOffsetRef.current,
        };
      }

      mountedChunkRangeRef.current = nextRange;
      setMountedChunkRange(nextRange);
      publishChunkAppendEvents(nextRange, reason, {
        start: nextRange.start,
        end: Math.min(nextRange.end, current.start - 1),
      });
    },
    [plan.chunks.length, publishChunkAppendEvents],
  );

  const cancelScheduledAppend = useCallback(() => {
    scheduledAppendCancelRef.current?.();
    scheduledAppendCancelRef.current = null;
    scheduledAppendTargetRef.current = null;
    scheduledAppendReasonRef.current = pinnedChunkReason;
  }, []);

  const scheduleAppendChunksThrough = useCallback(
    (chunkIndex: number, reason = pinnedChunkReason) => {
      if (!plan.chunks.length || appendAwaitingCommitRef.current) {
        return;
      }

      const requestedEnd = Math.min(
        plan.chunks.length - 1,
        Math.max(0, chunkIndex),
      );
      const current = mountedChunkRangeRef.current;
      if (requestedEnd <= current.end) {
        return;
      }

      if (
        scheduledAppendTargetRef.current !== null &&
        scheduledAppendTargetRef.current >= requestedEnd
      ) {
        return;
      }

      scheduledAppendTargetRef.current = requestedEnd;
      scheduledAppendReasonRef.current = reason;
      if (scheduledAppendCancelRef.current) {
        return;
      }

      scheduledAppendCancelRef.current = scheduleAfterCurrentFrame(() => {
        scheduledAppendCancelRef.current = null;
        const target = scheduledAppendTargetRef.current;
        const pendingReason = scheduledAppendReasonRef.current;
        scheduledAppendTargetRef.current = null;
        scheduledAppendReasonRef.current = pinnedChunkReason;
        if (target === null || target <= mountedChunkRangeRef.current.end) {
          return;
        }

        appendAwaitingCommitRef.current = true;
        startTransition(() => {
          appendChunksThrough(target, pendingReason);
        });
      });
    },
    [appendChunksThrough, plan.chunks.length],
  );

  const appendNextChunks = useCallback(
    (count = 1, reason = pinnedChunkReason) => {
      const current = mountedChunkRangeRef.current;
      if (current.end >= plan.chunks.length - 1) {
        return;
      }
      scheduleAppendChunksThrough(current.end + count, reason);
    },
    [plan.chunks.length, scheduleAppendChunksThrough],
  );

  const prependPreviousChunks = useCallback(
    (count = 1, reason = "pinned-prepend") => {
      const current = mountedChunkRangeRef.current;
      if (current.start <= 0) {
        return;
      }
      prependChunksThrough(current.start - count, reason);
    },
    [prependChunksThrough],
  );

  const tryPendingJumpRef = useRef<(() => void) | null>(null);

  const reportVisibleRange = useCallback(
    (options: { forcePublish?: boolean } = {}) => {
      const range = getVisibleItemRange({
        itemLayouts: itemLayoutsRef.current,
        nodes,
        offsetY: scrollOffsetRef.current,
        viewportHeight: viewportHeightRef.current,
      });
      tryPendingJumpRef.current?.();
      if (!range) {
        return;
      }

      onViewableItemRangeChangeRef.current?.({
        firstIndex: range.firstIndex,
        lastIndex: range.lastIndex,
        direction: scrollDirectionRef.current,
      });
      emitBenchmarkEvent({
        type: "viewable-range",
        ...range,
        direction: scrollDirectionRef.current,
      });

      const totalChunks = plan.chunks.length;
      const isFinalChunkMounted =
        totalChunks === 0 ||
        mountedChunkRangeRef.current.end >= totalChunks - 1;
      const resolved = resolvePinnedCurrentSentenceAnchor({
        range: {
          sentenceStartIndex: range.sentenceStartIndex,
          sentenceEndIndex: range.sentenceEndIndex,
        },
        offsetY: scrollOffsetRef.current,
        viewportHeight: viewportHeightRef.current,
        contentHeight: contentHeightRef.current,
        isFinalChunkMounted,
      });

      if (resolved.shouldAppendMore) {
        appendNextChunks(appendBufferChunkCount, "pinned-anchor-fill");
      }

      if (range.sentenceStartIndex !== null) {
        onViewableSentenceAnchorChangeRef.current?.(range.sentenceStartIndex);
      }

      // Native reflow can move a retained chunk without a user gesture.
      // Still measure and admit chunks, but never save a transient clamp.
      if (holdSentence.current) {
        if (options.forcePublish && lastVisibleSentenceRef.current !== null) {
          onVisibleSentenceChangeRef.current?.(lastVisibleSentenceRef.current);
        }
        return;
      }
      if (resolved.anchor !== null) {
        if (
          shouldPublishPinnedAnchor({
            anchor: resolved.anchor,
            lastAnchor: lastVisibleSentenceRef.current,
            forcePublish: options.forcePublish,
          })
        ) {
          lastVisibleSentenceRef.current = resolved.anchor;
          onVisibleSentenceChangeRef.current?.(resolved.anchor);
        }
        emitBenchmarkEvent({
          type: "active-sentence",
          sentenceIndex: resolved.anchor,
          source: "measured",
          offsetY: scrollOffsetRef.current,
        });
      }
    },
    [appendNextChunks, emitBenchmarkEvent, nodes, plan.chunks.length],
  );

  const compensatePendingPrepend = useCallback(() => {
    const pending = pendingPrependCompensationRef.current;
    if (!pending) {
      return;
    }

    let prependedHeight = 0;
    for (
      let index = pending.startIndex;
      index <= pending.endIndex;
      index += 1
    ) {
      const layout = chunkLayoutsRef.current.get(index);
      if (!layout) {
        return;
      }
      prependedHeight += layout.height;
    }

    pendingPrependCompensationRef.current = null;
    const nextOffsetY = Math.max(0, pending.previousOffsetY + prependedHeight);
    scrollRef.current?.scrollTo({ y: nextOffsetY, animated: false });
    scrollOffsetRef.current = nextOffsetY;
    reportVisibleRange();
  }, [reportVisibleRange]);

  const tryPendingJump = useCallback(() => {
    const pendingJump = pendingJumpRef.current;
    if (!pendingJump) {
      return;
    }
    if (getNow() >= pendingJump.expiresAt) {
      const onSettled = pendingJump.onSettled;
      pendingJumpRef.current = null;
      emitBenchmarkEvent({
        type: "jump",
        phase: "failed",
        sentenceIndex: pendingJump.sentenceIndex,
        itemIndex: sentenceToNodeIndex[pendingJump.sentenceIndex] ?? null,
        offsetY: null,
        animated: pendingJump.animated,
        align: pendingJump.align,
      });
      onSettled?.();
      return;
    }

    const sentenceLayout = sentenceLayoutsRef.current.get(
      pendingJump.sentenceIndex,
    );
    if (!sentenceLayout) {
      const itemIndex = sentenceToNodeIndex[pendingJump.sentenceIndex];
      const itemLayout =
        typeof itemIndex === "number"
          ? itemLayoutsRef.current.get(itemIndex)
          : null;
      if (itemLayout && !pendingJump.coarseScrolled) {
        const targetY = Math.max(
          0,
          pendingJump.align === "center"
            ? itemLayout.y -
                viewportHeightRef.current / 2 +
                itemLayout.height / 2
            : itemLayout.y,
        );
        pendingJumpRef.current = {
          ...pendingJump,
          coarseScrolled: true,
          expiresAt: getNow() + 5000,
        };
        scrollRef.current?.scrollTo({
          y: targetY,
          animated: pendingJump.animated,
        });
        scrollOffsetRef.current = targetY;
        emitBenchmarkEvent({
          type: "jump",
          phase: "coarse",
          sentenceIndex: pendingJump.sentenceIndex,
          itemIndex,
          offsetY: targetY,
          animated: pendingJump.animated,
          align: pendingJump.align,
        });
      }
      return;
    }

    const desiredTargetY = Math.max(
      0,
      pendingJump.align === "center"
        ? sentenceLayout.y -
            viewportHeightRef.current / 2 +
            sentenceLayout.height / 2
        : sentenceLayout.y,
    );
    const contentHeight = contentHeightRef.current;
    const maxReachableY = Math.max(
      0,
      contentHeight - viewportHeightRef.current,
    );
    const targetBottomY = sentenceLayout.y + sentenceLayout.height;

    // React can report the newly mounted target layout before native
    // ScrollView publishes its larger contentSize. A scroll issued in that
    // window is clamped to the old bottom, so keep the jump pending and retry
    // from onContentSizeChange instead of falsely settling it.
    if (contentHeight + 1 < targetBottomY) {
      const coarseTargetY = Math.min(desiredTargetY, maxReachableY);
      if (coarseTargetY > scrollOffsetRef.current + 1) {
        pendingJumpRef.current = {
          ...pendingJump,
          coarseScrolled: true,
          expiresAt: getNow() + 5000,
        };
        scrollRef.current?.scrollTo({
          y: coarseTargetY,
          animated: pendingJump.animated,
        });
        scrollOffsetRef.current = coarseTargetY;
        emitBenchmarkEvent({
          type: "jump",
          phase: "coarse",
          sentenceIndex: pendingJump.sentenceIndex,
          itemIndex: sentenceToNodeIndex[pendingJump.sentenceIndex] ?? null,
          offsetY: coarseTargetY,
          animated: pendingJump.animated,
          align: pendingJump.align,
        });
      }
      return;
    }

    const targetY = Math.min(desiredTargetY, maxReachableY);
    pendingJumpRef.current = null;
    scrollRef.current?.scrollTo({ y: targetY, animated: pendingJump.animated });
    scrollOffsetRef.current = targetY;
    // Local zero can be the beginning of a retained chunk, not the book.
    // Keep the requested sentence's point, not the midpoint of a viewport
    // that was clamped before it could center that sentence.
    if (
      ReadingAnchor &&
      !pendingJump.animated &&
      pendingJump.align === "center" &&
      (targetY > 2 ||
        mountedChunkRangeRef.current.start > 0 ||
        pendingJump.explicitTarget)
    ) {
      const index = sentenceToNodeIndex[pendingJump.sentenceIndex];
      const cell = itemLayoutsRef.current.get(index);
      if (cell && cell.height > 0) {
        const center = sentenceLayout.y + sentenceLayout.height / 2;
        setAnchor({
          index,
          fraction: Math.max(0, Math.min(1, (center - cell.y) / cell.height)),
        });
      }
    }
    pendingJump.onSettled?.();
    emitBenchmarkEvent({
      type: "jump",
      phase: "fine",
      sentenceIndex: pendingJump.sentenceIndex,
      itemIndex: sentenceToNodeIndex[pendingJump.sentenceIndex] ?? null,
      offsetY: targetY,
      animated: pendingJump.animated,
      align: pendingJump.align,
    });
    reportVisibleRange();
  }, [emitBenchmarkEvent, reportVisibleRange, sentenceToNodeIndex]);

  useEffect(() => {
    tryPendingJumpRef.current = tryPendingJump;
  }, [tryPendingJump]);

  const resetWindow = useCallback(
    (range: MountedChunkRange) => {
      cancelScheduledAppend();
      appendedChunksRef.current.clear();
      chunkLayoutsRef.current.clear();
      itemLayoutsRef.current.clear();
      itemLocalLayoutsRef.current.clear();
      sentenceLayoutsRef.current.clear();
      sentenceLocalLayoutsRef.current.clear();
      itemIndexToSentenceIndicesRef.current.clear();
      pendingPrependCompensationRef.current = null;
      appendAwaitingCommitRef.current = false;
      lastVisibleSentenceRef.current = null;
      mountedChunkRangeRef.current = range;
      setPreservePrepends(range.start > 0);
      setMountedChunkRange(range);
    },
    [cancelScheduledAppend],
  );

  const jumpToStart = useCallback(() => {
    pendingJumpRef.current = null;
    releaseAnchor();
    const { start } = mountedChunkRangeRef.current;
    if (start > 0) {
      // Starting over is navigation, not a prepend. Load just the opening
      // chunks, disjoint from the old window so every position is remeasured.
      // Re-enabling native prepend compensation can restore the old chunk.
      const opening = selectInitialPinnedChunks(plan, {
        initialChunkCount: Math.min(initialChunkCount, start),
      });
      const range = { start: 0, end: opening.length - 1 };
      pendingTop.current = true;
      resetWindow(range);
      publishChunkAppendEvents(range, "pinned-jump");
    } else if (anchor) {
      pendingTop.current = true;
    } else {
      scrollRef.current?.scrollTo({ y: 0, animated: false });
    }
    // At accessibility sizes the title can fill the whole viewport. A Top
    // action still owns the beginning, even before any prose is measured.
    const first = plan.chunks[0]?.sentenceStartIndex;
    if (first != null) {
      holdSentence.current = true;
      lastVisibleSentenceRef.current = first;
      onVisibleSentenceChangeRef.current?.(first);
    }
  }, [
    anchor,
    initialChunkCount,
    plan,
    publishChunkAppendEvents,
    releaseAnchor,
    resetWindow,
  ]);

  useLayoutEffect(() => {
    if (!pendingTop.current || anchor || mountedChunkRange.start > 0) return;
    pendingTop.current = false;
    scrollOffsetRef.current = 0;
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    onScrollPositionChange?.(0, viewportHeightRef.current, false, false);
  }, [anchor, mountedChunkRange.start, onScrollPositionChange]);

  useImperativeHandle(
    ref,
    () => ({
      publishCurrentAnchor: () => {
        reportVisibleRange({ forcePublish: true });
      },
      jumpToStart,
      jumpToSentence: (sentenceIndex, options = {}) => {
        pendingTop.current = false;
        const targetChunkIndex = findPinnedChunkForSentence(
          plan,
          sentenceIndex,
        );
        const animated = options.animated ?? false;
        const align = options.align ?? "start";
        emitBenchmarkEvent({
          type: "jump",
          phase: "requested",
          sentenceIndex,
          itemIndex: sentenceToNodeIndex[sentenceIndex] ?? null,
          offsetY: scrollOffsetRef.current,
          animated,
          align,
        });

        if (targetChunkIndex === null) {
          options.onSettled?.();
          emitBenchmarkEvent({
            type: "jump",
            phase: "failed",
            sentenceIndex,
            itemIndex: null,
            offsetY: null,
            animated,
            align,
          });
          return;
        }

        releaseAnchor();
        const currentRange = mountedChunkRangeRef.current;
        if (targetChunkIndex < currentRange.start) {
          prependChunksThrough(targetChunkIndex, "pinned-jump", {
            preserveVisiblePosition: false,
          });
        } else {
          appendChunksThrough(targetChunkIndex, "pinned-jump");
        }
        pendingJumpRef.current = {
          sentenceIndex,
          animated,
          align,
          expiresAt: getNow() + 5000,
          coarseScrolled: false,
          explicitTarget: options.explicitTarget,
          onSettled: options.onSettled,
        };
        tryPendingJump();
        // A missing sentence layout may never deliver another event. Honour
        // the pending jump's own expiry even when the reader is otherwise idle.
        const request = options.onSettled;
        if (request && pendingJumpRef.current) {
          clearTimeout(jumpExpiry.current);
          const check = () => {
            const jump = pendingJumpRef.current;
            if (jump?.onSettled !== request) return;
            const remaining = jump.expiresAt - getNow();
            if (remaining > 0)
              jumpExpiry.current = setTimeout(check, remaining);
            else tryPendingJump();
          };
          check();
        }
      },
    }),
    [
      appendChunksThrough,
      emitBenchmarkEvent,
      plan,
      releaseAnchor,
      jumpToStart,
      prependChunksThrough,
      reportVisibleRange,
      sentenceToNodeIndex,
      tryPendingJump,
    ],
  );

  useEffect(() => {
    resetWindow(initialChunkRange);
    emitBenchmarkEvent({
      type: "background-load-start",
      batchId: null,
      sentenceCount: plan.totalSentenceCount,
      listenerCount: 0,
      pendingBatchCount: plan.chunks.length,
      delayMs: 0,
      cpuBurnMs: 0,
      reason: pinnedChunkReason,
      eventTimeMs: getNow(),
    });
    publishChunkAppendEvents(initialChunkRange);
  }, [
    resetWindow,
    emitBenchmarkEvent,
    initialChunkRange,
    plan.chunks.length,
    plan.totalSentenceCount,
    publishChunkAppendEvents,
  ]);

  useEffect(() => {
    tryPendingJump();
  }, [mountedChunkRange, tryPendingJump]);

  useEffect(() => {
    return () => {
      clearTimeout(jumpExpiry.current);
      if (scrollIdleTimerRef.current !== null) {
        clearTimeout(scrollIdleTimerRef.current);
      }
      cancelScheduledAppend();
    };
  }, [cancelScheduledAppend]);

  const recordItemLayout = useCallback(
    (node: NativeReadingNode, itemIndex: number, layout: ItemLayout) => {
      const previous = itemLayoutsRef.current.get(itemIndex) ?? null;
      itemLayoutsRef.current.set(itemIndex, layout);
      const ownedSentenceIndices =
        itemIndexToSentenceIndicesRef.current.get(itemIndex);
      ownedSentenceIndices?.forEach((sentenceIndex) => {
        const sentenceLayout =
          sentenceLocalLayoutsRef.current.get(sentenceIndex);
        if (!sentenceLayout) {
          return;
        }
        sentenceLayoutsRef.current.set(sentenceIndex, {
          y: layout.y + sentenceLayout.localY,
          height: sentenceLayout.height,
        });
      });
      const { sentenceStartIndex, sentenceEndIndex } =
        getNodeSentenceRange(node);
      emitBenchmarkEvent({
        type: "cell-layout",
        itemIndex,
        nodeKind: node.kind,
        y: layout.y,
        height: layout.height,
        previousY: previous?.y ?? null,
        previousHeight: previous?.height ?? null,
        deltaY: previous ? layout.y - previous.y : null,
        deltaHeight: previous ? layout.height - previous.height : null,
        sentenceStartIndex,
        sentenceEndIndex,
        viewportTop: scrollOffsetRef.current,
        viewportBottom: scrollOffsetRef.current + viewportHeightRef.current,
        contentHeight: contentHeightRef.current,
        activeSentenceIndex: sentenceStartIndex,
        positionRelativeToViewport:
          layout.y + layout.height < scrollOffsetRef.current
            ? "above"
            : layout.y > scrollOffsetRef.current + viewportHeightRef.current
              ? "below"
              : "inside",
      });
      reportVisibleRange();
      tryPendingJump();
    },
    [emitBenchmarkEvent, reportVisibleRange, tryPendingJump],
  );

  const handleChunkLayout = useCallback(
    (
      chunk: PinnedReadingChunk,
      event: { nativeEvent: { layout: ItemLayout } },
    ) => {
      const chunkLayout = event.nativeEvent.layout;
      chunkLayoutsRef.current.set(chunk.chunkIndex, chunkLayout);
      chunk.nodes.forEach((node, offset) => {
        const itemIndex = chunk.nodeStartIndex + offset;
        const localLayout = itemLocalLayoutsRef.current.get(itemIndex)?.layout;
        if (!localLayout) {
          return;
        }
        recordItemLayout(node, itemIndex, {
          y: chunkLayout.y + localLayout.y,
          height: localLayout.height,
        });
      });
      compensatePendingPrepend();
    },
    [compensatePendingPrepend, recordItemLayout],
  );

  const handleItemLayout = useCallback(
    (
      chunkIndex: number,
      node: NativeReadingNode,
      itemIndex: number,
      event: { nativeEvent: { layout: ItemLayout } },
    ) => {
      const localLayout = event.nativeEvent.layout;
      itemLocalLayoutsRef.current.set(itemIndex, {
        chunkIndex,
        layout: localLayout,
      });
      const chunkLayout = chunkLayoutsRef.current.get(chunkIndex);
      // Child layout can arrive before its chunk wrapper. Keep only the local
      // measurement until the ancestor position makes this coordinate absolute.
      if (!chunkLayout) {
        return;
      }
      recordItemLayout(node, itemIndex, {
        y: chunkLayout.y + localLayout.y,
        height: localLayout.height,
      });
    },
    [recordItemLayout],
  );

  const handleSentenceLayout = useCallback(
    (sentenceIndex: number, localY: number, height = 0) => {
      const itemIndex = sentenceToNodeIndex[sentenceIndex];
      if (typeof itemIndex !== "number") {
        return;
      }

      let ownedSentenceIndices =
        itemIndexToSentenceIndicesRef.current.get(itemIndex);
      if (!ownedSentenceIndices) {
        ownedSentenceIndices = new Set();
        itemIndexToSentenceIndicesRef.current.set(
          itemIndex,
          ownedSentenceIndices,
        );
      }
      ownedSentenceIndices.add(sentenceIndex);
      sentenceLocalLayoutsRef.current.set(sentenceIndex, {
        itemIndex,
        localY,
        height,
      });

      const itemLayout = itemLayoutsRef.current.get(itemIndex);
      // A pending jump may settle as soon as sentenceLayoutsRef is populated,
      // so never publish a paragraph-local y value as an absolute sentence y.
      if (!itemLayout) {
        return;
      }
      sentenceLayoutsRef.current.set(sentenceIndex, {
        y: itemLayout.y + localY,
        height,
      });
      tryPendingJump();
    },
    [sentenceToNodeIndex, tryPendingJump],
  );

  const renderNode = (node: NativeReadingNode, itemIndex: number) => {
    if (node.kind === "article-header") {
      return (
        <NativeArticleHeader
          item={node}
          authoredTitle={hasAuthoredTitle(nodes)}
        />
      );
    }

    if (node.kind === "paragraph") {
      return (
        <NativeParagraphBlock
          node={node}
          mathImageUrl={
            node.mathImage
              ? buildReadingAssetUrl({
                  baseUrl,
                  sourceId,
                  assetPath: node.mathImage.imagePath,
                  accessToken,
                  documentRevision,
                  imageDeliveryUrls,
                })
              : undefined
          }
          itemIndex={itemIndex}
          showHighlights={showHighlights}
          interactiveLookupScope={interactiveLookupScope}
          emphasizedStudyWordSet={emphasizedStudyWordSet}
          emphasizedStudyPhraseSet={emphasizedStudyPhraseSet}
          lightweight={false}
          isScrolling={false}
          highlightSet={highlightSet}
          studyWordSet={studyWordSet}
          studyPhraseSet={studyPhraseSet}
          wordbookPhraseSet={wordbookPhraseSet}
          knownWords={knownWords}
          unclearSentenceMap={unclearSentenceMap}
          collocationStore={collocationStore}
          getCollocations={getCollocations}
          getScrollTouchState={getScrollTouchState}
          onBenchmarkEvent={emitBenchmarkEvent}
          onSentenceLayout={handleSentenceLayout}
          onWordPress={onWordPress}
          onSentencePress={onSentencePress}
        />
      );
    }

    if (node.kind === "horizontal-rule") {
      return <View testID={node.nodeId} style={themedStyles.horizontalRule} />;
    }

    if (node.kind === "non-sentence") {
      const runs = buildNativeInlineTextRuns(
        node.text,
        node.inlineSpans,
        node.nodeId,
      );
      const isPreformatted =
        node.whiteSpace === "pre" || node.semanticRole === "preformatted";
      return (
        <View
          style={[
            themedStyles.nonSentence,
            node.semanticRole === "blockquote"
              ? themedStyles.blockquote
              : undefined,
            isPreformatted ? themedStyles.preformatted : undefined,
          ]}
        >
          <Text
            style={[
              themedStyles.nonSentenceText,
              isPreformatted ? themedStyles.preformattedText : undefined,
              getNativeSourceTextStyle(node.textAlign),
            ]}
          >
            <NativeFirstLineIndent
              em={node.firstLineIndentEm}
              fontSize={isPreformatted ? 14 : 18}
              inline
            />
            {runs.map((run) => (
              <Text
                key={run.key}
                style={getNativeInlineSemanticStyle(
                  run.inlineSemantics,
                  themeId,
                )}
              >
                {run.hardBreak ? "\n" : run.text}
              </Text>
            ))}
          </Text>
          {node.mathImage ? (
            <NativeMathImageCompanion
              companion={node.mathImage}
              imageUrl={buildReadingAssetUrl({
                baseUrl,
                sourceId,
                assetPath: node.mathImage.imagePath,
                accessToken,
                documentRevision,
                imageDeliveryUrls,
              })}
              testID={`${node.nodeId}:math-image`}
            />
          ) : null}
        </View>
      );
    }

    if (node.kind === "image") {
      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId,
        assetPath: node.imagePath,
        accessToken,
        documentRevision,
        imageDeliveryUrls,
      });
      return (
        <NativeImageBlock
          node={node}
          imageUrl={imageUrl}
          onPressImage={onImagePress}
        />
      );
    }

    return (
      <View style={themedStyles.heading}>
        <Text
          style={[
            node.kind === "subtitle"
              ? themedStyles.subtitleText
              : themedStyles.headingText,
            getNativeSourceTextStyle(node.textAlign),
          ]}
        >
          <NativeFirstLineIndent
            em={node.firstLineIndentEm}
            fontSize={node.kind === "subtitle" ? 18 : 26}
            inline
          />
          {buildNativeInlineTextRuns(
            node.text,
            node.inlineSpans,
            node.nodeId,
          ).map((run) => (
            <Text
              key={run.key}
              style={getNativeInlineSemanticStyle(run.inlineSemantics, themeId)}
            >
              {run.hardBreak ? "\n" : run.text}
            </Text>
          ))}
        </Text>
      </View>
    );
  };

  // Sample from one native frame. A chunk boundary is only the book edge
  // if the final chunk is actually present. During a fling the final
  // momentum event supersedes the drag-end sample.
  const rememberPosition = (frame?: NativeScrollEvent) => {
    if (!ReadingAnchor || pendingJumpRef.current) return;
    const y = frame?.contentOffset.y ?? scrollOffsetRef.current;
    const height = frame?.layoutMeasurement.height ?? viewportHeightRef.current;
    const content = frame?.contentSize.height ?? contentHeightRef.current;
    if (height <= 0 || content <= 0) return;
    scrollOffsetRef.current = y;
    viewportHeightRef.current = height;
    contentHeightRef.current = content;
    reportVisibleRange();
    holdSentence.current = true;
    if (y <= 2) return;
    if (isFinalChunkMounted && content > height && y + height >= content - 2) {
      setAnchor("end");
      return;
    }
    const center = y + height / 2;
    for (const [index, cell] of itemLayoutsRef.current) {
      if (center >= cell.y && center < cell.y + cell.height) {
        setAnchor({
          index,
          fraction: (center - cell.y) / cell.height,
          width: frame?.layoutMeasurement.width,
        });
        break;
      }
    }
  };

  useProseTypeChange(() => {
    if (!ReadingAnchor || !isMomentumRef.current || isDraggingRef.current)
      return;
    isMomentumRef.current = false;
    rememberPosition();
    setScrollActivity(false);
  });

  const reader = (
    <GestureDetector gesture={continuation.gesture}>
      <ScrollView
        ref={scrollRef}
        testID="pinned-reading-renderer"
        maintainVisibleContentPosition={
          Platform.OS === "ios" && preservePrepends && !anchor
            ? { minIndexForVisible: debugLabel ? 1 : 0 }
            : undefined
        }
        style={themedStyles.scrollView}
        contentContainerStyle={[
          themedStyles.contentContainer,
          visibleNextSection || continuation.isFinale
            ? themedStyles.continuationContentContainer
            : null,
          { paddingTop: contentTopInset },
          contentBottomInset != null && { paddingBottom: contentBottomInset },
        ]}
        scrollsToTop={scrollsToTop}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="always"
        onScrollToTop={() => {
          onUserScrollBegin?.();
          jumpToStart();
        }}
        onScrollBeginDrag={() => {
          pendingTop.current = false;
          if (mountedChunkRangeRef.current.start > 0) setPreservePrepends(true);
          releaseAnchor();
          pendingJumpRef.current = null;
          onUserScrollBegin?.();
          isDraggingRef.current = true;
          lastDragStartAtRef.current = getNow();
          setScrollActivity(true);
          // iOS reports the direction even when pulling past the first
          // loaded chunk. Don't prepend on a forward drag from the top.
          if (
            Platform.OS !== "ios" &&
            scrollOffsetRef.current <= prependThresholdMinPx
          ) {
            prependPreviousChunks(
              appendBufferChunkCount,
              "pinned-prepend-drag",
            );
          }
        }}
        onScrollEndDrag={(event) => {
          rememberPosition(event.nativeEvent);
          isDraggingRef.current = false;
          lastScrollEndAtRef.current = getNow();
          scheduleScrollIdle();
        }}
        onMomentumScrollBegin={() => {
          releaseAnchor();
          isMomentumRef.current = true;
          setScrollActivity(true);
        }}
        onMomentumScrollEnd={(event) => {
          if (isMomentumRef.current) rememberPosition(event.nativeEvent);
          isMomentumRef.current = false;
          lastMomentumEndAtRef.current = getNow();
          setScrollActivity(false);
        }}
        onContentSizeChange={(_width, height) => {
          contentHeightRef.current = height;
          continuation.setContentHeight(height);
          tryPendingJump();
          reportVisibleRange();
        }}
        onLayout={(event) => {
          viewportHeightRef.current = event.nativeEvent.layout.height;
          if (mountedChunkRangeRef.current.start > 0) {
            onScrollPositionChange?.(
              scrollOffsetRef.current,
              viewportHeightRef.current,
              false,
              true,
            );
          }
          continuation.setViewportHeight(event.nativeEvent.layout.height);
          reportVisibleRange();
          tryPendingJump();
        }}
        onScroll={(event) => {
          const { contentOffset, contentSize, layoutMeasurement } =
            event.nativeEvent;
          onScrollPositionChange?.(
            contentOffset.y,
            layoutMeasurement?.height,
            isDraggingRef.current || isMomentumRef.current,
            mountedChunkRangeRef.current.start > 0,
          );
          const nextOffsetY = contentOffset.y;
          const previousOffsetY = scrollOffsetRef.current;
          // Scroll events can carry geometry from before an appended chunk was
          // measured. Do not let that stale height trigger another append.
          const latestContentHeight = Math.max(
            contentHeightRef.current,
            contentSize.height,
          );
          scrollDirectionRef.current =
            nextOffsetY > previousOffsetY + 2
              ? "down"
              : nextOffsetY < previousOffsetY - 2
                ? "up"
                : scrollDirectionRef.current;
          scrollOffsetRef.current = nextOffsetY;
          lastScrollEventAtRef.current = getNow();
          viewportHeightRef.current = layoutMeasurement.height;
          contentHeightRef.current = latestContentHeight;
          continuation.updateScrollGeometry({
            contentHeight: latestContentHeight,
            offsetY: nextOffsetY,
            viewportHeight: layoutMeasurement.height,
          });
          setScrollActivity(true);
          scheduleScrollIdle();
          reportVisibleRange();

          if (
            nextOffsetY + layoutMeasurement.height >=
            latestContentHeight -
              Math.max(
                appendThresholdMinPx,
                layoutMeasurement.height * appendThresholdViewportMultiplier,
              )
          ) {
            appendNextChunks(appendBufferChunkCount);
          }

          if (
            (Platform.OS !== "ios" ||
              isDraggingRef.current ||
              isMomentumRef.current) &&
            scrollDirectionRef.current === "up" &&
            nextOffsetY <=
              Math.max(
                prependThresholdMinPx,
                layoutMeasurement.height * prependThresholdViewportMultiplier,
              )
          ) {
            prependPreviousChunks(appendBufferChunkCount);
          }

          const now = getNow();
          if (
            now - lastBenchmarkScrollReportAtRef.current >=
            benchmarkScrollReportIntervalMs
          ) {
            lastBenchmarkScrollReportAtRef.current = now;
            emitBenchmarkEvent({
              type: "scroll",
              offsetY: nextOffsetY,
              direction: scrollDirectionRef.current,
              viewportHeight: layoutMeasurement.height,
              contentHeight: latestContentHeight,
              activeSentenceIndex: lastVisibleSentenceRef.current,
              eventTimeMs: now,
            });
          }
        }}
      >
        {debugLabel ? (
          <View style={themedStyles.summaryPill}>
            <Text style={themedStyles.summaryText}>
              {t("diagnostics:readingBenchmark.chunkSummary", {
                label: debugLabel,
                current: mountedChunks.length,
                total: plan.chunks.length,
              })}
            </Text>
          </View>
        ) : null}
        {mountedChunks.map((chunk) => (
          <View
            key={chunk.chunkIndex}
            collapsable={false}
            testID={`pinned-chunk-${chunk.chunkIndex}`}
            onLayout={(event) => handleChunkLayout(chunk, event)}
          >
            {showChunkMarkers ? (
              <Text style={themedStyles.chunkMarker}>
                {t("diagnostics:readingBenchmark.chunkMarker", {
                  current: chunk.chunkIndex + 1,
                  total: plan.chunks.length,
                  range: getChunkDisplayRange(chunk),
                })}
              </Text>
            ) : null}
            {chunk.nodes.map((node, offset) => {
              const itemIndex = chunk.nodeStartIndex + offset;
              return (
                <View
                  key={node.nodeId}
                  testID={`pinned-node-${itemIndex}`}
                  onLayout={(event) =>
                    handleItemLayout(chunk.chunkIndex, node, itemIndex, event)
                  }
                >
                  {renderNode(node, itemIndex)}
                  {ReadingAnchor &&
                  anchor &&
                  anchor !== "end" &&
                  anchor.index === itemIndex ? (
                    <ReadingAnchor
                      pointerEvents="none"
                      style={StyleSheet.absoluteFill}
                      fraction={anchor.fraction}
                      {...(canSampleParagraph && { sampleWidth: anchor.width })}
                    />
                  ) : null}
                </View>
              );
            })}
          </View>
        ))}
        {visibleNextSection ? (
          <ReadingContinuationFooter
            key={`reading-continuation:${visibleNextSection.sourceId}`}
            nextSection={visibleNextSection}
            pullProgress={continuation.pullProgress}
            requestNextSection={continuation.requestNextSection}
            status={continuation.status}
          />
        ) : continuation.isFinale ? (
          <ReadingFinaleFooter
            pullProgress={continuation.pullProgress}
            onFinish={continuation.requestNextSection}
          />
        ) : null}
        <ReflowBoundary />
        {ReadingAnchor && anchor === "end" ? (
          <ReadingAnchor
            pointerEvents="none"
            style={{ position: "absolute", width: 1, height: 1 }}
          />
        ) : null}
      </ScrollView>
    </GestureDetector>
  );
  if (!ReadingAnchor) return reader;
  return (
    <ProseWidthContext.Provider value="layout">
      <View style={[themedStyles.viewport, nativeProseColumn]}>{reader}</View>
    </ProseWidthContext.Provider>
  );
});

export const NativePinnedReadingRenderer = React.memo(
  NativePinnedReadingRendererBase,
);

const styles = createThemedStyles(({ surfaces, colors }) => ({
  viewport: { flex: 1, overflow: "hidden" },
  scrollView: {
    ...surfaces.pageBackground,
  },
  contentContainer: {
    ...surfaces.pageBackground,
    paddingBottom: 72,
  },
  continuationContentContainer: {
    paddingBottom: 24,
  },
  summaryPill: {
    alignSelf: "center",
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.1),
    borderColor: rgbaToken(colors.status.warningRgb, 0.24),
    borderRadius: 999,
    borderWidth: 1,
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  summaryText: {
    color: colors.status.warning,
    fontSize: 11,
    fontWeight: "700",
  },
  chunkMarker: {
    color: colors.status.warning,
    fontFamily: "monospace",
    fontSize: 10,
    letterSpacing: 0.6,
    paddingHorizontal: 20,
    paddingTop: 12,
    textTransform: "uppercase",
  },
  heading: {
    paddingBottom: 8,
    paddingHorizontal: 20,
    paddingTop: 18,
  },
  headingText: {
    color: colors.text.primary,
    fontSize: 26,
    fontWeight: "700",
    lineHeight: 34,
    writingDirection: "ltr",
  },
  subtitleText: {
    color: colors.text.secondary,
    fontSize: 18,
    fontStyle: "italic",
    lineHeight: 28,
    writingDirection: "ltr",
  },
  horizontalRule: {
    backgroundColor: colors.border.subtle,
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 20,
    marginVertical: 16,
  },
  nonSentence: {
    borderStartColor: "transparent",
    borderStartWidth: 0,
    marginHorizontal: 20,
    marginVertical: 8,
  },
  nonSentenceText: {
    color: colors.text.primary,
    fontFamily: "Merriweather",
    fontSize: 18,
    lineHeight: 32,
    writingDirection: "ltr",
  },
  blockquote: {
    borderStartColor: colors.border.default,
    borderStartWidth: 2,
    paddingStart: 12,
  },
  preformatted: {
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.06),
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  preformattedText: {
    fontFamily: "monospace",
    fontSize: 14,
    lineHeight: 22,
    writingDirection: "ltr",
  },
}));

export type { NativePinnedReadingRendererProps };
