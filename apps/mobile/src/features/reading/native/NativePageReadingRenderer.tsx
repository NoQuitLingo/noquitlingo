import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { buildReadingAssetUrl } from "../readingAssetUrl";
import { colorTokens, rgbaToken } from "../../../styles";
import { LegendList } from "./LegendListAdapter";
import { NativeImageBlock } from "./NativeImageBlock";
import type {
  NativeArticleHeaderNode,
  NativeImageNode,
  NativeReadingNode,
} from "./types";

type EmptyPageNode = {
  kind: "empty";
  nodeId: "empty-pages";
};

type ContinuationNode = {
  kind: "continuation";
  nodeId: string;
};

type ContinuationStatus = "idle" | "loading" | "error";

type PageReadingSectionLink = {
  title: string;
  sourceId: string;
};

type NativePageReadingSection = {
  sourceId: string;
  title: string;
  nodes: NativeReadingNode[];
};

type SectionImageNode = NativeImageNode & {
  sectionSourceId: string;
  sectionTitle: string;
  sectionDenseIndex: number;
  sectionPageCount: number;
};

type SectionHeaderNode = NativeArticleHeaderNode & {
  sectionSourceId: string;
};

type NativePageReadingItem =
  | SectionHeaderNode
  | SectionImageNode
  | ContinuationNode
  | EmptyPageNode;

type ViewablePageEntry = {
  index?: number | null;
  item?: NativePageReadingItem;
};

export interface VisiblePageProgressEvent {
  pageIndex: number;
  pageCount: number;
  sourceId: string;
}

interface NativePageReadingRendererProps {
  nodes: NativeReadingNode[];
  initialPageIndex?: number | null;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  previousSection?: PageReadingSectionLink | null;
  nextSection?: PageReadingSectionLink | null;
  onNavigateToSection?: (sourceId: string) => void | Promise<void>;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisiblePageChange?: (event: VisiblePageProgressEvent) => void;
}

export interface NativePageReadingRendererHandle {
  jumpToPage: (pageIndex: number, options?: { animated?: boolean }) => void;
  publishCurrentAnchor: () => void;
}

const EMPTY_PAGE_NODE: EmptyPageNode = { kind: "empty", nodeId: "empty-pages" };
const NEXT_SECTION_PULL_ACTIVATION_DISTANCE = 10;
const NEXT_SECTION_PULL_TRIGGER_DISTANCE = 76;
const NEXT_SECTION_PULL_RESET_DURATION = 160;
const NEXT_SECTION_BOTTOM_TOLERANCE = 4;
const VIEWPORT_TOP_ANCHOR_OFFSET = 32;
const PAGE_READING_DRAW_DISTANCE = 1800;

const getPageReadingItemType = (item: NativePageReadingItem): string =>
  item.kind;

const getEstimatedPageReadingItemSize = (
  _index: number,
  item: NativePageReadingItem,
): number => {
  switch (item.kind) {
    case "article-header":
      return 220;
    case "continuation":
      return 260;
    case "empty":
      return 180;
    case "image":
      return 620;
    default:
      return 240;
  }
};

const clampDensePageIndex = (pageIndex: number, totalPages: number): number => {
  if (totalPages <= 0 || !Number.isFinite(pageIndex)) {
    return 0;
  }
  return Math.min(Math.max(Math.floor(pageIndex), 0), totalPages - 1);
};

const getInitialDensePageIndex = (
  initialPageIndex: number | null | undefined,
  totalPages: number,
): number => {
  if (
    typeof initialPageIndex !== "number" ||
    !Number.isFinite(initialPageIndex) ||
    initialPageIndex < 0 ||
    initialPageIndex >= totalPages
  ) {
    return 0;
  }

  return Math.floor(initialPageIndex);
};

