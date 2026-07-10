import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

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
  nodeId: "page-continuation";
};

type PageReadingSectionLink = {
  title: string;
  sourceId: string;
};

export type NativePageReadingSection = {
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
  sections?: NativePageReadingSection[];
  initialPageIndex?: number | null;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  previousSection?: PageReadingSectionLink | null;
  nextSection?: PageReadingSectionLink | null;
  previousLoadedSection?: NativePageReadingSection | null;
  nextLoadedSection?: NativePageReadingSection | null;
  onNavigateToSection?: (sourceId: string) => void;
  onLoadPreviousSection?: () => void | Promise<void>;
  onLoadNextSection?: () => void | Promise<void>;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisiblePageChange?: (event: VisiblePageProgressEvent) => void;
}

export interface NativePageReadingRendererHandle {
  jumpToPage: (pageIndex: number, options?: { animated?: boolean }) => void;
  publishCurrentAnchor: () => void;
}

const EMPTY_PAGE_NODE: EmptyPageNode = { kind: "empty", nodeId: "empty-pages" };
const CONTINUATION_NODE: ContinuationNode = {
  kind: "continuation",
  nodeId: "page-continuation",
};
const NEXT_SECTION_SCROLL_TRIGGER_DISTANCE = 220;
const VIEWPORT_TOP_ANCHOR_OFFSET = 32;
const PAGE_READING_DRAW_DISTANCE = 1800;

