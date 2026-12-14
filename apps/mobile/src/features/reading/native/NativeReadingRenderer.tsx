import { useI18n } from "@lumoralingo/i18n/react";
import { NativeFirstLineIndent } from "./NativeFirstLineIndent";
import { useEventCallback } from "../../../hooks/useEventCallback";
import { getNativeSourceTextStyle } from "./sourceTextLayout";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FlatList, Platform, StyleSheet, Text, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import type {
  Collocation,
  CollocationStore,
  ReadingReviewTarget,
} from "@lumoralingo/shared";
import {
  markMobilePerformance,
  measureMobilePerformance,
} from "../../../utils/mobilePerformanceMarks";
import { rgbaToken } from "../../../styles";
import { buildReadingAssetUrl } from "../readingAssetUrl";
import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import { NativeMathImageCompanion } from "./NativeMathImageCompanion";
import {
  AndroidProseSpaceProvider,
  getNativeInlineSemanticStyle,
  type NativeInteractiveLookupScope,
  type NativeReviewTargetGeometry,
} from "./NativeSentence";
import { buildNativeInlineTextRuns } from "./inlineSemantics";
import {
  ReadingContinuationFooter,
  useReadingContinuation,
  type ReadingContinuationLink,
} from "./ReadingContinuation";
import { ReadingFinaleFooter } from "./ReadingFinalePull";
import {
  createSentenceAnchorRegistry,
  getActiveSentenceIndex,
  getSentenceScrollPlan,
  registerSentenceLayout,
  registerSentenceOwner,
} from "./sentenceAnchors";
import type {
  NativeParagraphNode,
  NativeReadingBenchmarkEvent,
  NativeReadingNode,
  ReadingScrollDirection,
  ReadingTouchState,
  SentenceAnchorRegistry,
  SentenceIndexRange,
} from "./types";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

export interface NativeReadingReviewPosition {
  sentenceIndex: number;
  target: ReadingReviewTarget;
  isVisible: () => boolean;
  onVisibilityChange: (visible: boolean) => void;
}

interface NativeReadingRendererProps {
  reviewPosition?: NativeReadingReviewPosition | null;
  onOpeningReviewPositionSettled?: (
    position: NativeReadingReviewPosition,
  ) => void;
  selectedHelpSentenceIndex?: number | null;
  onReviewSelect?: (sentence: string, index: number, reveal?: boolean) => void;
  nodes: NativeReadingNode[];
  sentenceToNodeIndex: Record<number, number>;
  collocationVersion?: number;
  collocationStore?: CollocationStore;
  richSentenceWindow?: {
    centerIndex: number | null;
    before: number;
    after: number;
  } | null;
  criticalSentenceRange?: SentenceIndexRange | null;
  restoreLayoutLockRange?: SentenceIndexRange | null;
  interactiveSentenceIndex?: number | null;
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
  onScrollPositionChange?: (
    offset: number,
    viewportHeight?: number,
    userDriven?: boolean,
  ) => void;
  contentTopInset?: number;
  contentBottomInset?: number;
  onUserScrollBegin?: () => void;
  onBenchmarkEvent?: (event: NativeReadingBenchmarkEvent) => void;
  initialSentenceIndex?: number | null;
  preparingResume?: boolean;
  nextSection?: ReadingContinuationLink | null;
  onNavigateToSection?: (sourceId: string) => void | Promise<void>;
}

type SentenceJumpAlign = "start" | "center";

type SentenceJumpOptions = {
  animated?: boolean;
  align?: SentenceJumpAlign;
  preferItemIndex?: boolean;
  waitForTargetLayout?: boolean;
  openingReview?: NativeReadingReviewPosition;
  onSettled?: () => void;
};

export interface NativeReadingRendererHandle {
  jumpToSentence: (
    sentenceIndex: number,
    options?: SentenceJumpOptions,
  ) => void;
  publishCurrentAnchor: () => void;
}

type PendingJump = {
  sentenceIndex: number;
  animated: boolean;
  align: SentenceJumpAlign;
  expiresAt: number;
  onSettled?: () => void;
  settledNotified: boolean;
  waitForTargetLayout: boolean;
  coveredResume: boolean;
  openingReview?: NativeReadingReviewPosition;
  requestedOffset?: number;
};

type ItemLayout = {
  y: number;
  height: number;
  measured: boolean;
};

type NativeReadingItemRange = {
  firstIndex: number;
  lastIndex: number;
};

const PENDING_JUMP_EXPIRE_MS = 5000;
const PENDING_JUMP_SETTLE_QUIET_MS = 500;
const PENDING_JUMP_SETTLE_RETRY_MS = 100;
const SCROLL_IDLE_MS = 500;
const SCROLL_ACTIVE_REPORT_INTERVAL_MS = 96;
const BENCHMARK_SCROLL_REPORT_INTERVAL_MS = 120;
const SCROLL_DIRECTION_THRESHOLD = 2;
const LIGHTWEIGHT_VIEWPORT_MARGIN_MULTIPLIER = 1.25;
const LOOKUP_PRIORITY_WINDOW_MS = 600;
const VISUAL_FLUSH_RETRY_MS = 50;
const DEFERRED_COLLOCATION_FLUSH_BATCH_SIZE = 1;
const RETAINED_ITEM_COUNT_BEHIND = 12;
const PREPARED_ITEM_COUNT_AHEAD = 6;
const RESTORED_INITIAL_RENDER_COUNT = 7;
const RESTORED_INITIAL_RENDER_LEADING_ITEMS = 3;
const RESTORED_MAX_RENDER_PER_BATCH = 4;

export const getBoundedReadingRetentionRange = ({
  firstIndex,
  lastIndex,
  direction,
  nodeCount,
  retainedBehindCount = RETAINED_ITEM_COUNT_BEHIND,
  preparedAheadCount = PREPARED_ITEM_COUNT_AHEAD,
}: {
  firstIndex: number;
  lastIndex: number;
  direction: ReadingScrollDirection;
  nodeCount: number;
  retainedBehindCount?: number;
  preparedAheadCount?: number;
}): NativeReadingItemRange | null => {
  if (
    typeof nodeCount !== "number" ||
    !Number.isFinite(nodeCount) ||
    nodeCount <= 0
  ) {
    return null;
  }

  if (
    typeof firstIndex !== "number" ||
    typeof lastIndex !== "number" ||
    !Number.isFinite(firstIndex) ||
    !Number.isFinite(lastIndex)
  ) {
    return null;
  }

  const normalizedFirst = Math.max(
    0,
    Math.min(Math.floor(firstIndex), nodeCount - 1),
  );
  const normalizedLast = Math.max(
    normalizedFirst,
    Math.min(Math.floor(lastIndex), nodeCount - 1),
  );
  const behindCount = Number.isFinite(retainedBehindCount)
    ? Math.max(0, Math.floor(retainedBehindCount))
    : 0;
  const aheadCount = Number.isFinite(preparedAheadCount)
    ? Math.max(0, Math.floor(preparedAheadCount))
    : 0;
  const beforeCount = direction === "up" ? aheadCount : behindCount;
  const afterCount = direction === "up" ? behindCount : aheadCount;

  return {
    firstIndex: Math.max(0, normalizedFirst - beforeCount),
    lastIndex: Math.min(nodeCount - 1, normalizedLast + afterCount),
  };
};

const getNow = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