const getActiveDensePageIndex = ({
  viewableItems,
  imagePages,
  pageItemIndexes,
  itemOffsets,
  scrollOffset,
  fallbackPageListOffset,
}: {
  viewableItems?: ViewablePageEntry[];
  imagePages: SectionImageNode[];
  pageItemIndexes: number[];
  itemOffsets: Map<number, number>;
  scrollOffset: number;
  fallbackPageListOffset: number;
}): number | null => {
  const targetOffset = Math.max(scrollOffset + VIEWPORT_TOP_ANCHOR_OFFSET, 0);
  let nextMatch: { denseIndex: number; offset: number } | null = null;
  let previousMatch: { denseIndex: number; offset: number } | null = null;
  let fallbackDenseIndex: number | null = null;

  viewableItems?.forEach((entry) => {
    const item = entry.item;
    if (item?.kind !== "image") {
      return;
    }

    const exactDenseIndex = imagePages.findIndex(
      (page) => page.nodeId === item.nodeId,
    );
    const denseIndexFromItem =
      exactDenseIndex < 0 && typeof entry.index === "number"
        ? pageItemIndexes.indexOf(entry.index)
        : -1;
    const denseIndex =
      exactDenseIndex >= 0
        ? exactDenseIndex
        : denseIndexFromItem >= 0
          ? denseIndexFromItem
          : imagePages.findIndex((page) =>
              page.nodeId.endsWith(`:${item.nodeId}`),
            );
    if (denseIndex < 0) {
      return;
    }

    if (fallbackDenseIndex === null) {
      fallbackDenseIndex = denseIndex;
    }

    const resolvedPageItemIndex = pageItemIndexes[denseIndex];
    const itemIndex =
      typeof resolvedPageItemIndex === "number" && resolvedPageItemIndex >= 0
        ? resolvedPageItemIndex
        : typeof entry.index === "number"
          ? entry.index
          : fallbackPageListOffset + denseIndex;
    const offset = itemOffsets.get(itemIndex);
    if (typeof offset !== "number") {
      return;
    }

    if (offset >= targetOffset) {
      if (
        nextMatch === null ||
        offset < nextMatch.offset ||
        (offset === nextMatch.offset && denseIndex < nextMatch.denseIndex)
      ) {
        nextMatch = { denseIndex, offset };
      }
      return;
    }

    if (
      previousMatch === null ||
      offset > previousMatch.offset ||
      (offset === previousMatch.offset && denseIndex > previousMatch.denseIndex)
    ) {
      previousMatch = { denseIndex, offset };
    }
  });

  return (
    nextMatch?.denseIndex ??
    previousMatch?.denseIndex ??
    fallbackDenseIndex ??
    null
  );
};

export const NativePageReadingRenderer = forwardRef<
  NativePageReadingRendererHandle,
  NativePageReadingRendererProps
