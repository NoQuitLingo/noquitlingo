import { useI18n } from "@noquitlingo/i18n/react";
import { NativeFirstLineIndent } from "./NativeFirstLineIndent";
import { getNativeSourceTextStyle } from "./sourceTextLayout";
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
  Image,
  Pressable,
  StyleSheet,
  View,
  type NativeScrollEvent,
} from "react-native";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import { ReadingAnchor } from "../../../../modules/reading-end-anchor";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { ReadingWordWiseContext } from "@noquitlingo/shared";
import { isOriginalImageDeliveryCandidate } from "@noquitlingo/shared/client-cache";
import { useToolbarScrollsToTop } from "../../../lib/mobileWindowInsets";
import { buildReadingAssetUrl } from "../readingAssetUrl";
import { rgbaToken } from "../../../styles";
import { LegendList, type LegendListRef } from "./LegendListAdapter";
import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import { getNativeInlineSemanticStyle } from "./NativeSentence";
import { buildNativeInlineTextRuns } from "./inlineSemantics";
import { ReadingContinuationFooter } from "./ReadingContinuation";
import type {
  NativeArticleHeaderNode,
  NativeImageNode,
  NativeReadingNode,
} from "./types";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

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

type PageFlowNode = Exclude<
  NativeReadingNode,
  NativeImageNode | NativeArticleHeaderNode
>;

type SectionImageNode = NativeImageNode & {
  sectionSourceId: string;
  sectionTitle: string;
  sectionDenseIndex: number;
  sectionPageCount: number;
  flowNodes?: PageFlowNode[];
};

type SectionHeaderNode = NativeArticleHeaderNode & {
  sectionSourceId: string;
};

type NativePageReadingItem =
  SectionHeaderNode | SectionImageNode | ContinuationNode | EmptyPageNode;

type ViewablePageEntry = {
  index?: number | null;
  item?: NativePageReadingItem;
};

export interface VisiblePageProgressEvent {
  pageIndex: number;
  pageCount: number;
  sourceId: string;
}

export interface VisiblePageReadinessEvent extends VisiblePageProgressEvent {
  ready: boolean;
}