const getEstimatedReadingItemSize = (
  _index: number,
  item: NativeReadingNode,
): number => {
  switch (item.kind) {
    case "article-header":
      return 260;
    case "heading":
      return 92;
    case "subtitle":
      return 74;
    case "image":
      return 360;
    case "horizontal-rule":
      return 32;
    case "non-sentence":
      return Math.max(72, Math.ceil(item.text.length / 60) * 30);
    case "paragraph":
      if (item.flowSeparators) {
        // Coarse offscreen estimate only. Several short sentences can now
        // occupy one line; the cell and token layouts still own restoration.
        const characters = item.sentences.reduce(
          (length, sentence, index) =>
            length +
            sentence.length +
            (item.flowSeparators?.[index]?.length ?? 0),
          0,
        );
        return 30 + Math.ceil(characters / 40) * 34;
      }
      return Math.max(104, item.sentences.length * 82 + 12);
    default:
      return 160;
  }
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

const NativeReadingRendererBase = forwardRef<
  NativeReadingRendererHandle,
  NativeReadingRendererProps
>(function NativeReadingRenderer(
  {
    nodes,
    sentenceToNodeIndex,
    collocationVersion = 0,
    collocationStore,
    criticalSentenceRange,
    restoreLayoutLockRange,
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
    selectedHelpSentenceIndex,
    reviewPosition,
    onOpeningReviewPositionSettled,
    onReviewSelect,
    onImagePress,
    onVisibleSentenceChange,
    onViewableSentenceAnchorChange,
    onViewableItemRangeChange,
    onScrollActivityChange,
    onScrollPositionChange,
    contentTopInset = 0,
    contentBottomInset,
    onUserScrollBegin,
    onBenchmarkEvent,
    initialSentenceIndex,
    preparingResume = false,
    nextSection,
    onNavigateToSection,
  },
  ref,
) {
  const { colors, themeId } = useMobileTheme();
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [scrollRenderEpoch, setScrollRenderEpoch] = useState(0);
  const listRef = useRef<any>(null);
  const registryRef = useRef<SentenceAnchorRegistry>(
    createSentenceAnchorRegistry(),
  );
  const sentenceToNodeIndexRef = useRef(sentenceToNodeIndex);
  sentenceToNodeIndexRef.current = sentenceToNodeIndex;
  // A background article refresh can replace this object when only resume
  // metadata changed. Reset measured anchors only when sentence ownership
  // actually changed; otherwise a final corrected resume can lose layouts for
  // rows that are already mounted and wait forever for an onLayout rerun.
  const sentenceOwnerRevision = useMemo(
    () =>
      Object.entries(sentenceToNodeIndex)
        .map(([sentenceIndex, itemIndex]) => `${sentenceIndex}:${itemIndex}`)
        .join("|"),
    [sentenceToNodeIndex],
  );
  // Mirror frequently-rotating decoration props into refs so that new mounts
  // read the latest values while already-mounted rows are not invalidated when
  // the parent recomputes Set references (e.g., a lookup tap appending one
  // entry). In-session updates for mounted rows still happen through the
  // markerHighlightListeners broadcast in NativeSentence, so visual parity is
  // preserved without forcing FlatList-wide re-renders.
  const studyWordSetRef = useRef<Set<string> | undefined>(studyWordSet);
  const studyPhraseSetRef = useRef<Set<string> | undefined>(studyPhraseSet);
  const wordbookPhraseSetRef = useRef<Set<string> | undefined>(
    wordbookPhraseSet,
  );
  const highlightSetRef = useRef<Set<string> | undefined>(highlightSet);
  const unclearSentenceMapRef = useRef<Record<number, unknown> | undefined>(
    unclearSentenceMap,
  );
  studyWordSetRef.current = studyWordSet;
  studyPhraseSetRef.current = studyPhraseSet;
  wordbookPhraseSetRef.current = wordbookPhraseSet;
  highlightSetRef.current = highlightSet;
  unclearSentenceMapRef.current = unclearSentenceMap;
  const itemLayoutsRef = useRef<Map<number, ItemLayout>>(new Map());
  const cellNodesRef = useRef(new Map<number, View>());
  const cellRefCallbacks = useRef(
    new Map<number, (node: View | null) => void>(),
  );
  const reviewPositionRef = useRef(reviewPosition);
  reviewPositionRef.current = reviewPosition;
  const reviewGeometryRef = useRef<NativeReviewTargetGeometry | undefined>(
    undefined,
  );
  const reviewRectsRef = useRef<{
    owner: NativeReadingReviewPosition;
    rects: Array<{ x: number; y: number; width: number; height: number }>;
  } | null>(null);
  if (reviewRectsRef.current?.owner !== reviewPosition)
    reviewRectsRef.current = null;
  const viewportWidthRef = useRef(0);
  const pendingJumpRef = useRef<PendingJump | null>(null);
  const scrollOffsetRef = useRef(0);
  const scrollDirectionRef = useRef<ReadingScrollDirection>("idle");
  const lastScrollEventAtRef = useRef(0);
  const lastActiveSentenceReportAtRef = useRef(0);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visualFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingJumpSettleTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const anchorReportFrameRef = useRef<number | null>(null);
  const anchorReportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const isScrollActiveRef = useRef(false);
  const isDraggingRef = useRef(false);
  const isMomentumRef = useRef(false);
  const lastDragStartAtRef = useRef<number | null>(null);
  const lastScrollEndAtRef = useRef<number | null>(null);
  const lastMomentumEndAtRef = useRef<number | null>(null);
  const suppressVisualFlushUntilRef = useRef(0);
  const lightweightRowIndicesRef = useRef<Set<number>>(new Set());
  const retainedItemRangeRef = useRef<NativeReadingItemRange | null>(null);
  const viewabilityConfigRef = useRef({
    itemVisiblePercentThreshold: 1,
    minimumViewTime: 80,
    waitForInteraction: false,
  });
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const lastVisibleSentenceRef = useRef<number | null>(null);
  const visibleItemIndicesRef = useRef<Set<number>>(new Set());
  const lastViewableSentenceAnchorRef = useRef<number | null>(null);
  const pendingCollocationListenersRef = useRef<Set<() => void>>(new Set());
  const restoreLayoutLockRangeRef = useRef(restoreLayoutLockRange);
  restoreLayoutLockRangeRef.current = restoreLayoutLockRange;
  const lastBenchmarkScrollReportAtRef = useRef(0);
  const continuation = useReadingContinuation({
    contentKey: `${nodes.length}:${nodes.at(-1)?.nodeId || "empty"}`,
    nextSection,
    onNavigateToSection,
  });

  const emitBenchmarkEvent = useEffectEvent(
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
      onBenchmarkEvent?.(event);
    },
  );

  const emitScrollActivityChange = useEffectEvent((isScrolling: boolean) => {
    onScrollActivityChange?.(isScrolling);
  });

  const flushPendingCollocationUpdates = useCallback(() => {
    if (
      pendingCollocationListenersRef.current.size === 0 ||
      isScrollActiveRef.current ||
      restoreLayoutLockRangeRef.current
    ) {
      return;
    }

    if (visualFlushTimerRef.current !== null) {
      return;
    }

    const now = getNow();
    const waitMs = suppressVisualFlushUntilRef.current - now;
    const delayMs = waitMs > 0 ? waitMs + VISUAL_FLUSH_RETRY_MS : 0;
    visualFlushTimerRef.current = setTimeout(() => {
      visualFlushTimerRef.current = null;
      if (isScrollActiveRef.current || restoreLayoutLockRangeRef.current) {
        return;
      }
      const listeners = Array.from(
        pendingCollocationListenersRef.current,
      ).slice(0, DEFERRED_COLLOCATION_FLUSH_BATCH_SIZE);
      listeners.forEach((listener) => {
        pendingCollocationListenersRef.current.delete(listener);
        listener();
      });
      flushPendingCollocationUpdates();
    }, delayMs);
  }, []);

  const beginLookupPriorityWindow = useCallback(() => {
    suppressVisualFlushUntilRef.current = Math.max(
      suppressVisualFlushUntilRef.current,
      getNow() + LOOKUP_PRIORITY_WINDOW_MS,
    );
    if (visualFlushTimerRef.current !== null) {
      clearTimeout(visualFlushTimerRef.current);
      visualFlushTimerRef.current = null;
    }
    flushPendingCollocationUpdates();
  }, [flushPendingCollocationUpdates]);

  const getScrollTouchState = useCallback((): ReadingTouchState => {
    const now = getNow();
    return {
      isScrollActive: isScrollActiveRef.current,
      isDragging: isDraggingRef.current,
      isMomentum: isMomentumRef.current,
      sinceMomentumEndMs:
        lastMomentumEndAtRef.current === null
          ? null
          : Math.max(0, now - lastMomentumEndAtRef.current),
      sinceScrollEndMs:
        lastScrollEndAtRef.current === null
          ? null
          : Math.max(0, now - lastScrollEndAtRef.current),
      sinceLastScrollEventMs:
        lastScrollEventAtRef.current === 0
          ? null
          : Math.max(0, now - lastScrollEventAtRef.current),
      sinceDragStartMs:
        !isDraggingRef.current || lastDragStartAtRef.current === null
          ? null
          : Math.max(0, now - lastDragStartAtRef.current),
    };
  }, []);

  const setScrollActivity = useCallback(
    (isScrolling: boolean) => {
      if (isScrollActiveRef.current === isScrolling) {
        return;
      }
      if (isScrolling) {
        markMobilePerformance("reading:scroll:start");
        if (visualFlushTimerRef.current !== null) {
          clearTimeout(visualFlushTimerRef.current);
          visualFlushTimerRef.current = null;
        }
      } else {
        markMobilePerformance("reading:scroll:end");
        measureMobilePerformance(
          "reading:scroll:active",
          "reading:scroll:start",
          "reading:scroll:end",
        );
      }
      isScrollActiveRef.current = isScrolling;
      emitBenchmarkEvent({
        type: "scroll-activity",
        isScrolling,
        offsetY: scrollOffsetRef.current,
        direction: scrollDirectionRef.current,
        lightweightRowsPending: lightweightRowIndicesRef.current.size,
      });
      emitScrollActivityChange(isScrolling);
      if (!isScrolling) {
        flushPendingCollocationUpdates();
        if (lightweightRowIndicesRef.current.size > 0) {
          lightweightRowIndicesRef.current.clear();
          setScrollRenderEpoch((previous) => previous + 1);
        }
      }
    },
    [flushPendingCollocationUpdates],
  );

  const finishScrollIdleIfStale = useCallback(() => {
    const elapsedMs = getNow() - lastScrollEventAtRef.current;
    if (elapsedMs >= SCROLL_IDLE_MS) {
      scrollIdleTimerRef.current = null;
      setScrollActivity(false);
      return;
    }

    scrollIdleTimerRef.current = setTimeout(
      finishScrollIdleIfStale,
      Math.max(SCROLL_IDLE_MS - elapsedMs, 16),
    );
  }, [setScrollActivity]);

  const scheduleScrollIdle = useCallback(() => {
    lastScrollEventAtRef.current = getNow();
    setScrollActivity(true);
    if (scrollIdleTimerRef.current === null) {
      scrollIdleTimerRef.current = setTimeout(
        finishScrollIdleIfStale,
        SCROLL_IDLE_MS,
      );
    }
  }, [finishScrollIdleIfStale, setScrollActivity]);

  useEffect(
    () => () => {
      if (scrollIdleTimerRef.current !== null) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      if (visualFlushTimerRef.current !== null) {
        clearTimeout(visualFlushTimerRef.current);
        visualFlushTimerRef.current = null;
      }
      if (pendingJumpSettleTimerRef.current !== null) {
        clearTimeout(pendingJumpSettleTimerRef.current);
        pendingJumpSettleTimerRef.current = null;
      }
      if (anchorReportFrameRef.current !== null) {
        if (typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(anchorReportFrameRef.current);
        }
        anchorReportFrameRef.current = null;
      }
      if (anchorReportTimerRef.current !== null) {
        clearTimeout(anchorReportTimerRef.current);
        anchorReportTimerRef.current = null;
      }
      lightweightRowIndicesRef.current.clear();
      setScrollActivity(false);
    },
    [setScrollActivity],
  );

  const legacyCollocationVersion = collocationStore
    ? undefined
    : collocationVersion;
  const legacyGetCollocations = collocationStore ? undefined : getCollocations;
  const intersectsSentenceRange = useCallback(
    (node: NativeParagraphNode, range?: SentenceIndexRange | null) =>
      Boolean(
        range &&
        node.sentenceEndIndex >= range.startIndex &&
        node.sentenceStartIndex <= range.endIndex,
      ),
    [],
  );

  const intersectsAnyStableRange = useCallback(
    (node: NativeParagraphNode) =>
      intersectsSentenceRange(node, criticalSentenceRange) ||
      intersectsSentenceRange(node, restoreLayoutLockRange),
    [criticalSentenceRange, intersectsSentenceRange, restoreLayoutLockRange],
  );
  const getCollocationNotifyPolicy = useCallback(
    (
      node: NativeParagraphNode,
      _itemIndex: number | undefined,
    ): "immediate" | "defer" => {
      if (intersectsSentenceRange(node, restoreLayoutLockRange)) {
        return "defer";
      }
      // The covered bookmark is moving programmatically, not being dragged.
      if (pendingJumpRef.current?.coveredResume) return "immediate";
      return isScrollActiveRef.current ? "defer" : "immediate";
    },
    [intersectsSentenceRange, restoreLayoutLockRange],
  );

  const shouldRenderLightweightParagraph = useCallback(
    (node: NativeParagraphNode, itemIndex: number) => {
      if (!isScrollActiveRef.current) {
        return false;
      }

      // Keep mounted rich cells rich. Shrinking them above the viewport makes
      // Android adjust the offset, restarting the scroll/idle hydration cycle.
      if (
        cellNodesRef.current.has(itemIndex) &&
        !lightweightRowIndicesRef.current.has(itemIndex)
      ) {
        return false;
      }

      if (visibleItemIndicesRef.current.has(itemIndex)) {
        return false;
      }

      if (intersectsAnyStableRange(node)) {
        return false;
      }

      const retainedItemRange = retainedItemRangeRef.current;
      if (
        retainedItemRange &&
        itemIndex >= retainedItemRange.firstIndex &&
        itemIndex <= retainedItemRange.lastIndex
      ) {
        return false;
      }

      const itemLayout = itemLayoutsRef.current.get(itemIndex);
      const viewportHeight = viewportHeightRef.current;
      if (!itemLayout || viewportHeight <= 0) {
        return false;
      }

      const viewportTop = scrollOffsetRef.current;
      const viewportBottom = viewportTop + viewportHeight;
      const marginPx = viewportHeight * LIGHTWEIGHT_VIEWPORT_MARGIN_MULTIPLIER;
      const itemTop = itemLayout.y;
      const itemBottom = itemLayout.y + itemLayout.height;

      return (
        itemBottom < viewportTop - marginPx ||
        itemTop > viewportBottom + marginPx
      );
    },
    [intersectsAnyStableRange],
  );

  const subscribeCollocationUpdates = useCallback(
    (
      node: NativeParagraphNode,
      itemIndex: number | undefined,
      sentences: string[],
      listener: () => void,
    ) => {
      if (!collocationStore) {
        return () => {};
      }

      const unsubscribe = collocationStore.subscribeSentences(sentences, () => {
        const policy = getCollocationNotifyPolicy(node, itemIndex);
        if (policy === "defer") {
          pendingCollocationListenersRef.current.add(listener);
          return;
        }

        pendingCollocationListenersRef.current.delete(listener);
        listener();
      });

      return () => {
        pendingCollocationListenersRef.current.delete(listener);
        unsubscribe();
      };
    },
    [collocationStore, getCollocationNotifyPolicy],
  );

  useEffect(() => {
    if (restoreLayoutLockRange) {
      if (visualFlushTimerRef.current !== null) {
        clearTimeout(visualFlushTimerRef.current);
        visualFlushTimerRef.current = null;
      }
      return;
    }
    flushPendingCollocationUpdates();
  }, [flushPendingCollocationUpdates, restoreLayoutLockRange]);

  const listExtraData = useMemo(
    () => ({
      collocationStore,
      criticalSentenceRange,
      restoreLayoutLockRange,
      legacyCollocationVersion,
      legacyGetCollocations,
      interactiveLookupScope,
      knownWords,
      scrollRenderEpoch,
      selectedHelpSentenceIndex,
      reviewPosition,
      showHighlights,
      emphasizedStudyWordSet,
      emphasizedStudyPhraseSet,
    }),
    [
      collocationStore,
      criticalSentenceRange,
      interactiveLookupScope,
      knownWords,
      legacyCollocationVersion,
      legacyGetCollocations,
      scrollRenderEpoch,
      selectedHelpSentenceIndex,
      reviewPosition,
      showHighlights,
      emphasizedStudyWordSet,
      emphasizedStudyPhraseSet,
      restoreLayoutLockRange,
    ],
  );
  const estimatedItemOffsets = useMemo(() => {
    const offsets = new Map<number, number>();
    let offset = contentTopInset;
    nodes.forEach((node, index) => {
      offsets.set(index, offset);
      offset += getEstimatedReadingItemSize(index, node);
    });
    return offsets;
  }, [contentTopInset, nodes]);

  // FlatList treats getItemLayout as authoritative and stops recording actual
  // cell layouts. Our CellRenderer still measures them, so fold those height
  // corrections into later offsets. Otherwise a row crossing the render-window
  // boundary swaps between its real height and the initial estimate, which can
  // make content size and the native scroll indicator oscillate.
  const getAdaptiveItemLayout = useCallback(
    (_data: ArrayLike<NativeReadingNode> | null | undefined, index: number) => {
      const getMeasuredHeight = (itemIndex: number) => {
        const height = itemLayoutsRef.current.get(itemIndex)?.height;
        return typeof height === "number" &&
          Number.isFinite(height) &&
          height > 0
          ? height
          : null;
      };
      const item = nodes[index];
      const estimatedLength = item
        ? getEstimatedReadingItemSize(index, item)
        : 0;
      let offset = estimatedItemOffsets.get(index) ?? 0;
      itemLayoutsRef.current.forEach((_layout, measuredIndex) => {
        if (measuredIndex >= index) {
          return;
        }
        const measuredHeight = getMeasuredHeight(measuredIndex);
        const measuredItem = nodes[measuredIndex];
        if (measuredHeight === null || !measuredItem) {
          return;
        }
        offset +=
          measuredHeight -
          getEstimatedReadingItemSize(measuredIndex, measuredItem);
      });

      return {
        length: getMeasuredHeight(index) ?? estimatedLength,
        offset,
        index,
      };
    },
    [estimatedItemOffsets, nodes],
  );

  const resumeItemIndex = useMemo(() => {
    if (
      typeof initialSentenceIndex !== "number" ||
      !Number.isFinite(initialSentenceIndex)
    ) {
      return undefined;
    }

    const sentenceIndex = Math.max(0, Math.floor(initialSentenceIndex));
    const itemIndex = sentenceToNodeIndex[sentenceIndex];
    if (
      typeof itemIndex !== "number" ||
      !Number.isFinite(itemIndex) ||
      itemIndex <= 0 ||
      itemIndex >= nodes.length
    ) {
      return undefined;
    }

    return itemIndex;
  }, [initialSentenceIndex, nodes.length, sentenceToNodeIndex]);
  const initialItemIndex =
    resumeItemIndex === undefined
      ? undefined
      : Math.max(resumeItemIndex - RESTORED_INITIAL_RENDER_LEADING_ITEMS, 0);
  // Article Review receives its session anchor after this component first
  // mounts, then clears that transient value as soon as positioning begins.
  // Keep the restored FlatList geometry contract stable for this renderer's
  // lifetime; toggling getItemLayout off mid-jump forces the entire virtual
  // extent to be recomputed while the target is still settling.
  const restoredInitialItemIndexRef = useRef<number | undefined>(undefined);
  if (
    restoredInitialItemIndexRef.current === undefined &&
    initialItemIndex !== undefined
  ) {
    restoredInitialItemIndexRef.current = initialItemIndex;
  }
  const restoredInitialItemIndex = restoredInitialItemIndexRef.current;

  const getItemOffset = useCallback(
    (itemIndex: number, refresh = false) => {
      const measuredLayout = itemLayoutsRef.current.get(itemIndex);
      if (
        typeof measuredLayout?.y === "number" &&
        (!refresh || measuredLayout.measured)
      ) {
        return measuredLayout.y;
      }

      const offset = listRef.current
        ?.getState?.()
        ?.positionAtIndex?.(itemIndex);
      if (typeof offset === "number" && Number.isFinite(offset)) {
        const previousLayout = itemLayoutsRef.current.get(itemIndex);
        itemLayoutsRef.current.set(itemIndex, {
          height:
            previousLayout?.height ??
            (nodes[itemIndex]
              ? getEstimatedReadingItemSize(itemIndex, nodes[itemIndex])
              : 0),
          measured: false,
          y: offset,
        });
        return offset;
      }

      const adaptiveOffset = getAdaptiveItemLayout(nodes, itemIndex).offset;
      return Number.isFinite(adaptiveOffset)
        ? adaptiveOffset
        : (measuredLayout?.y ?? estimatedItemOffsets.get(itemIndex) ?? null);
    },
    [estimatedItemOffsets, getAdaptiveItemLayout, nodes],
  );

  const getCurrentItemOffsets = useCallback(() => {
    const offsets = new Map<number, number>();
    itemLayoutsRef.current.forEach((layout, index) => {
      offsets.set(index, layout.y);
    });
    return offsets;
  }, []);

  const getViewableParagraphAnchor = useCallback(
    (indices: Iterable<number>) => {
      const anchors = Array.from(indices)
        .filter((index) => typeof index === "number" && Number.isFinite(index))
        .sort((left, right) => left - right)
        .map((index) => {
          const node = nodes[index];
          return node?.kind === "paragraph"
            ? { itemIndex: index, sentenceIndex: node.sentenceStartIndex }
            : null;
        })
        .filter(
          (entry): entry is { itemIndex: number; sentenceIndex: number } =>
            entry !== null,
        );

      if (!anchors.length) {
        return null;
      }

      return anchors[Math.floor((anchors.length - 1) / 2)].sentenceIndex;
    },
    [nodes],
  );

  const isReviewTargetVisible = useCallback(() => {
    if (!reviewPosition || reviewPositionRef.current !== reviewPosition)
      return false;
    const plan = getSentenceScrollPlan(
      registryRef.current,
      reviewPosition.sentenceIndex,
    );
    if (!plan || !visibleItemIndicesRef.current.has(plan.itemIndex))
      return false;
    const cell = itemLayoutsRef.current.get(plan.itemIndex);
    // Only real CellRenderer and token/sentence layouts are proof. Estimated
    // offsets, viewable anchors and jump timeout/idle callbacks are not.
    if (!cell?.measured || contentHeightRef.current <= 0) return false;
    const top = scrollOffsetRef.current + contentTopInset;
    const bottom =
      scrollOffsetRef.current +
      viewportHeightRef.current -
      (contentBottomInset ?? 0);
    if (reviewPosition.target.kind !== "sentence") {
      const measured = reviewRectsRef.current;
      return Boolean(
        reviewPosition.target.range &&
        measured?.owner === reviewPosition &&
        measured.rects.length &&
        bottom > top &&
        measured.rects.every(
          (rect) =>
            rect.y + cell.y >= top - 1 &&
            rect.y + cell.y + rect.height <= bottom + 1 &&
            rect.x >= -1 &&
            rect.x + rect.width <= viewportWidthRef.current + 1,
        ),
      );
    }
    if (plan.kind !== "fine") return false;
    const height = plan.height ?? 0;
    if (height <= 0) return false;
    const sentenceTop = cell.y + plan.offsetWithinItem;
    const sentenceBottom = sentenceTop + height;
    return (
      bottom > top &&
      Math.min(bottom, sentenceBottom) - Math.max(top, sentenceTop) >=
        Math.min(height, bottom - top) / 2
    );
  }, [reviewPosition, contentTopInset, contentBottomInset]);
  const lastReviewVisibilityRef = useRef<{
    owner: NativeReadingReviewPosition;
    visible: boolean;
  } | null>(null);
  const publishReviewVisibility = useCallback(() => {
    if (!reviewPosition) return;
    const visible = isReviewTargetVisible();
    const last = lastReviewVisibilityRef.current;
    if (last?.owner === reviewPosition && last.visible === visible) return;
    lastReviewVisibilityRef.current = { owner: reviewPosition, visible };
    reviewPosition.onVisibilityChange(visible);
  }, [isReviewTargetVisible, reviewPosition]);
  useLayoutEffect(() => {
    if (!reviewPosition) return;
    reviewPosition.isVisible = isReviewTargetVisible;
    publishReviewVisibility();
    return () => {
      reviewPosition.isVisible = () => false;
      lastReviewVisibilityRef.current = null;
      reviewPosition.onVisibilityChange(false);
    };
  }, [isReviewTargetVisible, publishReviewVisibility, reviewPosition]);

  const reportActiveSentence = useCallback(
    (forcePublish = false) => {
      publishReviewVisibility();
      const viewportHeight = viewportHeightRef.current;
      const contentHeight = contentHeightRef.current;
      const scrollRemaining =
        contentHeight - scrollOffsetRef.current - viewportHeight;
      const isScrollable = contentHeight > viewportHeight + 1;
      const isScrolledToBottom =
        viewportHeight > 0 && isScrollable && scrollRemaining <= 2;
      const isCompleteNoScroll =
        viewportHeight > 0 && contentHeight > 0 && !isScrollable;
      const viewportAnchorOffset =
        isScrolledToBottom || isCompleteNoScroll
          ? viewportHeight
          : viewportHeight > 0
            ? viewportHeight / 2
            : 0;
      const activeSentenceIndex = getActiveSentenceIndex(
        registryRef.current,
        getCurrentItemOffsets(),
        scrollOffsetRef.current,
        viewportAnchorOffset,
      );

      const pendingJump = pendingJumpRef.current;
      const shouldDeferPendingTarget =
        activeSentenceIndex !== null &&
        typeof pendingJump?.onSettled === "function" &&
        !pendingJump.settledNotified &&
        activeSentenceIndex === pendingJump.sentenceIndex;
      if (shouldDeferPendingTarget) {
        // Legacy restore callers defer their progress anchor until idle. Review
        // completion uses the separate measured visibility contract above.
        return true;
      }

      if (
        activeSentenceIndex !== null &&
        (forcePublish || activeSentenceIndex !== lastVisibleSentenceRef.current)
      ) {
        lastVisibleSentenceRef.current = activeSentenceIndex;
        emitBenchmarkEvent({
          type: "active-sentence",
          sentenceIndex: activeSentenceIndex,
          source: "measured",
          offsetY: scrollOffsetRef.current,
        });
        onVisibleSentenceChange?.(activeSentenceIndex);
        return true;
      }

      return activeSentenceIndex !== null;
    },
    [getCurrentItemOffsets, onVisibleSentenceChange, publishReviewVisibility],
  );

  const schedulePostLayoutAnchorReport = useCallback(() => {
    if (
      anchorReportFrameRef.current !== null ||
      anchorReportTimerRef.current !== null
    ) {
      return;
    }

    const run = () => {
      anchorReportFrameRef.current = null;
      anchorReportTimerRef.current = null;
      reportActiveSentence();
    };

    if (typeof requestAnimationFrame === "function") {
      anchorReportFrameRef.current = requestAnimationFrame(run);
      return;
    }

    anchorReportTimerRef.current = setTimeout(run, 0);
  }, [reportActiveSentence]);

  const getSentenceAbsoluteOffset = useCallback(
    (
      sentenceIndex: number,
      options: { align?: SentenceJumpAlign; refreshItemOffset?: boolean } = {},
    ) => {
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan || plan.kind !== "fine") {
        return null;
      }

      // A sentence-local layout can arrive before its cell or viewport. An
      // estimate at this point visibly moves a centered bookmark twice.
      if (
        pendingJumpRef.current?.coveredResume &&
        (!itemLayoutsRef.current.get(plan.itemIndex)?.measured ||
          viewportHeightRef.current <= 0)
      )
        return null;
      const itemOffset = getItemOffset(
        plan.itemIndex,
        options.refreshItemOffset,
      );
      if (itemOffset === null) {
        return null;
      }

      const position = reviewPositionRef.current;
      if (
        position?.sentenceIndex === sentenceIndex &&
        position.target.kind !== "sentence"
      ) {
        const measured = reviewRectsRef.current;
        const cell = itemLayoutsRef.current.get(plan.itemIndex);
        if (
          !position.target.range ||
          measured?.owner !== position ||
          !measured.rects.length ||
          !cell?.measured
        )
          return null;
        const top = Math.min(...measured.rects.map((rect) => rect.y));
        const bottom = Math.max(
          ...measured.rects.map((rect) => rect.y + rect.height),
        );
        return cell.y + (options.align === "center" ? (top + bottom) / 2 : top);
      }
      const absoluteOffset = itemOffset + plan.offsetWithinItem;
      const sentenceHeight = Number(plan.height ?? 0);
      const offsetWithinSentence =
        options.align === "center" &&
        Number.isFinite(sentenceHeight) &&
        sentenceHeight > 0
          ? sentenceHeight / 2
          : 0;
      return Math.max(absoluteOffset + offsetWithinSentence, 0);
    },
    [getItemOffset],
  );

  useEffect(() => {
    const registry = createSentenceAnchorRegistry();
    Object.entries(sentenceToNodeIndexRef.current).forEach(
      ([sentenceIndex, itemIndex]) => {
        registerSentenceOwner(registry, Number(sentenceIndex), itemIndex);
      },
    );
    registryRef.current = registry;
    itemLayoutsRef.current = new Map();
    visibleItemIndicesRef.current = new Set();
    retainedItemRangeRef.current = null;
    lastViewableSentenceAnchorRef.current = null;
    lastVisibleSentenceRef.current = null;
    const retired = pendingJumpRef.current;
    pendingJumpRef.current = null;
    // Discarding an obsolete layout must not strand its loading surface.
    if (retired?.coveredResume) retired.onSettled?.();
    if (pendingJumpSettleTimerRef.current !== null) {
      clearTimeout(pendingJumpSettleTimerRef.current);
      pendingJumpSettleTimerRef.current = null;
    }
  }, [sentenceOwnerRevision]);

  const notifyPendingJumpSettled = useCallback(
    (sentenceIndex: number) => {
      const pendingJump = pendingJumpRef.current;
      if (
        !pendingJump ||
        pendingJump.sentenceIndex !== sentenceIndex ||
        pendingJump.settledNotified
      ) {
        return;
      }

      // A measured restore hands the viewport back at settlement. Later
      // enrichment must not issue another scroll after the page is visible.
      pendingJumpRef.current = pendingJump.coveredResume
        ? null
        : { ...pendingJump, settledNotified: true };
      if (pendingJumpSettleTimerRef.current !== null) {
        clearTimeout(pendingJumpSettleTimerRef.current);
        pendingJumpSettleTimerRef.current = null;
      }
      pendingJump.onSettled?.();
      reportActiveSentence(true);
    },
    [reportActiveSentence],
  );

  const viewportHasReached = useCallback((offset: number) => {
    if (contentHeightRef.current <= 0 || viewportHeightRef.current <= 0)
      return false;
    const lastOffset = Math.max(
      0,
      contentHeightRef.current - viewportHeightRef.current,
    );
    return Math.abs(scrollOffsetRef.current - Math.min(offset, lastOffset)) < 1;
  }, []);

  const schedulePendingJumpSettled = useCallback(
    (sentenceIndex: number) => {
      const pendingJump = pendingJumpRef.current;
      if (
        !pendingJump ||
        pendingJump.sentenceIndex !== sentenceIndex ||
        pendingJump.settledNotified
      ) {
        return;
      }
      if (!pendingJump.onSettled) {
        notifyPendingJumpSettled(sentenceIndex);
        return;
      }
      if (pendingJumpSettleTimerRef.current !== null) {
        clearTimeout(pendingJumpSettleTimerRef.current);
      }

      // An opening Review has exact token/sentence and viewport proof.
      // Recheck it promptly; the longer quiet period is for bookmark reflow.
      const quietMs = pendingJump.openingReview
        ? PENDING_JUMP_SETTLE_RETRY_MS
        : PENDING_JUMP_SETTLE_QUIET_MS;
      const settleWhenIdle = (afterLayout = false) => {
        // On Android the quiet timer can run just before Fabric delivers a
        // batch of cell layouts. Let that batch correct the bookmark before
        // revealing it. A new offset, a drag or unmount retires this timer.
        if (
          !afterLayout &&
          Platform.OS === "android" &&
          pendingJump.coveredResume &&
          !pendingJump.openingReview &&
          typeof requestAnimationFrame === "function"
        ) {
          const timer = pendingJumpSettleTimerRef.current;
          requestAnimationFrame(() => {
            if (pendingJumpSettleTimerRef.current === timer)
              settleWhenIdle(true);
          });
          return;
        }
        pendingJumpSettleTimerRef.current = null;
        const latestPendingJump = pendingJumpRef.current;
        if (
          !latestPendingJump ||
          latestPendingJump.sentenceIndex !== sentenceIndex ||
          latestPendingJump.settledNotified
        ) {
          return;
        }
        if (Date.now() < latestPendingJump.expiresAt) {
          const { coveredResume, openingReview, requestedOffset } =
            latestPendingJump;
          const waitingForReviewViewport =
            openingReview &&
            (requestedOffset == null || !openingReview.isVisible());
          const offTarget =
            coveredResume &&
            requestedOffset != null &&
            !viewportHasReached(requestedOffset);
          if (offTarget) {
            listRef.current?.scrollToOffset({
              offset: requestedOffset,
              animated: false,
            });
          }
          if (
            coveredResume
              ? offTarget || waitingForReviewViewport
              : isScrollActiveRef.current ||
                pendingCollocationListenersRef.current.size > 0
          ) {
            pendingJumpSettleTimerRef.current = setTimeout(
              settleWhenIdle,
              offTarget ? quietMs : PENDING_JUMP_SETTLE_RETRY_MS,
            );
            return;
          }
        }
        notifyPendingJumpSettled(sentenceIndex);
      };

      pendingJumpSettleTimerRef.current = setTimeout(
        settleWhenIdle,
        pendingJump.coveredResume
          ? Math.min(quietMs, Math.max(0, pendingJump.expiresAt - Date.now()))
          : PENDING_JUMP_SETTLE_QUIET_MS,
      );
    },
    [notifyPendingJumpSettled, viewportHasReached],
  );

  const performFineAdjustment = useCallback(
    (
      sentenceIndex: number,
      animated: boolean,
      options: {
        align?: SentenceJumpAlign;
        benchmarkPhase?: "fine" | "adjusted";
        keepPending?: boolean;
        refreshItemOffset?: boolean;
      } = {},
    ) => {
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      const absoluteOffset = getSentenceAbsoluteOffset(sentenceIndex, {
        align: options.align,
        refreshItemOffset: options.refreshItemOffset,
      });
      if (absoluteOffset === null) {
        return false;
      }
      const offset =
        options.align === "center" && viewportHeightRef.current > 0
          ? Math.max(absoluteOffset - viewportHeightRef.current / 2, 0)
          : absoluteOffset;

      const pending = pendingJumpRef.current;
      if (pending?.coveredResume) {
        // Unrelated cell layouts must not restart the settlement timer. It
        // checks the native offset itself and retries if we missed the target.
        if (
          pending.requestedOffset != null &&
          Math.abs(pending.requestedOffset - offset) < 1
        )
          return true;
        pending.requestedOffset = offset;
      }
      listRef.current?.scrollToOffset({
        offset,
        animated,
      });
      emitBenchmarkEvent({
        type: "jump",
        phase: options.benchmarkPhase ?? "fine",
        sentenceIndex,
        itemIndex: plan?.itemIndex ?? null,
        offsetY: offset,
        animated,
        align: options.align ?? "start",
      });
      schedulePendingJumpSettled(sentenceIndex);
      if (!options.keepPending) {
        pendingJumpRef.current = null;
      }
      return true;
    },
    [getSentenceAbsoluteOffset, schedulePendingJumpSettled],
  );

  const performCoarseAdjustment = useCallback(
    (
      sentenceIndex: number,
      itemIndex: number,
      animated: boolean,
      align: SentenceJumpAlign,
      options: { refreshItemOffset?: boolean } = {},
    ) => {
      const itemOffset = getItemOffset(itemIndex, options.refreshItemOffset);
      if (itemOffset === null) {
        return false;
      }

      const offset =
        align === "center" && viewportHeightRef.current > 0
          ? Math.max(itemOffset - viewportHeightRef.current / 2, 0)
          : itemOffset;
      listRef.current?.scrollToOffset({
        offset,
        animated,
      });
      emitBenchmarkEvent({
        type: "jump",
        phase: "coarse",
        sentenceIndex,
        itemIndex,
        offsetY: offset,
        animated,
        align,
      });
      return true;
    },
    [getItemOffset],
  );

  const performItemIndexAdjustment = useCallback(
    (
      sentenceIndex: number,
      itemIndex: number,
      animated: boolean,
      align: SentenceJumpAlign,
    ) => {
      const viewPosition = align === "center" ? 0.5 : 0;
      try {
        listRef.current?.scrollToIndex?.({
          index: itemIndex,
          animated,
          viewPosition,
        });
      } catch {
        return false;
      }

      emitBenchmarkEvent({
        type: "jump",
        phase: "coarse",
        sentenceIndex,
        itemIndex,
        offsetY: null,
        animated,
        align,
      });
      return true;
    },
    [],
  );

  const scheduleFineAdjustment = useCallback(
    (sentenceIndex: number, align: SentenceJumpAlign) => {
      const run = () => {
        const pendingJump = pendingJumpRef.current;
        if (
          !pendingJump ||
          pendingJump.sentenceIndex !== sentenceIndex ||
          Date.now() > pendingJump.expiresAt
        ) {
          return;
        }
        performFineAdjustment(sentenceIndex, false, {
          align,
          keepPending: true,
          refreshItemOffset: true,
        });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => requestAnimationFrame(run));
        return;
      }
      setTimeout(run, 0);
    },
    [performFineAdjustment],
  );

  const getActivePendingJump = useCallback(() => {
    const pendingJump = pendingJumpRef.current;
    if (!pendingJump) {
      return null;
    }

    if (Date.now() > pendingJump.expiresAt) {
      if (pendingJump.coveredResume)
        notifyPendingJumpSettled(pendingJump.sentenceIndex);
      pendingJumpRef.current = null;
      return null;
    }

    return pendingJump;
  }, [notifyPendingJumpSettled]);

  const keepPendingJumpAlive = useCallback((sentenceIndex: number) => {
    const pendingJump = pendingJumpRef.current;
    if (
      pendingJump?.sentenceIndex !== sentenceIndex ||
      pendingJump.coveredResume
    ) {
      return;
    }
    pendingJumpRef.current = {
      ...pendingJump,
      animated: false,
      expiresAt: Date.now() + PENDING_JUMP_EXPIRE_MS,
    };
  }, []);

  const adjustPendingJump = useCallback(() => {
    const pendingJump = getActivePendingJump();
    if (!pendingJump) {
      return false;
    }

    const adjusted = performFineAdjustment(
      pendingJump.sentenceIndex,
      pendingJump.animated,
      {
        align: pendingJump.align,
        benchmarkPhase: "adjusted",
        keepPending: true,
        refreshItemOffset: true,
      },
    );

    if (adjusted) {
      // Rows above the target can continue replacing estimates with measured
      // heights after the target itself mounts. Keep correcting until layout
      // activity has been quiet for the full pending-jump window; user drag or
      // a newer imperative jump still cancels this ownership immediately.
      keepPendingJumpAlive(pendingJump.sentenceIndex);
      return true;
    }

    const plan = getSentenceScrollPlan(
      registryRef.current,
      pendingJump.sentenceIndex,
    );
    if (plan?.kind !== "coarse" || pendingJump.waitForTargetLayout) {
      return false;
    }
    const coarseAdjusted = performCoarseAdjustment(
      pendingJump.sentenceIndex,
      plan.itemIndex,
      false,
      pendingJump.align,
      { refreshItemOffset: true },
    );
    if (coarseAdjusted) {
      keepPendingJumpAlive(pendingJump.sentenceIndex);
    }
    return coarseAdjusted;
  }, [
    getActivePendingJump,
    keepPendingJumpAlive,
    performCoarseAdjustment,
    performFineAdjustment,
  ]);

  const jumpToSentence = useCallback(
    (sentenceIndex: number, options?: SentenceJumpOptions) => {
      const coveredResume =
        Boolean(options?.openingReview) ||
        (preparingResume && options?.waitForTargetLayout === true);
      const animated = options?.animated ?? true;
      const align = options?.align ?? "start";
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan) {
        emitBenchmarkEvent({
          type: "jump",
          phase: "failed",
          sentenceIndex,
          itemIndex: null,
          offsetY: null,
          animated,
          align,
        });
        if (coveredResume) options?.onSettled?.();
        return;
      }

      emitBenchmarkEvent({
        type: "jump",
        phase: "requested",
        sentenceIndex,
        itemIndex: plan.itemIndex,
        offsetY: null,
        animated,
        align,
      });

      pendingJumpRef.current = {
        sentenceIndex,
        animated: false,
        align,
        expiresAt: Date.now() + PENDING_JUMP_EXPIRE_MS,
        onSettled: options?.onSettled,
        settledNotified: false,
        waitForTargetLayout: options?.waitForTargetLayout ?? false,
        coveredResume,
        openingReview: options?.openingReview,
      };
      if (pendingJumpSettleTimerRef.current !== null) {
        clearTimeout(pendingJumpSettleTimerRef.current);
        pendingJumpSettleTimerRef.current = null;
      }
      if (options?.onSettled) {
        pendingJumpSettleTimerRef.current = setTimeout(() => {
          notifyPendingJumpSettled(sentenceIndex);
        }, PENDING_JUMP_EXPIRE_MS);
      }

      if (options?.waitForTargetLayout && plan.kind !== "fine") {
        return;
      }

      if (
        options?.preferItemIndex &&
        performItemIndexAdjustment(
          sentenceIndex,
          plan.itemIndex,
          animated,
          align,
        )
      ) {
        scheduleFineAdjustment(sentenceIndex, align);
        return;
      }

      if (
        performFineAdjustment(sentenceIndex, animated, {
          align,
          keepPending: true,
        }) ||
        coveredResume
      ) {
        return;
      }

      if (
        performCoarseAdjustment(sentenceIndex, plan.itemIndex, animated, align)
      ) {
        performFineAdjustment(sentenceIndex, false, {
          align,
          keepPending: true,
        });
        return;
      }

      listRef.current?.scrollToIndex({
        index: plan.itemIndex,
        animated,
      });
      emitBenchmarkEvent({
        type: "jump",
        phase: "coarse",
        sentenceIndex,
        itemIndex: plan.itemIndex,
        offsetY: null,
        animated,
        align,
      });

      performFineAdjustment(sentenceIndex, false, { align, keepPending: true });
    },
    [
      performCoarseAdjustment,
      performFineAdjustment,
      performItemIndexAdjustment,
      preparingResume,
      notifyPendingJumpSettled,
      scheduleFineAdjustment,
    ],
  );

  const openingReviewRef = useRef<NativeReadingReviewPosition | null>(null);
  useEffect(() => {
    // Don't reissue the opening jump when its cover comes off or the reader
    // receives late decorations. Subsequent selections still jump as before.
    if (!reviewPosition || openingReviewRef.current === reviewPosition) return;
    if (onOpeningReviewPositionSettled)
      openingReviewRef.current = reviewPosition;
    jumpToSentence(reviewPosition.sentenceIndex, {
      animated: false,
      align: "center",
      preferItemIndex: true,
      openingReview: onOpeningReviewPositionSettled
        ? reviewPosition
        : undefined,
      onSettled: onOpeningReviewPositionSettled
        ? () => onOpeningReviewPositionSettled(reviewPosition)
        : undefined,
    });
    // Expiry can release the entry cover if positioning fails, but never enables
    // Continue. Only measured sentence/cell and viewport layouts do that.
  }, [reviewPosition, jumpToSentence, onOpeningReviewPositionSettled]);

  const handleSentenceLayout = useCallback(
    (sentenceIndex: number, localY: number, height?: number) => {
      registerSentenceLayout(
        registryRef.current,
        sentenceIndex,
        localY,
        height,
      );
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (plan) {
        if (pendingJumpRef.current?.sentenceIndex !== sentenceIndex) {
          getItemOffset(plan.itemIndex);
        }
      }

      reportActiveSentence();
      schedulePostLayoutAnchorReport();

      const pendingJump = pendingJumpRef.current;
      if (pendingJump?.sentenceIndex === sentenceIndex) {
        adjustPendingJump();
      }
    },
    [
      adjustPendingJump,
      getItemOffset,
      reportActiveSentence,
      schedulePostLayoutAnchorReport,
    ],
  );

  // New Review visibility reporters must not invalidate every mounted token
  // tree. Dispatch layout and tap events to the latest committed callbacks.
  const reviewLayout = useEventCallback(handleSentenceLayout);
  const reviewBenchmark = useEventCallback(emitBenchmarkEvent);
  const sentenceLayout = onReviewSelect ? reviewLayout : handleSentenceLayout;
  const sentenceBenchmark = onReviewSelect
    ? reviewBenchmark
    : emitBenchmarkEvent;

  const reviewGeometry = useMemo<NativeReviewTargetGeometry | undefined>(() => {
    if (
      !reviewPosition ||
      reviewPosition.target.kind === "sentence" ||
      !reviewPosition.target.range
    )
      return undefined;
    const geometry: NativeReviewTargetGeometry = {
      sentenceIndex: reviewPosition.sentenceIndex,
      target: reviewPosition.target,
      container: () => {
        const index =
          sentenceToNodeIndexRef.current[reviewPosition.sentenceIndex];
        return index == null ? null : (cellNodesRef.current.get(index) ?? null);
      },
      onMeasured: (rects) => {
        if (
          reviewPositionRef.current !== reviewPosition ||
          reviewGeometryRef.current !== geometry
        )
          return;
        reviewRectsRef.current = rects
          ? { owner: reviewPosition, rects }
          : null;
        if (
          rects &&
          pendingJumpRef.current?.sentenceIndex === reviewPosition.sentenceIndex
        )
          adjustPendingJump();
        publishReviewVisibility();
      },
    };
    return geometry;
  }, [reviewPosition, adjustPendingJump, publishReviewVisibility]);
  reviewGeometryRef.current = reviewGeometry;

  const cancelPendingJumpForUser = useCallback(() => {
    const pendingJump = pendingJumpRef.current;
    pendingJumpRef.current = null;
    if (pendingJumpSettleTimerRef.current !== null) {
      clearTimeout(pendingJumpSettleTimerRef.current);
      pendingJumpSettleTimerRef.current = null;
    }
    if (pendingJump && !pendingJump.settledNotified) {
      pendingJump.onSettled?.();
    }
  }, []);

  const publishFallbackVisibleParagraph = useCallback(
    (forcePublish = false) => {
      const sentenceIndex = getViewableParagraphAnchor(
        visibleItemIndicesRef.current,
      );
      if (
        sentenceIndex !== null &&
        (forcePublish || lastVisibleSentenceRef.current !== sentenceIndex)
      ) {
        lastVisibleSentenceRef.current = sentenceIndex;
        emitBenchmarkEvent({
          type: "active-sentence",
          sentenceIndex,
          source: "viewable-fallback",
          offsetY: scrollOffsetRef.current,
        });
        onVisibleSentenceChange?.(sentenceIndex);
        return true;
      }

      return sentenceIndex !== null;
    },
    [getViewableParagraphAnchor, onVisibleSentenceChange],
  );

  const publishCurrentAnchor = useCallback(() => {
    if (reportActiveSentence(true)) {
      return;
    }
    publishFallbackVisibleParagraph(true);
  }, [publishFallbackVisibleParagraph, reportActiveSentence]);

  useImperativeHandle(
    ref,
    () => ({
      jumpToSentence,
      publishCurrentAnchor,
    }),
    [jumpToSentence, publishCurrentAnchor],
  );

  const reportActiveSentenceDuringScroll = useCallback(
    (force = false) => {
      const now = getNow();
      if (
        !force &&
        now - lastActiveSentenceReportAtRef.current <
          SCROLL_ACTIVE_REPORT_INTERVAL_MS
      ) {
        return;
      }

      lastActiveSentenceReportAtRef.current = now;
      if (!reportActiveSentence(true)) {
        publishFallbackVisibleParagraph();
      }
    },
    [publishFallbackVisibleParagraph, reportActiveSentence],
  );

  const handleCellLayout = useCallback(
    (itemIndex: number | null | undefined, y: number, height: number) => {
      if (
        typeof itemIndex === "number" &&
        Number.isFinite(itemIndex) &&
        typeof y === "number" &&
        Number.isFinite(y)
      ) {
        const previousLayout = itemLayoutsRef.current.get(itemIndex) || null;
        const itemHeight =
          typeof height === "number" && Number.isFinite(height) ? height : 0;
        itemLayoutsRef.current.set(itemIndex, {
          height: itemHeight,
          measured: true,
          y,
        });
        const node = nodes[itemIndex];
        const { sentenceStartIndex, sentenceEndIndex } =
          getNodeSentenceRange(node);
        const viewportTop = scrollOffsetRef.current;
        const viewportBottom = viewportTop + viewportHeightRef.current;
        const itemBottom = y + itemHeight;
        const positionRelativeToViewport =
          itemBottom < viewportTop
            ? "above"
            : y > viewportBottom
              ? "below"
              : "inside";
        emitBenchmarkEvent({
          type: "cell-layout",
          itemIndex,
          nodeKind: node?.kind ?? "paragraph",
          y,
          height: itemHeight,
          previousY: previousLayout?.y ?? null,
          previousHeight: previousLayout?.height ?? null,
          deltaY:
            typeof previousLayout?.y === "number" ? y - previousLayout.y : null,
          deltaHeight:
            typeof previousLayout?.height === "number" &&
            typeof height === "number" &&
            Number.isFinite(height)
              ? height - previousLayout.height
              : null,
          sentenceStartIndex,
          sentenceEndIndex,
          viewportTop,
          viewportBottom,
          contentHeight: contentHeightRef.current,
          activeSentenceIndex: lastVisibleSentenceRef.current,
          positionRelativeToViewport,
        });
        if (!reportActiveSentence()) {
          publishFallbackVisibleParagraph();
        }
        schedulePostLayoutAnchorReport();

        const pendingJump = pendingJumpRef.current;
        const pendingPlan = pendingJump
          ? getSentenceScrollPlan(
              registryRef.current,
              pendingJump.sentenceIndex,
            )
          : null;
        if (pendingPlan?.itemIndex === itemIndex) {
          adjustPendingJump();
        }
      }
    },
    [
      adjustPendingJump,
      nodes,
      publishFallbackVisibleParagraph,
      reportActiveSentence,
      schedulePostLayoutAnchorReport,
    ],
  );

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: any[] }) => {
      const nextVisibleItemIndices = new Set<number>();
      viewableItems.forEach((entry) => {
        if (entry?.isViewable === false || typeof entry?.index !== "number") {
          return;
        }
        nextVisibleItemIndices.add(entry.index);
        getItemOffset(entry.index, true);
      });
      visibleItemIndicesRef.current = nextVisibleItemIndices;

      if (nextVisibleItemIndices.size > 0) {
        const sortedIndices = Array.from(nextVisibleItemIndices).sort(
          (left, right) => left - right,
        );
        const firstIndex = sortedIndices[0];
        const lastIndex = sortedIndices[sortedIndices.length - 1];
        const direction = scrollDirectionRef.current;
        retainedItemRangeRef.current = getBoundedReadingRetentionRange({
          firstIndex,
          lastIndex,
          direction,
          nodeCount: nodes.length,
        });
        const visibleSentenceRanges = sortedIndices
          .map((index) => getNodeSentenceRange(nodes[index]))
          .filter(
            (range) =>
              range.sentenceStartIndex !== null &&
              range.sentenceEndIndex !== null,
          );
        emitBenchmarkEvent({
          type: "viewable-range",
          firstIndex,
          lastIndex,
          direction,
          sentenceStartIndex:
            visibleSentenceRanges[0]?.sentenceStartIndex ?? null,
          sentenceEndIndex:
            visibleSentenceRanges[visibleSentenceRanges.length - 1]
              ?.sentenceEndIndex ?? null,
        });
        onViewableItemRangeChange?.({ firstIndex, lastIndex, direction });
      }

      const viewableAnchor = getViewableParagraphAnchor(nextVisibleItemIndices);
      if (
        viewableAnchor !== null &&
        lastViewableSentenceAnchorRef.current !== viewableAnchor
      ) {
        lastViewableSentenceAnchorRef.current = viewableAnchor;
        onViewableSentenceAnchorChange?.(viewableAnchor);
      }

      if (reportActiveSentence()) {
        return;
      }

      publishFallbackVisibleParagraph();
    },
    [
      getViewableParagraphAnchor,
      getItemOffset,
      nodes,
      onViewableItemRangeChange,
      onViewableSentenceAnchorChange,
      publishFallbackVisibleParagraph,
      reportActiveSentence,
    ],
  );
  const handleViewableItemsChangedRef = useRef(handleViewableItemsChanged);

  useEffect(() => {
    handleViewableItemsChangedRef.current = handleViewableItemsChanged;
  }, [handleViewableItemsChanged]);

  const onFlatListViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: any[] }) => {
      handleViewableItemsChangedRef.current({ viewableItems });
    },
  ).current;

  // This callback is a React component type, not just an event handler. Changing
  // its identity remounts every cell and clears sentence-local WordWise layout.
  const handleCellLayoutRef = useRef(handleCellLayout);
  useLayoutEffect(() => {
    handleCellLayoutRef.current = handleCellLayout;
  }, [handleCellLayout]);
  const CellRendererComponent = useCallback(
    ({ children, index, onLayout, style, ...rest }: any) => {
      let setCell = cellRefCallbacks.current.get(index);
      if (!setCell) {
        setCell = (node: View | null) => {
          if (node) cellNodesRef.current.set(index, node);
          else {
            cellNodesRef.current.delete(index);
            cellRefCallbacks.current.delete(index);
            lightweightRowIndicesRef.current.delete(index);
          }
          const geometry = reviewGeometryRef.current;
          if (
            geometry &&
            sentenceToNodeIndexRef.current[geometry.sentenceIndex] === index
          ) {
            if (node) geometry.measure?.();
            else geometry.onMeasured(null);
          }
        };
        cellRefCallbacks.current.set(index, setCell);
      }
      return (
        <View
          {...rest}
          ref={setCell}
          testID={`native-reading-cell-${index}`}
          style={style}
          onLayout={(event) => {
            onLayout?.(event);
            handleCellLayoutRef.current(
              index,
              event.nativeEvent.layout.y,
              event.nativeEvent.layout.height,
            );
            const geometry = reviewGeometryRef.current;
            if (
              geometry &&
              sentenceToNodeIndexRef.current[geometry.sentenceIndex] === index
            )
              geometry.measure?.();
          }}
        >
          {children}
        </View>
      );
    },
    [],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: NativeReadingNode; index: number }) => {
      if (item.kind === "article-header") {
        return (
          <View
            key={item.nodeId}
            style={{ paddingHorizontal: 24, paddingTop: 40, paddingBottom: 34 }}
          >
            <View
              style={{
                alignItems: "center",
                flexDirection: "row",
                gap: 12,
                marginBottom: 20,
              }}
            >
              <Text
                style={{
                  backgroundColor: rgbaToken(colors.status.warningRgb, 0.12),
                  borderColor: rgbaToken(colors.status.warningRgb, 0.28),
                  borderRadius: 4,
                  borderWidth: 1,
                  color: colors.status.warning,
                  fontSize: 10,
                  fontWeight: "700",
                  letterSpacing: 1.2,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  textTransform: "uppercase",
                }}
              >
                {t("reading:modeTitle")}
              </Text>
              <View
                style={{
                  backgroundColor: rgbaToken(colors.status.warningRgb, 0.25),
                  flex: 1,
                  height: 1,
                }}
              />
            </View>

            <Text
              style={{
                color: colors.text.primary,
                fontFamily: "Merriweather",
                fontSize: 32,
                fontWeight: "700",
                letterSpacing: -0.6,
                lineHeight: 38,
                marginBottom: item.metaLine ? 18 : 0,
                ...getNativeSourceTextStyle(item.textAlign),
              }}
            >
              <NativeFirstLineIndent
                em={item.firstLineIndentEm}
                fontSize={32}
                inline
              />
              {item.title}
            </Text>

            {item.metaLine ? (
              <Text
                style={{
                  borderTopColor: rgbaToken(colors.action.primaryBgRgb, 0.12),
                  borderTopWidth: 1,
                  color: colors.text.muted,
                  fontFamily: "monospace",
                  fontSize: 11,
                  letterSpacing: 0.8,
                  lineHeight: 18,
                  paddingTop: 14,
                  textTransform: "uppercase",
                }}
              >
                {item.metaLine}
              </Text>
            ) : null}
          </View>
        );
      }

      if (item.kind === "paragraph") {
        const lightweight = shouldRenderLightweightParagraph(item, index);
        const decorationsFrozen = intersectsSentenceRange(
          item,
          restoreLayoutLockRange,
        );
        if (lightweight) {
          lightweightRowIndicesRef.current.add(index);
        } else {
          lightweightRowIndicesRef.current.delete(index);
        }

        const geometry =
          reviewGeometry &&
          reviewGeometry.sentenceIndex >= item.sentenceStartIndex &&
          reviewGeometry.sentenceIndex <= item.sentenceEndIndex
            ? reviewGeometry
            : undefined;
        const emphasize = !onReviewSelect || geometry;
        return (
          <View key={item.nodeId}>
            <NativeParagraphBlock
              node={item}
              reviewGeometry={geometry}
              mathImageUrl={
                item.mathImage
                  ? buildReadingAssetUrl({
                      baseUrl,
                      sourceId,
                      assetPath: item.mathImage.imagePath,
                      accessToken,
                      documentRevision,
                      imageDeliveryUrls,
                    })
                  : undefined
              }
              itemIndex={index}
              showHighlights={showHighlights}
              interactiveLookupScope={interactiveLookupScope}
              emphasizedStudyWordSet={
                emphasize ? emphasizedStudyWordSet : undefined
              }
              emphasizedStudyPhraseSet={
                emphasize ? emphasizedStudyPhraseSet : undefined
              }
              lightweight={lightweight}
              decorationsFrozen={decorationsFrozen}
              isScrolling={isScrollActiveRef.current}
              highlightSet={highlightSetRef.current}
              studyWordSet={studyWordSetRef.current}
              studyPhraseSet={studyPhraseSetRef.current}
              wordbookPhraseSet={wordbookPhraseSetRef.current}
              knownWords={knownWords}
              unclearSentenceMap={unclearSentenceMapRef.current}
              collocationStore={collocationStore}
              subscribeCollocationUpdates={subscribeCollocationUpdates}
              getCollocations={legacyGetCollocations}
              getScrollTouchState={getScrollTouchState}
              onLookupTouchStart={beginLookupPriorityWindow}
              onBenchmarkEvent={sentenceBenchmark}
              onSentenceLayout={sentenceLayout}
              onWordPress={onWordPress}
              onSentencePress={onSentencePress}
              selectedHelpSentenceIndex={
                selectedHelpSentenceIndex != null &&
                selectedHelpSentenceIndex >= item.sentenceStartIndex &&
                selectedHelpSentenceIndex <
                  item.sentenceStartIndex + item.sentences.length
                  ? selectedHelpSentenceIndex
                  : undefined
              }
              onReviewSelect={onReviewSelect}
            />
          </View>
        );
      }

      if (item.kind === "horizontal-rule") {
        return (
          <View
            key={item.nodeId}
            testID={item.nodeId}
            style={{
              backgroundColor: colors.border.subtle,
              height: StyleSheet.hairlineWidth,
              marginHorizontal: 20,
              marginVertical: 16,
            }}
          />
        );
      }

      if (item.kind === "non-sentence") {
        const runs = buildNativeInlineTextRuns(
          item.text,
          item.inlineSpans,
          item.nodeId,
        );
        const isPreformatted =
          item.whiteSpace === "pre" || item.semanticRole === "preformatted";
        return (
          <View
            key={item.nodeId}
            style={{
              borderLeftColor:
                item.semanticRole === "blockquote"
                  ? colors.border.default
                  : "transparent",
              borderLeftWidth: item.semanticRole === "blockquote" ? 2 : 0,
              marginHorizontal: 20,
              marginVertical: 8,
              paddingHorizontal: isPreformatted ? 12 : 0,
              paddingStart:
                item.semanticRole === "blockquote"
                  ? 12
                  : isPreformatted
                    ? 12
                    : 0,
              paddingVertical: isPreformatted ? 10 : 0,
              backgroundColor: isPreformatted
                ? rgbaToken(colors.overlay.scrimRgb, 0.06)
                : "transparent",
            }}
          >
            <Text
              style={{
                color: colors.text.primary,
                fontFamily: isPreformatted ? "monospace" : "Merriweather",
                fontSize: isPreformatted ? 14 : 18,
                fontStyle: "normal",
                lineHeight: isPreformatted ? 22 : 32,
                ...getNativeSourceTextStyle(item.textAlign),
              }}
            >
              <NativeFirstLineIndent
                em={item.firstLineIndentEm}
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
            {item.mathImage ? (
              <NativeMathImageCompanion
                companion={item.mathImage}
                imageUrl={buildReadingAssetUrl({
                  baseUrl,
                  sourceId,
                  assetPath: item.mathImage.imagePath,
                  accessToken,
                  documentRevision,
                  imageDeliveryUrls,
                })}
                testID={`${item.nodeId}:math-image`}
              />
            ) : null}
          </View>
        );
      }

      if (item.kind === "image") {
        const imageUrl = buildReadingAssetUrl({
          baseUrl,
          sourceId,
          assetPath: item.imagePath,
          accessToken,
          documentRevision,
          imageDeliveryUrls,
        });

        return (
          <View key={item.nodeId}>
            <NativeImageBlock
              node={item}
              imageUrl={imageUrl}
              onPressImage={onImagePress}
            />
          </View>
        );
      }

      return (
        <View
          key={item.nodeId}
          style={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8 }}
        >
          <Text
            style={{
              color:
                item.kind === "subtitle"
                  ? colors.text.secondary
                  : colors.text.primary,
              fontSize: item.kind === "subtitle" ? 18 : 26,
              lineHeight: item.kind === "subtitle" ? 28 : 34,
              fontWeight: item.kind === "subtitle" ? "400" : "700",
              fontStyle: item.kind === "subtitle" ? "italic" : "normal",
              ...getNativeSourceTextStyle(item.textAlign),
            }}
          >
            <NativeFirstLineIndent
              em={item.firstLineIndentEm}
              fontSize={item.kind === "subtitle" ? 18 : 26}
              inline
            />
            {buildNativeInlineTextRuns(
              item.text,
              item.inlineSpans,
              item.nodeId,
            ).map((run) => (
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
        </View>
      );
    },
    [
      accessToken,
      documentRevision,
      imageDeliveryUrls,
      baseUrl,
      collocationStore,
      colors,
      criticalSentenceRange,
      sentenceLayout,
      sentenceBenchmark,
      reviewGeometry,
      intersectsSentenceRange,
      beginLookupPriorityWindow,
      getScrollTouchState,
      legacyGetCollocations,
      interactiveLookupScope,
      knownWords,
      onImagePress,
      onSentencePress,
      selectedHelpSentenceIndex,
      onReviewSelect,
      onWordPress,
      shouldRenderLightweightParagraph,
      showHighlights,
      emphasizedStudyWordSet,
      emphasizedStudyPhraseSet,
      sourceId,
      restoreLayoutLockRange,
      subscribeCollocationUpdates,
      t,
      themeId,
    ],
  );

  const reader = (
    <GestureDetector gesture={continuation.gesture}>
      <FlatList
        testID="native-reading-list"
        ref={listRef}
        data={nodes}
        CellRendererComponent={CellRendererComponent}
        extraData={listExtraData}
        keyExtractor={(item: NativeReadingNode) => item.nodeId}
        renderItem={renderItem}
        getItemLayout={
          restoredInitialItemIndex === undefined
            ? undefined
            : getAdaptiveItemLayout
        }
        initialScrollIndex={restoredInitialItemIndex}
        initialNumToRender={
          restoredInitialItemIndex === undefined
            ? 1
            : RESTORED_INITIAL_RENDER_COUNT
        }
        maxToRenderPerBatch={
          restoredInitialItemIndex === undefined
            ? 1
            : RESTORED_MAX_RENDER_PER_BATCH
        }
        removeClippedSubviews={false}
        scrollEventThrottle={16}
        updateCellsBatchingPeriod={100}
        windowSize={5}
        // Keep Android anchored across reveal, including any upstream layout
        // committed before JS receives onLayout. Bookmark corrections use
        // absolute offsets. iOS owns its own paragraph displacement.
        maintainVisibleContentPosition={
          preparingResume && Platform.OS !== "android"
            ? undefined
            : { minIndexForVisible: 0 }
        }
        ListFooterComponent={
          nextSection ? (
            <ReadingContinuationFooter
              key={`reading-continuation:${nextSection.sourceId}`}
              nextSection={nextSection}
              pullProgress={continuation.pullProgress}
              requestNextSection={continuation.requestNextSection}
              status={continuation.status}
            />
          ) : continuation.isFinale ? (
            <ReadingFinaleFooter
              pullProgress={continuation.pullProgress}
              onFinish={continuation.requestNextSection}
            />
          ) : null
        }
        keyboardShouldPersistTaps="always"
        directionalLockEnabled={Platform.OS === "ios"}
        decelerationRate="fast"
        onScroll={(event: {
          nativeEvent: {
            contentOffset: { y: number };
            contentSize?: { height?: number };
            layoutMeasurement?: { height?: number; width?: number };
          };
        }) => {
          const { contentOffset, contentSize, layoutMeasurement } =
            event.nativeEvent;
          onScrollPositionChange?.(
            contentOffset.y,
            layoutMeasurement?.height,
            isDraggingRef.current || isMomentumRef.current,
          );
          scheduleScrollIdle();
          const nextScrollOffset = contentOffset.y;
          const previousScrollOffset = scrollOffsetRef.current;
          if (
            nextScrollOffset >
            previousScrollOffset + SCROLL_DIRECTION_THRESHOLD
          ) {
            scrollDirectionRef.current = "down";
          } else if (
            nextScrollOffset <
            previousScrollOffset - SCROLL_DIRECTION_THRESHOLD
          ) {
            scrollDirectionRef.current = "up";
          }
          scrollOffsetRef.current = nextScrollOffset;
          if (typeof layoutMeasurement?.width === "number")
            viewportWidthRef.current = layoutMeasurement.width;
          // A queued scroll event may describe the viewport before safe-area
          // layout. While positioning, onLayout owns the measured height.
          if (
            !preparingResume &&
            typeof layoutMeasurement?.height === "number"
          ) {
            viewportHeightRef.current = layoutMeasurement.height;
          }
          if (typeof contentSize?.height === "number") {
            contentHeightRef.current = contentSize.height;
          }
          continuation.updateScrollGeometry({
            contentHeight: contentSize?.height,
            offsetY: nextScrollOffset,
            viewportHeight: layoutMeasurement?.height,
          });
          publishReviewVisibility();
          reportActiveSentenceDuringScroll();
          const now = getNow();
          if (
            now - lastBenchmarkScrollReportAtRef.current >=
            BENCHMARK_SCROLL_REPORT_INTERVAL_MS
          ) {
            lastBenchmarkScrollReportAtRef.current = now;
            emitBenchmarkEvent({
              type: "scroll",
              offsetY: nextScrollOffset,
              direction: scrollDirectionRef.current,
              viewportHeight: viewportHeightRef.current,
              contentHeight: contentHeightRef.current,
              activeSentenceIndex: lastVisibleSentenceRef.current,
              eventTimeMs: now,
            });
          }
        }}
        onScrollBeginDrag={() => {
          isDraggingRef.current = true;
          lastDragStartAtRef.current = getNow();
          setScrollActivity(true);
          cancelPendingJumpForUser();
          onUserScrollBegin?.();
        }}
        onScrollEndDrag={() => {
          isDraggingRef.current = false;
          lastScrollEndAtRef.current = getNow();
          reportActiveSentenceDuringScroll(true);
        }}
        onMomentumScrollBegin={() => {
          isMomentumRef.current = true;
          setScrollActivity(true);
        }}
        onMomentumScrollEnd={() => {
          isMomentumRef.current = false;
          lastMomentumEndAtRef.current = getNow();
          setScrollActivity(false);
          reportActiveSentenceDuringScroll(true);
        }}
        onContentSizeChange={(_width: number, height: number) => {
          if (typeof height === "number" && Number.isFinite(height)) {
            contentHeightRef.current = height;
            continuation.setContentHeight(height);
          }

          adjustPendingJump();
          reportActiveSentence();
          schedulePostLayoutAnchorReport();
        }}
        onLayout={(event: {
          nativeEvent: { layout?: { height?: number; width?: number } };
        }) => {
          const width = event.nativeEvent.layout?.width;
          if (typeof width === "number") viewportWidthRef.current = width;
          const height = event.nativeEvent.layout?.height;
          if (typeof height === "number" && Number.isFinite(height)) {
            viewportHeightRef.current = height;
            continuation.setViewportHeight(height);
          }

          adjustPendingJump();
          reportActiveSentence();
          schedulePostLayoutAnchorReport();
        }}
        onScrollToIndexFailed={(info: {
          averageItemLength?: number;
          index: number;
        }) => {
          const adaptiveOffset = getAdaptiveItemLayout(
            nodes,
            info.index,
          ).offset;
          const estimatedOffset = Number.isFinite(adaptiveOffset)
            ? adaptiveOffset
            : (estimatedItemOffsets.get(info.index) ??
              (info.averageItemLength || 160) * info.index);
          const pendingJump = pendingJumpRef.current;
          const pendingPlan = pendingJump
            ? getSentenceScrollPlan(
                registryRef.current,
                pendingJump.sentenceIndex,
              )
            : null;
          const isPendingTarget = pendingPlan?.itemIndex === info.index;
          const fallbackOffset = Math.max(
            isPendingTarget &&
              pendingJump?.align === "center" &&
              viewportHeightRef.current > 0
              ? estimatedOffset - viewportHeightRef.current / 2
              : estimatedOffset,
            0,
          );

          if (isPendingTarget && pendingJump) {
            keepPendingJumpAlive(pendingJump.sentenceIndex);
          }
          listRef.current?.scrollToOffset({
            offset: fallbackOffset,
            animated: false,
          });
        }}
        onViewableItemsChanged={onFlatListViewableItemsChanged}
        viewabilityConfig={viewabilityConfigRef.current}
        style={themedStyles.list}
        contentContainerStyle={[
          themedStyles.contentContainer,
          nextSection || continuation.isFinale
            ? themedStyles.continuationContentContainer
            : null,
          {
            paddingTop: contentTopInset,
            ...(contentBottomInset != null
              ? { paddingBottom: contentBottomInset }
              : {}),
          },
        ]}
      />
    </GestureDetector>
  );
  return <AndroidProseSpaceProvider>{reader}</AndroidProseSpaceProvider>;
});

export const NativeReadingRenderer = React.memo(NativeReadingRendererBase);

const styles = createThemedStyles(({ surfaces }) => ({
  list: {
    ...surfaces.pageBackground,
  },
  contentContainer: {
    ...surfaces.pageBackground,
    paddingBottom: 72,
  },
  continuationContentContainer: {
    paddingBottom: 24,
  },
}));
