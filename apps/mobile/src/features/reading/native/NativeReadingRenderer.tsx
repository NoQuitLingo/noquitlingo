import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { FlatList, Platform, StyleSheet, Text, View } from "react-native";
import type { Collocation, CollocationStore } from "@lumoralingo/shared";
import { buildReadingAssetUrl } from "../readingAssetUrl";
import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import {
  createSentenceAnchorRegistry,
  getActiveSentenceIndex,
  getSentenceScrollPlan,
  registerSentenceLayout,
  registerSentenceOwner,
} from "./sentenceAnchors";
import type {
  NativeParagraphNode,
  NativeReadingNode,
  ReadingScrollDirection,
  ReadingTouchState,
  SentenceAnchorRegistry,
  SentenceIndexRange,
} from "./types";

interface NativeReadingRendererProps {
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
  interactiveSentenceIndex?: number | null;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  showHighlights?: boolean;
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, unknown>;
  getCollocations?: (sentence: string) => Collocation[];
  onWordPress?: (word: string, sentence: string, sentenceIndex: number) => void;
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
}

type SentenceJumpAlign = "start" | "center";

export interface NativeReadingRendererHandle {
  jumpToSentence: (
    sentenceIndex: number,
    options?: { animated?: boolean; align?: SentenceJumpAlign },
  ) => void;
}

type PendingJump = {
  sentenceIndex: number;
  animated: boolean;
  align: SentenceJumpAlign;
  remainingLayoutAdjustments: number;
  expiresAt: number;
};

type ItemLayout = {
  y: number;
  height: number;
};

const RECENT_JUMP_LAYOUT_ADJUSTMENTS = 2;
const PENDING_JUMP_EXPIRE_MS = 1200;
const SCROLL_IDLE_MS = 500;
const SCROLL_ACTIVE_REPORT_INTERVAL_MS = 96;
const SCROLL_DIRECTION_THRESHOLD = 2;
const PREENTER_VIEWPORT_MULTIPLIER = 1.25;
const LOOKUP_PRIORITY_WINDOW_MS = 600;
const VISUAL_FLUSH_RETRY_MS = 50;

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
    case "paragraph":
      return Math.max(104, item.sentences.length * 82 + 12);
    default:
      return 160;
  }
};

export const NativeReadingRenderer = forwardRef<
  NativeReadingRendererHandle,
  NativeReadingRendererProps