interface NativePageReadingRendererProps {
  nodes: NativeReadingNode[];
  initialPageIndex?: number | null;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  documentRevision?: string;
  imageDeliveryUrls?: unknown;
  previousSection?: PageReadingSectionLink | null;
  nextSection?: PageReadingSectionLink | null;
  onNavigateToSection?: (sourceId: string) => void | Promise<void>;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisiblePageChange?: (event: VisiblePageProgressEvent) => void;
  onVisiblePageReadyChange?: (event: VisiblePageReadinessEvent) => void;
  onUserScrollBegin?: () => void;
  onScrollPositionChange?: (
    offset: number,
    viewportHeight?: number,
    userDriven?: boolean,
  ) => void;
  contentTopInset?: number;
  contentBottomInset?: number;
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
const PAGE_READING_ESTIMATED_ITEM_SIZE = 620;

const getPageReadingItemType = (item: NativePageReadingItem): string =>
  item.kind;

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
    documentRevision,
    imageDeliveryUrls,
    previousSection,
    nextSection,
    onNavigateToSection,
    onImagePress,
    onVisiblePageChange,
    onVisiblePageReadyChange,
    onUserScrollBegin,
    onScrollPositionChange,
    contentTopInset = 0,
    contentBottomInset,
  },
  ref,
) {
  const { t } = useI18n();
  const { colors, themeId } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const scrollsToTop = useToolbarScrollsToTop();
  const listRef = useRef<LegendListRef>(null);
  const lastVisiblePageKeyRef = useRef<string | null>(null);
  const currentPageKeyRef = useRef<string | null>(null);
  const readyPageKeys = useRef(new Set<string>());
  const itemOffsetsRef = useRef<Map<number, number>>(new Map());
  const viewableItemsRef = useRef<ViewablePageEntry[]>([]);
  const scrollOffsetRef = useRef(0);
  const userScrollingRef = useRef(false);
  const holdPageRef = useRef(false);
  const [pinEnd, setPinEnd] = useState(false);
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
  const imagePages = useMemo<SectionImageNode[]>(
    () =>
      readingSections.flatMap((section) => {
        const sectionImages = section.nodes.filter(
          (node): node is NativeImageNode =>
            node.kind === "image" && Boolean(node.imagePath),
        );
        const flowNodes =
          sectionImages.length === 1 &&
          sectionImages[0].semanticRole === "fixed_layout_background"
            ? section.nodes.filter(
                (node): node is PageFlowNode =>
                  node.kind !== "image" && node.kind !== "article-header",
              )
            : undefined;
        return sectionImages.map((node, sectionDenseIndex) => ({
          ...node,
          nodeId: `${section.sourceId}:${node.nodeId}`,
          sectionSourceId: section.sourceId,
          sectionTitle: section.title,
          sectionDenseIndex,
          sectionPageCount: sectionImages.length,
          flowNodes,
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
    const offset = listRef.current?.getState().positionAtIndex(itemIndex);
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
    holdPageRef.current = false;
    setPinEnd(false);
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
          scheduleOnRN(requestNextSection);
          return;
        }
        pullProgress.value = withTiming(0, {
          duration: NEXT_SECTION_PULL_RESET_DURATION,
        });
      })
      // JS responder cancellation does not end the simultaneous native pan.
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
        documentRevision,
        imageDeliveryUrls,
      });
      // Managed originals are no-store: native prefetch would consume JSON and
      // a detached shared prefetch could not retain these display-only bytes.
      if (imageUrl && !isOriginalImageDeliveryCandidate(imageUrl)) {
        Image.prefetch?.(imageUrl);
      }
    });
  }, [
    accessToken,
    baseUrl,
    currentDensePageIndex,
    imagePages,
    sourceId,
    documentRevision,
    imageDeliveryUrls,
  ]);

  const handlePageImageReady = useCallback(
    (page: SectionImageNode, ready: boolean) => {
      const key = `${page.sectionSourceId}:${page.sectionDenseIndex}`;
      if (ready) readyPageKeys.current.add(key);
      else readyPageKeys.current.delete(key);
      // Adjacent/preloaded images are not evidence that the visible page rendered.
      if (key !== lastVisiblePageKeyRef.current) return;
      onVisiblePageReadyChange?.({
        pageIndex: page.sectionDenseIndex,
        pageCount: page.sectionPageCount,
        sourceId: page.sectionSourceId,
        ready,
      });
    },
    [onVisiblePageReadyChange],
  );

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
      onVisiblePageReadyChange?.({
        pageIndex: page.sectionDenseIndex,
        pageCount: page.sectionPageCount,
        sourceId: page.sectionSourceId,
        ready: readyPageKeys.current.has(pageKey),
      });
      onVisiblePageChange?.({
        pageIndex: page.sectionDenseIndex,
        pageCount: page.sectionPageCount,
        sourceId: page.sectionSourceId,
      });
      return true;
    },
    [imagePages, onVisiblePageChange, onVisiblePageReadyChange],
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
      // Viewport, extent and viewability land in separate commits. After a
      // drag, a passive clamp is not a new page (especially not completion).
      // Back/background must flush the last user position, not a mixed frame.
      if (holdPageRef.current) {
        return (
          options.forcePublish === true &&
          publishDensePageIndex(currentDensePageIndexRef.current, options)
        );
      }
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

      setPinEnd(false);
      holdPageRef.current = Boolean(ReadingAnchor);
      userScrollingRef.current = false;
      publishDensePageIndex(nextPageIndex);
      void listRef.current?.scrollToIndex({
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
          <View style={themedStyles.header}>
            <View style={themedStyles.headerMetaRow}>
              <Text style={themedStyles.modeBadge}>
                {t("reading:imagePages")}
              </Text>
              <View style={themedStyles.headerRule} />
            </View>
            <Text
              style={[
                themedStyles.title,
                getNativeSourceTextStyle(item.textAlign),
              ]}
            >
              <NativeFirstLineIndent
                em={item.firstLineIndentEm}
                fontSize={32}
                inline
              />
              {item.title}
            </Text>
            {item.metaLine ? (
              <Text style={themedStyles.metaLine}>{item.metaLine}</Text>
            ) : null}
          </View>
        );
      }

      if (item.kind === "empty") {
        return (
          <View style={themedStyles.emptyState}>
            <Text style={themedStyles.emptyText}>
              {t("reading:pageReader.empty")}
            </Text>
          </View>
        );
      }

      if (item.kind === "continuation") {
        return (
          <View
            style={themedStyles.continuation}
            testID="page-reading-continuation-group"
          >
            {previousSection ? (
              <Pressable
                accessibilityLabel={t("reading:pageReader.previousA11y", {
                  title: previousSection.title,
                })}
                accessibilityRole="button"
                onPress={() => {
                  void onNavigateToSection?.(previousSection.sourceId);
                }}
                style={themedStyles.continuationButton}
              >
                <Text style={themedStyles.continuationEyebrow}>
                  {t("reading:pageReader.previousSection")}
                </Text>
                <Text style={themedStyles.continuationTitle}>
                  {previousSection.title}
                </Text>
              </Pressable>
            ) : null}
            {nextSection ? (
              <ReadingContinuationFooter
                containerStyle={themedStyles.nextContinuation}
                nextSection={nextSection}
                pullProgress={pullProgress}
                requestNextSection={requestNextSection}
                status={continuationStatus}
                testIDPrefix="page-reading"
              />
            ) : null}
          </View>
        );
      }

      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId: item.sectionSourceId || sourceId,
        assetPath: item.imagePath,
        accessToken,
        documentRevision,
        imageDeliveryUrls,
      });

      return (
        <View testID={`page-${item.pageIndex ?? index}`}>
          <NativeImageBlock
            node={item}
            imageUrl={imageUrl}
            fallbackAspectRatio={2 / 3}
            presentation="page"
            resolveMissingDimensions={false}
            onPressImage={onImagePress}
            onReadyChange={(ready) => handlePageImageReady(item, ready)}
          />
          {Boolean(item.flowNodes?.length) && (
            <ReadingWordWiseContext.Provider value={null}>
              <View style={{ paddingVertical: 8 }} testID="page-reading-flow">
                {item.flowNodes?.map((node) => {
                  if (node.kind === "paragraph") {
                    return (
                      <NativeParagraphBlock
                        key={node.nodeId}
                        node={node}
                        lightweight
                        showHighlights={false}
                        interactiveLookupScope="highlighted"
                      />
                    );
                  }
                  if (node.kind === "horizontal-rule") {
                    return (
                      <View
                        key={node.nodeId}
                        style={{
                          height: StyleSheet.hairlineWidth,
                          backgroundColor: colors.border.default,
                          marginHorizontal: 20,
                          marginVertical: 16,
                        }}
                      />
                    );
                  }
                  const nonSentence = node.kind === "non-sentence";
                  const preformatted =
                    nonSentence &&
                    (node.whiteSpace === "pre" ||
                      node.semanticRole === "preformatted");
                  const quote =
                    nonSentence && node.semanticRole === "blockquote";
                  // Source overlay text remains readable flow after its image;
                  // no guessed absolute positioning, learning or new PAGE item.
                  return (
                    <View
                      key={node.nodeId}
                      style={{
                        marginHorizontal: 20,
                        marginVertical: 8,
                        borderLeftWidth: quote ? 2 : 0,
                        borderLeftColor: colors.border.default,
                        paddingHorizontal: preformatted ? 12 : 0,
                        paddingStart: quote ? 12 : preformatted ? 12 : 0,
                        paddingVertical: preformatted ? 10 : 0,
                      }}
                    >
                      <Text
                        style={{
                          color:
                            node.kind === "subtitle"
                              ? colors.text.secondary
                              : colors.text.primary,
                          fontFamily: preformatted
                            ? "monospace"
                            : "Merriweather",
                          fontSize: preformatted
                            ? 14
                            : node.kind === "heading"
                              ? 26
                              : 18,
                          lineHeight: preformatted ? 22 : 34,
                          fontWeight: node.kind === "heading" ? "700" : "400",
                          fontStyle:
                            node.kind === "subtitle" ? "italic" : "normal",
                          writingDirection: "ltr",
                          ...getNativeSourceTextStyle(node.textAlign),
                        }}
                      >
                        <NativeFirstLineIndent
                          em={node.firstLineIndentEm}
                          fontSize={
                            preformatted
                              ? 14
                              : node.kind === "heading"
                                ? 26
                                : 18
                          }
                          inline
                        />
                        {buildNativeInlineTextRuns(
                          node.text,
                          node.inlineSpans,
                          node.nodeId,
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
                })}
              </View>
            </ReadingWordWiseContext.Provider>
          )}
        </View>
      );
    },
    [
      accessToken,
      documentRevision,
      imageDeliveryUrls,
      baseUrl,
      colors,
      continuationStatus,
      nextSection,
      handlePageImageReady,
      onImagePress,
      onNavigateToSection,
      previousSection,
      pullProgress,
      requestNextSection,
      sourceId,
      t,
      themedStyles,
      themeId,
    ],
  );

  const finishScroll = (event: { nativeEvent: NativeScrollEvent }) => {
    if (!userScrollingRef.current) return;
    const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
    userScrollingRef.current = false;
    scrollOffsetRef.current = contentOffset.y;
    viewportHeightRef.current = layoutMeasurement.height;
    contentHeightRef.current = contentSize.height;
    publishCurrentPage();
    if (!ReadingAnchor) return;
    holdPageRef.current = true;
    setPinEnd(
      contentSize.height > layoutMeasurement.height + 1 &&
        contentOffset.y + layoutMeasurement.height >= contentSize.height - 2,
    );
  };

  const handleScroll = useCallback(
    (event: {
      nativeEvent: {
        contentOffset: { y: number };
        layoutMeasurement?: { height: number };
        contentSize?: { height: number };
      };
    }) => {
      const offsetY = event.nativeEvent.contentOffset.y;
      onScrollPositionChange?.(
        offsetY,
        event.nativeEvent.layoutMeasurement?.height,
        userScrollingRef.current,
      );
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
      onScrollPositionChange,
      publishCurrentPage,
      scrollOffsetValue,
      viewportHeightValue,
    ],
  );

  return (
    <View style={themedStyles.container}>
      <GestureDetector gesture={continuationGesture}>
        <LegendList
          ref={listRef}
          data={data}
          keyExtractor={(item) => item.nodeId}
          renderItem={renderItem}
          initialScrollIndex={initialScrollIndex}
          recycleItems
          maintainVisibleContentPosition={!pinEnd}
          ListFooterComponent={
            pinEnd && ReadingAnchor ? (
              <ReadingAnchor
                pointerEvents="none"
                style={{ position: "absolute", width: 1, height: 1 }}
              />
            ) : null
          }
          drawDistance={PAGE_READING_DRAW_DISTANCE}
          estimatedItemSize={PAGE_READING_ESTIMATED_ITEM_SIZE}
          getItemType={getPageReadingItemType}
          scrollsToTop={scrollsToTop}
          scrollEventThrottle={16}
          onScroll={handleScroll}
          onScrollToTop={() => {
            setPinEnd(false);
            holdPageRef.current = false;
            onUserScrollBegin?.();
            publishDensePageIndex(0);
          }}
          onScrollBeginDrag={() => {
            setPinEnd(false);
            holdPageRef.current = false;
            userScrollingRef.current = true;
            onUserScrollBegin?.();
          }}
          onScrollEndDrag={finishScroll}
          onMomentumScrollBegin={() => {
            setPinEnd(false);
            holdPageRef.current = false;
            userScrollingRef.current = true;
          }}
          onMomentumScrollEnd={finishScroll}
          onViewableItemsChanged={handleViewableItemsChanged}
          onContentSizeChange={(_width: number, height: number) => {
            if (typeof height === "number" && Number.isFinite(height)) {
              contentHeightRef.current = height;
              contentHeightValue.value = height;
            }
            if (!userScrollingRef.current) publishCurrentPage();
          }}
          onLayout={(event: {
            nativeEvent: { layout?: { height?: number } };
          }) => {
            const height = event.nativeEvent.layout?.height;
            if (typeof height === "number" && Number.isFinite(height)) {
              viewportHeightRef.current = height;
              viewportHeightValue.value = height;
            }
            if (!userScrollingRef.current) publishCurrentPage();
          }}
          contentContainerStyle={[
            themedStyles.contentContainer,
            imagePages.length > 0 && nextSection
              ? themedStyles.continuationContentContainer
              : null,
            { paddingTop: contentTopInset },
            contentBottomInset != null && { paddingBottom: contentBottomInset },
          ]}
        />
      </GestureDetector>
    </View>
  );
});