const getPageReadingItemType = (item: NativePageReadingItem): string => item.kind;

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
    sections,
    initialPageIndex,
    sourceId,
    baseUrl = "",
    accessToken,
    previousSection,
    nextSection,
    previousLoadedSection,
    nextLoadedSection,
    onNavigateToSection,
    onLoadPreviousSection,
    onLoadNextSection,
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
  const isDraggingRef = useRef(false);
  const nextSectionTriggeredRef = useRef(false);
  const readingSections = useMemo<NativePageReadingSection[]>(
    () =>
      sections && sections.length > 0
        ? sections
        : [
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
    [nodes, sections, sourceId],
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
  const [nextSectionProgress, setNextSectionProgress] = useState(0);

  const data = useMemo<NativePageReadingItem[]>(() => {
    const sectionItems = readingSections.flatMap((section) => {
      const header = section.nodes.find(
        (node): node is NativeArticleHeaderNode => node.kind === "article-header",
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
    const hasContinuation = imagePages.length > 0 && (previousSection || nextSection);
    return [
      ...(sectionItems.length > 0 ? sectionItems : [EMPTY_PAGE_NODE]),
      ...(hasContinuation ? [CONTINUATION_NODE] : []),
    ].filter(Boolean) as NativePageReadingItem[];
  }, [imagePages, nextSection, previousSection, readingSections]);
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
  const continuationIndex = data.findIndex(
    (item) => item.kind === "continuation",
  );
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
    nextSectionTriggeredRef.current = false;
    setNextSectionProgress(0);
  }, [nextSectionSourceId, sourceId]);

  useEffect(() => {
    const adjacentDenseIndexes = [
      currentDensePageIndex - 1,
      currentDensePageIndex + 1,
    ].filter((pageIndex) => pageIndex >= 0 && pageIndex < imagePages.length);

    const preloadTargets = adjacentDenseIndexes
      .map((pageIndex) => imagePages[pageIndex])
      .filter((page): page is SectionImageNode => Boolean(page));

    const previousBoundary = previousLoadedSection?.nodes
      .filter(
        (node): node is NativeImageNode =>
          node.kind === "image" && Boolean(node.imagePath),
      )
      .at(-1);
    const nextBoundary = nextLoadedSection?.nodes.find(
      (node): node is NativeImageNode =>
        node.kind === "image" && Boolean(node.imagePath),
    );

    if (previousBoundary && previousLoadedSection) {
      preloadTargets.push({
        ...previousBoundary,
        sectionSourceId: previousLoadedSection.sourceId,
        sectionTitle: previousLoadedSection.title,
        sectionDenseIndex: 0,
        sectionPageCount: 1,
      });
    }
    if (nextBoundary && nextLoadedSection) {
      preloadTargets.push({
        ...nextBoundary,
        sectionSourceId: nextLoadedSection.sourceId,
        sectionTitle: nextLoadedSection.title,
        sectionDenseIndex: 0,
        sectionPageCount: 1,
      });
    }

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
    nextLoadedSection,
    previousLoadedSection,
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
        const progressWidth = `${Math.round(nextSectionProgress * 100)}%` as `${number}%`;
        const pullOffset = nextSectionProgress * -12;
        return (
          <View style={styles.continuation} testID="page-reading-continuation">
            {previousSection ? (
              <Pressable
                accessibilityLabel={`Previous section: ${previousSection.title}`}
                accessibilityRole="button"
                onPress={() => {
                  if (onLoadPreviousSection) {
                    void onLoadPreviousSection();
                    return;
                  }
                  onNavigateToSection?.(previousSection.sourceId);
                }}
                style={styles.continuationButton}
              >
                <Text style={styles.continuationEyebrow}>Previous section</Text>
                <Text style={styles.continuationTitle}>{previousSection.title}</Text>
              </Pressable>
            ) : null}
            {nextSection ? (
              <View
                accessibilityLabel={`Keep scrolling to continue: ${nextSection.title}`}
                style={[
                  styles.continuationTrigger,
                  { transform: [{ translateY: pullOffset }] },
                ]}
              >
                <Text style={[styles.continuationEyebrow, styles.continuationEyebrowPrimary]}>
                  Keep scrolling to continue
                </Text>
                <Text style={styles.continuationTitle}>{nextSection.title}</Text>
                <Text style={styles.continuationHint}>
                  Drag through this resistance zone to open the next section.
                </Text>
                <View style={styles.continuationTrack}>
                  <View style={[styles.continuationFill, { width: progressWidth }]} />
                </View>
              </View>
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
      nextSection,
      nextSectionProgress,
      onImagePress,
      onLoadPreviousSection,
      onNavigateToSection,
      previousSection,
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
      const measuredViewportHeight = event.nativeEvent.layoutMeasurement?.height;
      if (
        typeof measuredViewportHeight === "number" &&
        Number.isFinite(measuredViewportHeight)
      ) {
        viewportHeightRef.current = measuredViewportHeight;
      }
      const measuredContentHeight = event.nativeEvent.contentSize?.height;
      if (
        typeof measuredContentHeight === "number" &&
        Number.isFinite(measuredContentHeight)
      ) {
        contentHeightRef.current = measuredContentHeight;
      }
      publishCurrentPage();

      if (
        !nextSectionSourceId ||
        (!onLoadNextSection && !onNavigateToSection) ||
        continuationIndex < 0 ||
        !isDraggingRef.current
      ) {
        return;
      }

      const viewportHeight = event.nativeEvent.layoutMeasurement?.height;
      const continuationOffset = getItemOffset(continuationIndex);
      if (typeof viewportHeight !== "number" || typeof continuationOffset !== "number") {
        return;
      }

      const visibleDistance = offsetY + viewportHeight - continuationOffset;
      const rawProgress = Math.max(
        0,
        Math.min(1, visibleDistance / NEXT_SECTION_SCROLL_TRIGGER_DISTANCE),
      );
      const easedProgress = 1 - Math.pow(1 - rawProgress, 3);
      setNextSectionProgress(easedProgress);

      if (rawProgress >= 1 && !nextSectionTriggeredRef.current) {
        nextSectionTriggeredRef.current = true;
        if (onLoadNextSection) {
          void onLoadNextSection();
        } else {
          onNavigateToSection?.(nextSectionSourceId);
        }
      }
    },
    [
      continuationIndex,
      getItemOffset,
      nextSectionSourceId,
      onLoadNextSection,
      onNavigateToSection,
      publishCurrentPage,
    ],
  );

  return (
    <View style={styles.container}>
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
        refreshing={false}
        onRefresh={
          previousSection && onLoadPreviousSection
            ? () => {
                void onLoadPreviousSection();
              }
            : undefined
        }
        onScrollBeginDrag={() => {
          isDraggingRef.current = true;
        }}
        onScrollEndDrag={() => {
          isDraggingRef.current = false;
          setNextSectionProgress(0);
        }}
        onViewableItemsChanged={handleViewableItemsChanged}
        onContentSizeChange={(_width: number, height: number) => {
          if (typeof height === "number" && Number.isFinite(height)) {
            contentHeightRef.current = height;
          }
          publishCurrentPage();
        }}
        onLayout={(event: {
          nativeEvent: { layout?: { height?: number } };
        }) => {
          const height = event.nativeEvent.layout?.height;
          if (typeof height === "number" && Number.isFinite(height)) {
            viewportHeightRef.current = height;
          }
          publishCurrentPage();
        }}
        contentContainerStyle={styles.contentContainer}
      />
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
    paddingTop: 14,
  },
  continuationButton: {
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.9),
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.14),
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  continuationTrigger: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.35),
    borderRadius: 24,
    borderStyle: "dashed",
    borderWidth: 1,
    minHeight: 190,
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 26,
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
  continuationTitle: {
    color: colorTokens.text.primary,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    marginTop: 5,
  },
  continuationHint: {
    color: colorTokens.text.muted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 8,
    textAlign: "center",
  },
  continuationTrack: {
    alignSelf: "stretch",
    backgroundColor: rgbaToken(colorTokens.surface.raisedRgb, 0.88),
    borderRadius: 999,
    height: 6,
    marginTop: 18,
    overflow: "hidden",
  },
  continuationFill: {
    backgroundColor: colorTokens.status.warning,
    borderRadius: 999,
    height: "100%",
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