>(function NativePageReadingRenderer(
  {
    nodes,
    initialPageIndex,
    sourceId,
    baseUrl = "",
    accessToken,
    previousSection,
    nextSection,
    onNavigateToSection,
    onImagePress,
    onVisiblePageChange,
  },
  ref,
) {
  const listRef = useRef<any>(null);
  const lastVisiblePageKeyRef = useRef<string | null>(null);
  const currentPageKeyRef = useRef<string | null>(null);
  const itemOffsetsRef = useRef<Map<number, number>>(new Map());
  const viewableItemsRef = useRef<ViewablePageEntry[]>([]);
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const requestedNextSectionRef = useRef<string | null>(null);
  const continuationStatusRef = useRef<ContinuationStatus>("idle");
  const scrollOffsetValue = useSharedValue(0);
  const viewportHeightValue = useSharedValue(0);
  const contentHeightValue = useSharedValue(0);
  const pullStartTranslationY = useSharedValue(Number.NaN);
  const pullProgress = useSharedValue(0);
  const pullReady = useSharedValue(false);
  const pullCommitted = useSharedValue(false);
  const readingSections = useMemo<NativePageReadingSection[]>(
    () => [
      {
        sourceId: sourceId || "",
        title:
          nodes.find(
            (node): node is NativeArticleHeaderNode =>
              node.kind === "article-header",
          )?.title || "",
        nodes,
      },
    ],
    [nodes, sourceId],
  );
  const imagePages = useMemo(
    () =>
      readingSections.flatMap((section) => {
        const sectionImages = section.nodes.filter(
          (node): node is NativeImageNode =>
            node.kind === "image" && Boolean(node.imagePath),
        );
        return sectionImages.map((node, sectionDenseIndex) => ({
          ...node,
          nodeId: `${section.sourceId}:${node.nodeId}`,
          sectionSourceId: section.sourceId,
          sectionTitle: section.title,
          sectionDenseIndex,
          sectionPageCount: sectionImages.length,
        }));
      }),
    [readingSections],
  );
  const getInitialSourceDensePageIndex = useCallback(() => {
    const sourcePages = imagePages
      .map((page, denseIndex) => ({ page, denseIndex }))
      .filter(({ page }) => page.sectionSourceId === (sourceId || ""));
    if (sourcePages.length === 0) {
      return getInitialDensePageIndex(initialPageIndex, imagePages.length);
    }
    const localIndex = getInitialDensePageIndex(
      initialPageIndex,
      sourcePages.length,
    );
    return sourcePages[localIndex]?.denseIndex ?? sourcePages[0].denseIndex;
  }, [imagePages, initialPageIndex, sourceId]);
  const initialSourceDensePageIndex = getInitialSourceDensePageIndex();
  const [currentDensePageIndex, setCurrentDensePageIndex] = useState(
    initialSourceDensePageIndex,
  );
  const currentDensePageIndexRef = useRef(initialSourceDensePageIndex);
  const [continuationStatus, setContinuationStatus] =
    useState<ContinuationStatus>("idle");

  const updateContinuationStatus = useCallback((status: ContinuationStatus) => {
    continuationStatusRef.current = status;
    setContinuationStatus(status);
  }, []);

  const data = useMemo<NativePageReadingItem[]>(() => {
    const sectionItems = readingSections.flatMap((section) => {
      const header = section.nodes.find(
        (node): node is NativeArticleHeaderNode =>
          node.kind === "article-header",
      );
      const sectionImages = imagePages.filter(
        (page) => page.sectionSourceId === section.sourceId,
      );
      if (sectionImages.length === 0) {
        return [];
      }
      return [
        {
          ...(header || {
            kind: "article-header",
            nodeId: `article-header:${section.sourceId}`,
            blockIndex: -1,
            title: section.title,
          }),
          nodeId: `${section.sourceId}:${header?.nodeId || "article-header"}`,
          title: header?.title || section.title,
          sectionSourceId: section.sourceId,
        } as SectionHeaderNode,
        ...sectionImages,
      ];
    });
    const hasContinuation =
      imagePages.length > 0 && (previousSection || nextSection);
    const continuationNode: ContinuationNode = {
      kind: "continuation",
      nodeId: `page-continuation:${readingSections.at(-1)?.sourceId || sourceId || "unknown"}:${nextSection?.sourceId || "end"}`,
    };
    return [
      ...(sectionItems.length > 0 ? sectionItems : [EMPTY_PAGE_NODE]),
      ...(hasContinuation ? [continuationNode] : []),
    ].filter(Boolean) as NativePageReadingItem[];
  }, [imagePages, nextSection, previousSection, readingSections, sourceId]);
  const geometryDataRef = useRef(data);
  if (geometryDataRef.current !== data) {
    geometryDataRef.current = data;
    contentHeightRef.current = 0;
    itemOffsetsRef.current.clear();
  }

  const pageListOffset = data[0]?.kind === "article-header" ? 1 : 0;
  const pageItemIndexes = useMemo(() => {
    const itemIndexByNodeId = new Map(
      data.map((item, itemIndex) => [item.nodeId, itemIndex] as const),
    );
    return imagePages.map((page) => itemIndexByNodeId.get(page.nodeId) ?? -1);
  }, [data, imagePages]);
  const nextSectionSourceId = nextSection?.sourceId;
  const initialDensePageIndex = initialSourceDensePageIndex;
  const initialDensePageIndexRef = useRef(initialDensePageIndex);
  initialDensePageIndexRef.current = initialDensePageIndex;
  const initialScrollIndex =
    imagePages.length > 0 &&
    typeof initialPageIndex === "number" &&
    Number.isFinite(initialPageIndex) &&
    initialPageIndex >= 0 &&
    initialPageIndex <
      (imagePages[initialDensePageIndex]?.sectionPageCount ?? imagePages.length)
      ? pageItemIndexes[initialDensePageIndex]
      : undefined;

  const getItemOffset = useCallback((itemIndex: number) => {
    const offset = listRef.current?.getState?.()?.positionAtIndex?.(itemIndex);
    if (typeof offset === "number" && Number.isFinite(offset)) {
      itemOffsetsRef.current.set(itemIndex, offset);
      return offset;
    }

    return itemOffsetsRef.current.get(itemIndex) ?? null;
  }, []);

  const getCurrentItemOffsets = useCallback(() => {
    const offsets = new Map<number, number>();
    viewableItemsRef.current.forEach((entry) => {
      if (entry.item?.kind !== "image" || typeof entry.index !== "number") {
        return;
      }
      const index = entry.index;
      const offset = getItemOffset(index);
      if (offset !== null) {
        offsets.set(index, offset);
      }
    });
    return offsets;
  }, [getItemOffset]);

  useEffect(() => {
    const requestedDensePageIndex = initialDensePageIndexRef.current;
    currentDensePageIndexRef.current = requestedDensePageIndex;
    setCurrentDensePageIndex(requestedDensePageIndex);
    const requestedPage = imagePages[requestedDensePageIndex];
    currentPageKeyRef.current = requestedPage
      ? `${requestedPage.sectionSourceId}:${requestedPage.sectionDenseIndex}`
      : null;
  }, [initialPageIndex, sourceId]);

  useEffect(() => {
    const retainedPageKey = currentPageKeyRef.current;
    const retainedDensePageIndex = retainedPageKey
      ? imagePages.findIndex(
          (page) =>
            `${page.sectionSourceId}:${page.sectionDenseIndex}` ===
            retainedPageKey,
        )
      : -1;
    const nextDensePageIndex =
      retainedDensePageIndex >= 0
        ? retainedDensePageIndex
        : initialDensePageIndexRef.current;
    currentDensePageIndexRef.current = nextDensePageIndex;
    setCurrentDensePageIndex(nextDensePageIndex);
    const nextPage = imagePages[nextDensePageIndex];
    currentPageKeyRef.current = nextPage
      ? `${nextPage.sectionSourceId}:${nextPage.sectionDenseIndex}`
      : null;
  }, [imagePages]);

  useEffect(() => {
    requestedNextSectionRef.current = null;
    updateContinuationStatus("idle");
    pullStartTranslationY.value = Number.NaN;
    pullReady.value = false;
    pullCommitted.value = false;
    pullProgress.value = withTiming(0, {
      duration: NEXT_SECTION_PULL_RESET_DURATION,
    });
  }, [
    nextSectionSourceId,
    pullCommitted,
    pullProgress,
    pullReady,
    pullStartTranslationY,
    sourceId,
    updateContinuationStatus,
  ]);

  useEffect(() => {
    contentHeightValue.value = 0;
  }, [contentHeightValue, data]);

  const requestNextSection = useCallback(async () => {
    const requestedSourceId = nextSectionSourceId;
    if (
      !requestedSourceId ||
      !onNavigateToSection ||
      requestedNextSectionRef.current === requestedSourceId ||
      continuationStatusRef.current === "loading"
    ) {
      return;
    }

    requestedNextSectionRef.current = requestedSourceId;
    updateContinuationStatus("loading");
    pullProgress.value = withTiming(1, { duration: 120 });

    try {
      await onNavigateToSection(requestedSourceId);
    } catch {
      if (requestedNextSectionRef.current === requestedSourceId) {
        requestedNextSectionRef.current = null;
        updateContinuationStatus("error");
        pullProgress.value = withTiming(0, {
          duration: NEXT_SECTION_PULL_RESET_DURATION,
        });
      }
    }
  }, [
    nextSectionSourceId,
    onNavigateToSection,
    pullProgress,
    updateContinuationStatus,
  ]);

  const resetPullProgress = useCallback(() => {
    pullStartTranslationY.value = Number.NaN;
    pullReady.value = false;
    pullCommitted.value = false;
    if (continuationStatusRef.current !== "loading") {
      pullProgress.value = withTiming(0, {
        duration: NEXT_SECTION_PULL_RESET_DURATION,
      });
    }
  }, [pullCommitted, pullProgress, pullReady, pullStartTranslationY]);

  const continuationGesture = useMemo(() => {
    const canContinue = Boolean(
      nextSectionSourceId &&
      onNavigateToSection &&
      continuationStatus !== "loading",
    );
    const panGesture = Gesture.Pan()
      .enabled(canContinue)
      .activeOffsetY([-6, 6])
      .failOffsetX([-32, 32])
      .onBegin(() => {
        const viewportHeight = viewportHeightValue.value;
        const contentHeight = contentHeightValue.value;
        const scrollOffset = Math.max(scrollOffsetValue.value, 0);
        const hasGeometry = viewportHeight > 0 && contentHeight > 0;
        const atBottom =
          hasGeometry &&
          (contentHeight <= viewportHeight + NEXT_SECTION_BOTTOM_TOLERANCE ||
            scrollOffset + viewportHeight >=
              contentHeight - NEXT_SECTION_BOTTOM_TOLERANCE);

        pullCommitted.value = false;
        pullReady.value = false;
        pullStartTranslationY.value = atBottom ? 0 : Number.NaN;
        if (!atBottom) {
          pullProgress.value = 0;
        }
      })
      .onUpdate((event) => {
        const viewportHeight = viewportHeightValue.value;
        const contentHeight = contentHeightValue.value;
        const scrollOffset = Math.max(scrollOffsetValue.value, 0);
        const hasGeometry = viewportHeight > 0 && contentHeight > 0;
        const atBottom =
          hasGeometry &&
          (contentHeight <= viewportHeight + NEXT_SECTION_BOTTOM_TOLERANCE ||
            scrollOffset + viewportHeight >=
              contentHeight - NEXT_SECTION_BOTTOM_TOLERANCE);

        if (!atBottom) {
          pullStartTranslationY.value = Number.NaN;
          pullProgress.value = 0;
          pullReady.value = false;
          return;
        }

        if (Number.isNaN(pullStartTranslationY.value)) {
          pullStartTranslationY.value = event.translationY;
          return;
        }

        const verticalPull = pullStartTranslationY.value - event.translationY;
        if (
          verticalPull <= NEXT_SECTION_PULL_ACTIVATION_DISTANCE ||
          Math.abs(event.translationX) > verticalPull
        ) {
          pullProgress.value = 0;
          pullReady.value = false;
          return;
        }

        const nextProgress = Math.min(
          1,
          (verticalPull - NEXT_SECTION_PULL_ACTIVATION_DISTANCE) /
            NEXT_SECTION_PULL_TRIGGER_DISTANCE,
        );
        pullProgress.value = nextProgress;
        pullReady.value = nextProgress >= 1;
      })
      .onEnd((_event, success) => {
        if (success && pullReady.value) {
          pullCommitted.value = true;
          pullProgress.value = withTiming(1, { duration: 100 });
          runOnJS(requestNextSection)();
          return;
        }
        pullProgress.value = withTiming(0, {
          duration: NEXT_SECTION_PULL_RESET_DURATION,
        });
      })
      .onFinalize(() => {
        pullStartTranslationY.value = Number.NaN;
        pullReady.value = false;
        if (!pullCommitted.value) {
          pullProgress.value = withTiming(0, {
            duration: NEXT_SECTION_PULL_RESET_DURATION,
          });
        }
        pullCommitted.value = false;
      });

    return Gesture.Simultaneous(Gesture.Native(), panGesture);
  }, [
    contentHeightValue,
    continuationStatus,
    nextSectionSourceId,
    onNavigateToSection,
    pullCommitted,
    pullProgress,
    pullReady,
    pullStartTranslationY,
    requestNextSection,
    scrollOffsetValue,
    viewportHeightValue,
  ]);

  const continuationCardAnimatedStyle = useAnimatedStyle(() => {
    const progress = pullProgress.value;
    return {
      transform: [
        { translateY: progress * -12 },
        { scale: 1 + progress * 0.012 },
      ] as const,
    };
  });

  const continuationFillAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pullProgress.value > 0 ? 1 : 0,
    transform: [{ scaleX: Math.max(pullProgress.value, 0.001) }] as const,
  }));

  const continuationIdlePromptAnimatedStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - pullProgress.value * 4),
  }));

  const continuationReadyPromptAnimatedStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, pullProgress.value * 4 - 3)),
  }));

  const continuationIconAnimatedStyle = useAnimatedStyle(() => ({
    opacity: 0.72 + pullProgress.value * 0.28,
    transform: [
      { translateY: pullProgress.value * -4 },
      { scale: 0.92 + pullProgress.value * 0.12 },
    ] as const,
  }));

  useEffect(() => {
    const adjacentDenseIndexes = [
      currentDensePageIndex - 1,
      currentDensePageIndex + 1,
    ].filter((pageIndex) => pageIndex >= 0 && pageIndex < imagePages.length);

    const preloadTargets = adjacentDenseIndexes
      .map((pageIndex) => imagePages[pageIndex])
      .filter((page): page is SectionImageNode => Boolean(page));

    preloadTargets.forEach((page) => {
      const imagePath = page.imagePath;
      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId: page.sectionSourceId || sourceId,
        assetPath: imagePath,
        accessToken,
      });
      if (imageUrl) {
        Image.prefetch?.(imageUrl);
      }
    });
  }, [
    accessToken,
    baseUrl,
    currentDensePageIndex,
    imagePages,
    sourceId,
  ]);

  const publishDensePageIndex = useCallback(
    (densePageIndex: number, options: { forcePublish?: boolean } = {}) => {
      const page = imagePages[densePageIndex];
      if (!page) {
        return false;
      }

      currentDensePageIndexRef.current = densePageIndex;
      setCurrentDensePageIndex((previous) =>
        previous === densePageIndex ? previous : densePageIndex,
      );
      const pageKey = `${page.sectionSourceId}:${page.sectionDenseIndex}`;
      currentPageKeyRef.current = pageKey;
      if (
        options.forcePublish !== true &&
        pageKey === lastVisiblePageKeyRef.current
      ) {
        return true;
      }

      lastVisiblePageKeyRef.current = pageKey;
      onVisiblePageChange?.({
        pageIndex: page.sectionDenseIndex,
        pageCount: page.sectionPageCount,
        sourceId: page.sectionSourceId,
      });
      return true;
    },
    [imagePages, onVisiblePageChange],
  );

  const getCurrentDensePageIndex = useCallback(
    (options: { allowCurrentFallback?: boolean } = {}) => {
      if (imagePages.length === 0) {
        return null;
      }

      const viewportHeight = viewportHeightRef.current;
      const contentHeight = contentHeightRef.current;
      const hasStableGeometry = viewportHeight > 0 && contentHeight > 0;
      const isScrollable = contentHeight > viewportHeight + 1;
      const isAtTrueBottom =
        hasStableGeometry &&
        isScrollable &&
        scrollOffsetRef.current + viewportHeight >= contentHeight - 2;
      const isCompleteNoScroll = hasStableGeometry && !isScrollable;
      if (isAtTrueBottom || isCompleteNoScroll) {
        return imagePages.length - 1;
      }

      const viewableDensePageIndex = getActiveDensePageIndex({
        viewableItems: viewableItemsRef.current,
        imagePages,
        pageItemIndexes,
        itemOffsets: getCurrentItemOffsets(),
        scrollOffset: scrollOffsetRef.current,
        fallbackPageListOffset: pageListOffset,
      });
      if (viewableDensePageIndex !== null) {
        return viewableDensePageIndex;
      }

      if (options.allowCurrentFallback !== true) {
        return null;
      }

      const currentDensePageIndex = currentDensePageIndexRef.current;
      return currentDensePageIndex >= 0 &&
        currentDensePageIndex < imagePages.length
        ? currentDensePageIndex
        : initialDensePageIndex;
    },
    [
      getCurrentItemOffsets,
      imagePages,
      initialDensePageIndex,
      pageItemIndexes,
      pageListOffset,
    ],
  );

  const publishCurrentPage = useCallback(
    (options: { forcePublish?: boolean } = {}) => {
      const densePageIndex = getCurrentDensePageIndex({
        allowCurrentFallback: options.forcePublish === true,
      });
      if (densePageIndex === null) {
        return false;
      }
      return publishDensePageIndex(densePageIndex, options);
    },
    [getCurrentDensePageIndex, publishDensePageIndex],
  );

  const jumpToPage = useCallback(
    (pageIndex: number, options?: { animated?: boolean }) => {
      if (!Number.isFinite(pageIndex) || pageIndex < 0) {
        return;
      }

      const targetSourceId = sourceId || readingSections[0]?.sourceId || "";
      const sourcePageIndexes = imagePages
        .map((page, denseIndex) => ({ page, denseIndex }))
        .filter(({ page }) => page.sectionSourceId === targetSourceId)
        .map(({ denseIndex }) => denseIndex);
      if (
        sourcePageIndexes.length === 0 ||
        pageIndex >= sourcePageIndexes.length
      ) {
        return;
      }
      const sourceLocalPageIndex = clampDensePageIndex(
        pageIndex,
        sourcePageIndexes.length,
      );
      const nextPageIndex = sourcePageIndexes[sourceLocalPageIndex];
      const targetItemIndex = pageItemIndexes[nextPageIndex];
      if (typeof targetItemIndex !== "number" || targetItemIndex < 0) {
        return;
      }

      publishDensePageIndex(nextPageIndex);
      listRef.current?.scrollToIndex({
        index: targetItemIndex,
        animated: options?.animated ?? true,
      });
    },
    [
      imagePages,
      pageItemIndexes,
      publishDensePageIndex,
      readingSections,
      sourceId,
    ],
  );

  useImperativeHandle(
    ref,
    () => ({
      jumpToPage,
      publishCurrentAnchor: () => {
        publishCurrentPage({ forcePublish: true });
      },
    }),
    [jumpToPage, publishCurrentPage],
  );

  useEffect(() => {
    if (imagePages.length === 1) {
      publishDensePageIndex(0);
    }
  }, [imagePages, publishDensePageIndex]);

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems?: ViewablePageEntry[] }) => {
      viewableItemsRef.current = viewableItems || [];
      publishCurrentPage();
    },
    [publishCurrentPage],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: NativePageReadingItem; index: number }) => {
      if (item.kind === "article-header") {
        return (
          <View style={styles.header}>
            <View style={styles.headerMetaRow}>
              <Text style={styles.modeBadge}>Image pages</Text>
              <View style={styles.headerRule} />
            </View>
            <Text style={styles.title}>{item.title}</Text>
            {item.metaLine ? (
              <Text style={styles.metaLine}>{item.metaLine}</Text>
            ) : null}
          </View>
        );
      }

      if (item.kind === "empty") {
        return (
          <View style={styles.emptyState}>
            <Text style={styles.emptyText}>No image pages available.</Text>
          </View>
        );
      }

      if (item.kind === "continuation") {
        const isLoadingNextSection = continuationStatus === "loading";
        const didFailNextSection = continuationStatus === "error";
        const nextSectionAccessibilityLabel = isLoadingNextSection
          ? `Opening next section: ${nextSection?.title || ""}`
          : didFailNextSection
            ? `Could not open next section: ${nextSection?.title || ""}. Swipe up or double tap to retry.`
            : `Continue to next section: ${nextSection?.title || ""}. Swipe up at the end or double tap.`;
        return (
          <View style={styles.continuation} testID="page-reading-continuation">
            {previousSection ? (
              <Pressable
                accessibilityLabel={`Previous section: ${previousSection.title}`}
                accessibilityRole="button"
                onPress={() => {
                  void onNavigateToSection?.(previousSection.sourceId);
                }}
                style={styles.continuationButton}
              >
                <Text style={styles.continuationEyebrow}>Previous section</Text>
                <Text style={styles.continuationTitle}>
                  {previousSection.title}
                </Text>
              </Pressable>
            ) : null}
            {nextSection ? (
              <Pressable
                accessibilityHint="Swipe up once more at the end of the page, or double tap, to open the next section."
                accessibilityLabel={nextSectionAccessibilityLabel}
                accessibilityRole="button"
                accessibilityState={{
                  busy: isLoadingNextSection,
                  disabled: isLoadingNextSection,
                }}
                disabled={isLoadingNextSection}
                onPress={() => {
                  void requestNextSection();
                }}
                testID="page-reading-next-section-trigger"
              >
                <Reanimated.View
                  style={[
                    styles.continuationTrigger,
                    continuationCardAnimatedStyle,
                  ]}
                  testID="page-reading-next-section-card"
                >
                  {isLoadingNextSection ? (
                    <View style={styles.continuationStatusRow}>
                      <ActivityIndicator
                        color={colorTokens.status.warning}
                        size="small"
                      />
                      <Text
                        accessibilityLiveRegion="polite"
                        style={[
                          styles.continuationEyebrow,
                          styles.continuationEyebrowPrimary,
                        ]}
                      >
                        Opening next section…
                      </Text>
                    </View>
                  ) : didFailNextSection ? (
                    <View style={styles.continuationStatusRow}>
                      <Text style={styles.continuationErrorIcon}>!</Text>
                      <Text
                        accessibilityLiveRegion="polite"
                        style={[
                          styles.continuationEyebrow,
                          styles.continuationEyebrowError,
                        ]}
                      >
                        Couldn’t open next section
                      </Text>
                    </View>
                  ) : (
                    <View style={styles.continuationStatusRow}>
                      <Reanimated.View
                        style={[
                          styles.continuationPullIcon,
                          continuationIconAnimatedStyle,
                        ]}
                      >
                        <Text style={styles.continuationPullIconText}>↑</Text>
                      </Reanimated.View>
                      <View style={styles.continuationPromptSlot}>
                        <Reanimated.Text
                          style={[
                            styles.continuationEyebrow,
                            styles.continuationEyebrowPrimary,
                            continuationIdlePromptAnimatedStyle,
                          ]}
                        >
                          Keep scrolling to continue
                        </Reanimated.Text>
                        <Reanimated.Text
                          style={[
                            styles.continuationEyebrow,
                            styles.continuationEyebrowPrimary,
                            styles.continuationReadyPrompt,
                            continuationReadyPromptAnimatedStyle,
                          ]}
                        >
                          Release to continue
                        </Reanimated.Text>
                      </View>
                    </View>
                  )}
                  <Text style={styles.continuationTitle}>
                    {nextSection.title}
                  </Text>
                  <View style={styles.continuationTrack}>
                    <Reanimated.View
                      style={[
                        styles.continuationFill,
                        continuationFillAnimatedStyle,
                      ]}
                    />
                  </View>
                </Reanimated.View>
              </Pressable>
            ) : null}
          </View>
        );
      }

      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId: item.sectionSourceId || sourceId,
        assetPath: item.imagePath,
        accessToken,
      });

      return (
        <View testID={`page-${item.pageIndex ?? index}`}>
          <NativeImageBlock
            node={item}
            imageUrl={imageUrl}
            fallbackAspectRatio={2 / 3}
            resolveMissingDimensions={false}
            onPressImage={onImagePress}
          />
        </View>
      );
    },
    [
      accessToken,
      baseUrl,
      continuationCardAnimatedStyle,
      continuationFillAnimatedStyle,
      continuationIconAnimatedStyle,
      continuationIdlePromptAnimatedStyle,
      continuationReadyPromptAnimatedStyle,
      continuationStatus,
      nextSection,
      onImagePress,
      onNavigateToSection,
      previousSection,
      requestNextSection,
      sourceId,
    ],
  );

  const handleScroll = useCallback(
    (event: {
      nativeEvent: {
        contentOffset: { y: number };
        layoutMeasurement?: { height: number };
        contentSize?: { height: number };
      };
    }) => {
      const offsetY = event.nativeEvent.contentOffset.y;
      scrollOffsetRef.current = offsetY;
      scrollOffsetValue.value = offsetY;
      const measuredViewportHeight =
        event.nativeEvent.layoutMeasurement?.height;
      if (
        typeof measuredViewportHeight === "number" &&
        Number.isFinite(measuredViewportHeight)
      ) {
        viewportHeightRef.current = measuredViewportHeight;
        viewportHeightValue.value = measuredViewportHeight;
      }
      const measuredContentHeight = event.nativeEvent.contentSize?.height;
      if (
        typeof measuredContentHeight === "number" &&
        Number.isFinite(measuredContentHeight)
      ) {
        contentHeightRef.current = measuredContentHeight;
        contentHeightValue.value = measuredContentHeight;
      }
      publishCurrentPage();
    },
    [
      contentHeightValue,
      publishCurrentPage,
      scrollOffsetValue,
      viewportHeightValue,
    ],
  );

  return (
    <View style={styles.container}>
      <GestureDetector gesture={continuationGesture}>
        <LegendList
          ref={listRef}
          data={data}
          keyExtractor={(item) => item.nodeId}
          renderItem={renderItem}
          initialScrollIndex={initialScrollIndex}
          recycleItems
          maintainVisibleContentPosition
          drawDistance={PAGE_READING_DRAW_DISTANCE}
          getItemType={getPageReadingItemType}
          getEstimatedItemSize={getEstimatedPageReadingItemSize}
          scrollEventThrottle={16}
          onScroll={handleScroll}
          onTouchCancel={resetPullProgress}
          onViewableItemsChanged={handleViewableItemsChanged}
          onContentSizeChange={(_width: number, height: number) => {
            if (typeof height === "number" && Number.isFinite(height)) {
              contentHeightRef.current = height;
              contentHeightValue.value = height;
            }
            publishCurrentPage();
          }}
          onLayout={(event: {
            nativeEvent: { layout?: { height?: number } };
          }) => {
            const height = event.nativeEvent.layout?.height;
            if (typeof height === "number" && Number.isFinite(height)) {
              viewportHeightRef.current = height;
              viewportHeightValue.value = height;
            }
            publishCurrentPage();
          }}
          contentContainerStyle={styles.contentContainer}
        />
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    paddingBottom: 72,
  },
  continuation: {
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  continuationButton: {
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.9),
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.14),
    borderCurve: "continuous",
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  continuationTrigger: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.35),
    borderCurve: "continuous",
    borderRadius: 20,
    borderStyle: "dashed",
    borderWidth: 1,
    minHeight: 112,
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  continuationEyebrow: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  continuationEyebrowPrimary: {
    color: colorTokens.status.warning,
  },
  continuationEyebrowError: {
    color: colorTokens.status.error,
  },
  continuationErrorIcon: {
    color: colorTokens.status.error,
    fontSize: 16,
    fontWeight: "800",
    lineHeight: 20,
    textAlign: "center",
    width: 24,
  },
  continuationStatusRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    minHeight: 28,
  },
  continuationPullIcon: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.14),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.28),
    borderCurve: "continuous",
    borderRadius: 12,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  continuationPullIconText: {
    color: colorTokens.status.warning,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 18,
  },
  continuationPromptSlot: {
    height: 16,
    justifyContent: "center",
    minWidth: 208,
    position: "relative",
  },
  continuationReadyPrompt: {
    left: 0,
    position: "absolute",
    right: 0,
    textAlign: "center",
  },
  continuationTitle: {
    color: colorTokens.text.primary,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    marginTop: 2,
  },
  continuationTrack: {
    alignSelf: "stretch",
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.88),
    borderCurve: "continuous",
    borderRadius: 999,
    height: 4,
    marginTop: 12,
    overflow: "hidden",
  },
  continuationFill: {
    alignSelf: "stretch",
    backgroundColor: colorTokens.status.warning,
    borderCurve: "continuous",
    borderRadius: 999,
    height: "100%",
    transformOrigin: "left center",
    width: "100%",
  },
  emptyState: {
    alignItems: "center",
    borderColor: colorTokens.border.default,
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginHorizontal: 20,
    marginTop: 18,
    paddingHorizontal: 18,
    paddingVertical: 48,
  },
  emptyText: {
    color: colorTokens.text.muted,
    fontSize: 14,
    lineHeight: 20,
  },
  header: {
    paddingBottom: 20,
    paddingHorizontal: 20,
    paddingTop: 18,
  },
  headerMetaRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    marginBottom: 12,
  },
  headerRule: {
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.25),
    flex: 1,
    height: 1,
  },
  metaLine: {
    borderTopColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.12),
    borderTopWidth: 1,
    color: colorTokens.text.muted,
    fontFamily: "monospace",
    fontSize: 11,
    letterSpacing: 0.8,
    lineHeight: 18,
    marginTop: 12,
    paddingTop: 10,
    textTransform: "uppercase",
  },
  modeBadge: {
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.12),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.28),
    borderRadius: 4,
    borderWidth: 1,
    color: colorTokens.status.warning,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
    paddingHorizontal: 8,
    paddingVertical: 2,
    textTransform: "uppercase",
  },
  title: {
    color: colorTokens.text.primary,
    fontFamily: "Merriweather",
    fontSize: 24,
    fontWeight: "700",
    letterSpacing: -0.35,
    lineHeight: 30,
  },
});