>(function NativeReadingRenderer(
  {
    nodes,
    sentenceToNodeIndex,
    collocationVersion = 0,
    collocationStore,
    criticalSentenceRange,
    sourceId,
    baseUrl = "",
    accessToken,
    showHighlights = true,
    highlightSet,
    studyWordSet,
    studyPhraseSet,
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
  },
  ref,
) {
  const [scrollRenderEpoch, setScrollRenderEpoch] = useState(0);
  const listRef = useRef<any>(null);
  const registryRef = useRef<SentenceAnchorRegistry>(
    createSentenceAnchorRegistry(),
  );
  const itemLayoutsRef = useRef<Map<number, ItemLayout>>(new Map());
  const pendingJumpRef = useRef<PendingJump | null>(null);
  const scrollOffsetRef = useRef(0);
  const scrollDirectionRef = useRef<ReadingScrollDirection>("idle");
  const lastScrollEventAtRef = useRef(0);
  const lastActiveSentenceReportAtRef = useRef(0);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visualFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isScrollActiveRef = useRef(false);
  const isDraggingRef = useRef(false);
  const isMomentumRef = useRef(false);
  const lastScrollEndAtRef = useRef<number | null>(null);
  const lastMomentumEndAtRef = useRef<number | null>(null);
  const suppressVisualFlushUntilRef = useRef(0);
  const hasLightweightParagraphsRef = useRef(false);
  const onScrollActivityChangeRef = useRef(onScrollActivityChange);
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

  const flushPendingCollocationUpdates = useCallback(() => {
    if (pendingCollocationListenersRef.current.size === 0) {
      return;
    }

    const now = getNow();
    const waitMs = suppressVisualFlushUntilRef.current - now;
    if (waitMs > 0) {
      if (visualFlushTimerRef.current === null) {
        visualFlushTimerRef.current = setTimeout(() => {
          visualFlushTimerRef.current = null;
          flushPendingCollocationUpdates();
        }, waitMs + VISUAL_FLUSH_RETRY_MS);
      }
      return;
    }

    if (visualFlushTimerRef.current !== null) {
      clearTimeout(visualFlushTimerRef.current);
      visualFlushTimerRef.current = null;
    }

    const listeners = Array.from(pendingCollocationListenersRef.current);
    pendingCollocationListenersRef.current.clear();
    listeners.forEach((listener) => listener());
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
  }, []);

  const getScrollTouchState = useCallback((): ReadingTouchState => {
    const now = getNow();
    return {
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
    };
  }, []);

  useEffect(() => {
    onScrollActivityChangeRef.current = onScrollActivityChange;
  }, [onScrollActivityChange]);

  const setScrollActivity = useCallback((isScrolling: boolean) => {
    if (isScrollActiveRef.current === isScrolling) {
      return;
    }
    isScrollActiveRef.current = isScrolling;
    onScrollActivityChangeRef.current?.(isScrolling);
    if (!isScrolling) {
      flushPendingCollocationUpdates();
      if (hasLightweightParagraphsRef.current) {
        hasLightweightParagraphsRef.current = false;
        setScrollRenderEpoch((previous) => previous + 1);
      }
    }
  }, [flushPendingCollocationUpdates]);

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
      hasLightweightParagraphsRef.current = false;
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
  const getCollocationNotifyPolicy = useCallback(
    (
      node: NativeParagraphNode,
      itemIndex: number | undefined,
    ): "immediate" | "defer" => {
      if (!isScrollActiveRef.current) {
        return "immediate";
      }

      if (intersectsSentenceRange(node, criticalSentenceRange)) {
        return "immediate";
      }

      if (typeof itemIndex !== "number" || !Number.isFinite(itemIndex)) {
        return "immediate";
      }

      const itemLayout = itemLayoutsRef.current.get(itemIndex);
      const viewportHeight = viewportHeightRef.current;
      if (!itemLayout || viewportHeight <= 0) {
        return "immediate";
      }

      const viewportTop = scrollOffsetRef.current;
      const viewportBottom = viewportTop + viewportHeight;
      const itemTop = itemLayout.y;
      const itemBottom = itemLayout.y + itemLayout.height;
      const preenterPx = viewportHeight * PREENTER_VIEWPORT_MULTIPLIER;
      const direction = scrollDirectionRef.current;

      if (direction === "down") {
        const freezeUntil = viewportTop + viewportHeight * 0.45;
        if (itemBottom < viewportTop || itemTop < freezeUntil) {
          return "defer";
        }
        if (itemTop <= viewportBottom + preenterPx) {
          return "immediate";
        }
        return "immediate";
      }

      if (direction === "up") {
        const freezeAfter = viewportBottom - viewportHeight * 0.45;
        if (itemTop > viewportBottom || itemBottom > freezeAfter) {
          return "defer";
        }
        if (itemBottom >= viewportTop - preenterPx) {
          return "immediate";
        }
        return "immediate";
      }

      return "defer";
    },
    [criticalSentenceRange, intersectsSentenceRange],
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
  const listExtraData = useMemo(
    () => ({
      collocationStore,
      criticalSentenceRange,
      legacyCollocationVersion,
      legacyGetCollocations,
      highlightSet,
      knownWords,
      scrollRenderEpoch,
      showHighlights,
      studyPhraseSet,
      studyWordSet,
      unclearSentenceMap,
    }),
    [
      collocationStore,
      criticalSentenceRange,
      highlightSet,
      knownWords,
      legacyCollocationVersion,
      legacyGetCollocations,
      scrollRenderEpoch,
      showHighlights,
      studyPhraseSet,
      studyWordSet,
      unclearSentenceMap,
    ],
  );
  const estimatedItemOffsets = useMemo(() => {
    const offsets = new Map<number, number>();
    let offset = 0;
    nodes.forEach((node, index) => {
      offsets.set(index, offset);
      offset += getEstimatedReadingItemSize(index, node);
    });
    return offsets;
  }, [nodes]);

  const getItemOffset = useCallback((itemIndex: number, refresh = false) => {
    const measuredLayout = itemLayoutsRef.current.get(itemIndex);
    if (typeof measuredLayout?.y === "number" && !refresh) {
      return measuredLayout.y;
    }

    const offset = listRef.current?.getState?.()?.positionAtIndex?.(itemIndex);
    if (typeof offset === "number" && Number.isFinite(offset)) {
      const previousLayout = itemLayoutsRef.current.get(itemIndex);
      itemLayoutsRef.current.set(itemIndex, {
        height:
          previousLayout?.height ??
          (nodes[itemIndex]
            ? getEstimatedReadingItemSize(itemIndex, nodes[itemIndex])
            : 0),
        y: offset,
      });
      return offset;
    }

    return measuredLayout?.y ?? estimatedItemOffsets.get(itemIndex) ?? null;
  }, [estimatedItemOffsets, nodes]);

  const getCurrentItemOffsets = useCallback(
    () => {
      const offsets = new Map<number, number>();
      itemLayoutsRef.current.forEach((layout, index) => {
        offsets.set(index, layout.y);
      });
      return offsets;
    },
    [],
  );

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
          (
            entry,
          ): entry is { itemIndex: number; sentenceIndex: number } =>
            entry !== null,
        );

      if (!anchors.length) {
        return null;
      }

      return anchors[Math.floor((anchors.length - 1) / 2)].sentenceIndex;
    },
    [nodes],
  );

  const reportActiveSentence = useCallback((forcePublish = false) => {
    const viewportHeight = viewportHeightRef.current;
    const contentHeight = contentHeightRef.current;
    const scrollRemaining =
      contentHeight - scrollOffsetRef.current - viewportHeight;
    const isScrolledToBottom =
      viewportHeight > 0 &&
      contentHeight > viewportHeight + 1 &&
      scrollRemaining <= 2;
    const viewportAnchorOffset = isScrolledToBottom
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

    if (
      activeSentenceIndex !== null &&
      (forcePublish || activeSentenceIndex !== lastVisibleSentenceRef.current)
    ) {
      lastVisibleSentenceRef.current = activeSentenceIndex;
      onVisibleSentenceChange?.(activeSentenceIndex);
      return true;
    }

    return activeSentenceIndex !== null;
  }, [getCurrentItemOffsets, onVisibleSentenceChange]);

  const getSentenceAbsoluteOffset = useCallback(
    (
      sentenceIndex: number,
      options: { align?: SentenceJumpAlign; refreshItemOffset?: boolean } = {},
    ) => {
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan || plan.kind !== "fine") {
        return null;
      }

      const itemOffset = getItemOffset(
        plan.itemIndex,
        options.refreshItemOffset,
      );
      if (itemOffset === null) {
        return null;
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
    Object.entries(sentenceToNodeIndex).forEach(
      ([sentenceIndex, itemIndex]) => {
        registerSentenceOwner(registry, Number(sentenceIndex), itemIndex);
      },
    );
    registryRef.current = registry;
    itemLayoutsRef.current = new Map();
    visibleItemIndicesRef.current = new Set();
    lastViewableSentenceAnchorRef.current = null;
    pendingJumpRef.current = null;
  }, [sentenceToNodeIndex]);

  const performFineAdjustment = useCallback(
    (
      sentenceIndex: number,
      animated: boolean,
      options: {
        align?: SentenceJumpAlign;
        keepPending?: boolean;
        refreshItemOffset?: boolean;
      } = {},
    ) => {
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

      listRef.current?.scrollToOffset({
        offset,
        animated,
      });
      if (!options.keepPending) {
        pendingJumpRef.current = null;
      }
      return true;
    },
    [getSentenceAbsoluteOffset],
  );

  const getActivePendingJump = useCallback(() => {
    const pendingJump = pendingJumpRef.current;
    if (!pendingJump) {
      return null;
    }

    if (Date.now() > pendingJump.expiresAt) {
      pendingJumpRef.current = null;
      return null;
    }

    return pendingJump;
  }, []);

  const adjustPendingJump = useCallback(() => {
    const pendingJump = getActivePendingJump();
    if (!pendingJump) {
      return false;
    }

    const remainingLayoutAdjustments = Math.max(
      0,
      pendingJump.remainingLayoutAdjustments - 1,
    );
    const keepPending = remainingLayoutAdjustments > 0;
    const adjusted = performFineAdjustment(
      pendingJump.sentenceIndex,
      pendingJump.animated,
      {
        align: pendingJump.align,
        keepPending,
        refreshItemOffset: true,
      },
    );

    if (adjusted && keepPending) {
      pendingJumpRef.current = {
        ...pendingJump,
        animated: false,
        remainingLayoutAdjustments,
      };
    }

    return adjusted;
  }, [getActivePendingJump, performFineAdjustment]);

  const jumpToSentence = useCallback(
    (
      sentenceIndex: number,
      options?: { animated?: boolean; align?: SentenceJumpAlign },
    ) => {
      const animated = options?.animated ?? true;
      const align = options?.align ?? "start";
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (!plan) {
        return;
      }

      pendingJumpRef.current = {
        sentenceIndex,
        animated: false,
        align,
        remainingLayoutAdjustments: RECENT_JUMP_LAYOUT_ADJUSTMENTS,
        expiresAt: Date.now() + PENDING_JUMP_EXPIRE_MS,
      };

      if (
        performFineAdjustment(sentenceIndex, animated, {
          align,
          keepPending: true,
        })
      ) {
        return;
      }

      listRef.current?.scrollToIndex({
        index: plan.itemIndex,
        animated,
      });

      performFineAdjustment(sentenceIndex, false, { align, keepPending: true });
    },
    [performFineAdjustment],
  );

  useImperativeHandle(
    ref,
    () => ({
      jumpToSentence,
    }),
    [jumpToSentence],
  );

  const handleSentenceLayout = useCallback(
    (sentenceIndex: number, localY: number, height?: number) => {
      registerSentenceLayout(registryRef.current, sentenceIndex, localY, height);
      const plan = getSentenceScrollPlan(registryRef.current, sentenceIndex);
      if (plan) {
        if (pendingJumpRef.current?.sentenceIndex !== sentenceIndex) {
          getItemOffset(plan.itemIndex);
        }
      }

      reportActiveSentence();

      const pendingJump = pendingJumpRef.current;
      if (pendingJump?.sentenceIndex === sentenceIndex) {
        adjustPendingJump();
      }
    },
    [adjustPendingJump, getItemOffset, reportActiveSentence],
  );

  const publishFallbackVisibleParagraph = useCallback(() => {
    const sentenceIndex = getViewableParagraphAnchor(
      visibleItemIndicesRef.current,
    );
    if (
      sentenceIndex !== null &&
      lastVisibleSentenceRef.current !== sentenceIndex
    ) {
      lastVisibleSentenceRef.current = sentenceIndex;
      onVisibleSentenceChange?.(sentenceIndex);
      return true;
    }

    return sentenceIndex !== null;
  }, [getViewableParagraphAnchor, onVisibleSentenceChange]);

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
        itemLayoutsRef.current.set(itemIndex, {
          height:
            typeof height === "number" && Number.isFinite(height) ? height : 0,
          y,
        });
        if (!reportActiveSentence()) {
          publishFallbackVisibleParagraph();
        }
      }
    },
    [publishFallbackVisibleParagraph, reportActiveSentence],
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

  const CellRendererComponent = useCallback(
    ({ children, index, onLayout, style, ...rest }: any) => (
      <View
        {...rest}
        style={style}
        onLayout={(event) => {
          onLayout?.(event);
          handleCellLayout(
            index,
            event.nativeEvent.layout.y,
            event.nativeEvent.layout.height,
          );
        }}
      >
        {children}
      </View>
    ),
    [handleCellLayout],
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
                  backgroundColor: "rgba(181, 118, 20, 0.12)",
                  borderColor: "rgba(181, 118, 20, 0.28)",
                  borderRadius: 4,
                  borderWidth: 1,
                  color: "#b57614",
                  fontSize: 10,
                  fontWeight: "700",
                  letterSpacing: 1.2,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  textTransform: "uppercase",
                }}
              >
                Reading Mode
              </Text>
              <View
                style={{
                  backgroundColor: "rgba(181, 118, 20, 0.25)",
                  flex: 1,
                  height: 1,
                }}
              />
            </View>

            <Text
              style={{
                color: "#1b1f24",
                fontFamily: "Merriweather",
                fontSize: 32,
                fontWeight: "700",
                letterSpacing: -0.6,
                lineHeight: 38,
                marginBottom: item.metaLine ? 18 : 0,
              }}
            >
              {item.title}
            </Text>

            {item.metaLine ? (
              <Text
                style={{
                  borderTopColor: "rgba(28, 28, 30, 0.12)",
                  borderTopWidth: 1,
                  color: "#6b7280",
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
        const lightweight =
          isScrollActiveRef.current &&
          !visibleItemIndicesRef.current.has(index) &&
          !intersectsSentenceRange(item, criticalSentenceRange);
        if (lightweight) {
          hasLightweightParagraphsRef.current = true;
        }

        return (
          <View key={item.nodeId}>
            <NativeParagraphBlock
              node={item}
              itemIndex={index}
              showHighlights={showHighlights}
              lightweight={lightweight}
              highlightSet={highlightSet}
              studyWordSet={studyWordSet}
              studyPhraseSet={studyPhraseSet}
              knownWords={knownWords}
              unclearSentenceMap={unclearSentenceMap}
              collocationStore={collocationStore}
              subscribeCollocationUpdates={subscribeCollocationUpdates}
              getCollocations={legacyGetCollocations}
              getScrollTouchState={getScrollTouchState}
              onLookupTouchStart={beginLookupPriorityWindow}
              onSentenceLayout={handleSentenceLayout}
              onWordPress={onWordPress}
              onSentencePress={onSentencePress}
            />
          </View>
        );
      }

      if (item.kind === "image") {
        const imageUrl = buildReadingAssetUrl({
          baseUrl,
          sourceId,
          assetPath: item.imagePath,
          accessToken,
        });

        return (
          <View key={item.nodeId}>
            <NativeImageBlock
              node={item}
              imageUrl={imageUrl}
              resolveMissingDimensions={false}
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
              color: item.kind === "subtitle" ? "#4b5563" : "#1b1f24",
              fontSize: item.kind === "subtitle" ? 18 : 26,
              lineHeight: item.kind === "subtitle" ? 28 : 34,
              fontWeight: item.kind === "subtitle" ? "400" : "700",
              fontStyle: item.kind === "subtitle" ? "italic" : "normal",
            }}
          >
            {item.text}
          </Text>
        </View>
      );
    },
    [
      accessToken,
      baseUrl,
      collocationStore,
      criticalSentenceRange,
      handleSentenceLayout,
      highlightSet,
      beginLookupPriorityWindow,
      getScrollTouchState,
      intersectsSentenceRange,
      legacyGetCollocations,
      knownWords,
      unclearSentenceMap,
      onImagePress,
      onSentencePress,
      onWordPress,
      showHighlights,
      sourceId,
      subscribeCollocationUpdates,
      studyPhraseSet,
      studyWordSet,
    ],
  );

  return (
    <FlatList
      ref={listRef}
      data={nodes}
      CellRendererComponent={CellRendererComponent}
      extraData={listExtraData}
      keyExtractor={(item: NativeReadingNode) => item.nodeId}
      renderItem={renderItem}
      initialNumToRender={1}
      maxToRenderPerBatch={1}
      removeClippedSubviews={false}
      scrollEventThrottle={16}
      updateCellsBatchingPeriod={100}
      windowSize={5}
      keyboardShouldPersistTaps="always"
      directionalLockEnabled={Platform.OS === "ios"}
      decelerationRate="fast"
      onScroll={(event: {
        nativeEvent: {
          contentOffset: { y: number };
          contentSize?: { height?: number };
          layoutMeasurement?: { height?: number };
        };
      }) => {
        const { contentOffset, contentSize, layoutMeasurement } =
          event.nativeEvent;
        scheduleScrollIdle();
        const nextScrollOffset = contentOffset.y;
        const previousScrollOffset = scrollOffsetRef.current;
        if (nextScrollOffset > previousScrollOffset + SCROLL_DIRECTION_THRESHOLD) {
          scrollDirectionRef.current = "down";
        } else if (
          nextScrollOffset <
          previousScrollOffset - SCROLL_DIRECTION_THRESHOLD
        ) {
          scrollDirectionRef.current = "up";
        }
        scrollOffsetRef.current = nextScrollOffset;
        if (typeof layoutMeasurement?.height === "number") {
          viewportHeightRef.current = layoutMeasurement.height;
        }
        if (typeof contentSize?.height === "number") {
          contentHeightRef.current = contentSize.height;
        }
        reportActiveSentenceDuringScroll();
      }}
      onScrollBeginDrag={() => {
        isDraggingRef.current = true;
        setScrollActivity(true);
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
        }

        adjustPendingJump();
      }}
      onLayout={(event: {
        nativeEvent: { layout?: { height?: number } };
      }) => {
        const height = event.nativeEvent.layout?.height;
        if (typeof height === "number" && Number.isFinite(height)) {
          viewportHeightRef.current = height;
        }

        adjustPendingJump();
      }}
      onScrollToIndexFailed={(info: {
        averageItemLength?: number;
        index: number;
      }) => {
        const fallbackOffset = Math.max(
          (info.averageItemLength || 160) * info.index,
          0,
        );
        listRef.current?.scrollToOffset({ offset: fallbackOffset, animated: false });
      }}
      onViewableItemsChanged={onFlatListViewableItemsChanged}
      viewabilityConfig={viewabilityConfigRef.current}
      style={styles.list}
      contentContainerStyle={styles.contentContainer}
    />
  );
});

const styles = StyleSheet.create({
  list: {
    backgroundColor: "#f4f5f7",
  },
  contentContainer: {
    backgroundColor: "#f4f5f7",
    paddingBottom: 72,
  },
});