const styles = createThemedStyles(({ colors }) => ({
  container: {
    flex: 1,
  },
  contentContainer: {
    paddingBottom: 72,
  },
  continuationContentContainer: {
    paddingBottom: 24,
  },
  continuation: {
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  continuationButton: {
    backgroundColor: rgbaToken(colors.surface.raisedRgb, 0.9),
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.14),
    borderCurve: "continuous",
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  continuationEyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  continuationTitle: {
    color: colors.text.primary,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    writingDirection: "ltr",
    marginTop: 2,
  },
  nextContinuation: {
    paddingHorizontal: 0,
    paddingTop: 0,
  },
  emptyState: {
    alignItems: "center",
    borderColor: colors.border.default,
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginHorizontal: 20,
    marginTop: 18,
    paddingHorizontal: 18,
    paddingVertical: 48,
  },
  emptyText: {
    color: colors.text.muted,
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
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.25),
    flex: 1,
    height: 1,
  },
  metaLine: {
    borderTopColor: rgbaToken(colors.action.primaryBgRgb, 0.12),
    borderTopWidth: 1,
    color: colors.text.muted,
    fontFamily: "monospace",
    fontSize: 11,
    letterSpacing: 0.8,
    lineHeight: 18,
    marginTop: 12,
    paddingTop: 10,
    textTransform: "uppercase",
  },
  modeBadge: {
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.12),
    borderColor: rgbaToken(colors.status.warningRgb, 0.28),
    borderRadius: 4,
    borderWidth: 1,
    color: colors.text.primary,
    maxWidth: "100%",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.2,
    paddingHorizontal: 8,
    paddingVertical: 2,
    textTransform: "uppercase",
  },
  title: {
    color: colors.text.primary,
    fontFamily: "Merriweather",
    fontSize: 24,
    fontWeight: "700",
    letterSpacing: -0.35,
    lineHeight: 30,
    writingDirection: "ltr",
  },
}));
