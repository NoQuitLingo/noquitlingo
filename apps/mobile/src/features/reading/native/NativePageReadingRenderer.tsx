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
import { FlashList } from "@shopify/flash-list";

import { buildReadingAssetUrl } from "../readingAssetUrl";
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

type NativePageReadingItem =
  | NativeArticleHeaderNode
  | NativeImageNode
  | ContinuationNode
  | EmptyPageNode;

type ViewablePageEntry = {
  index?: number | null;
  item?: NativePageReadingItem;
};

interface NativePageReadingRendererProps {
  nodes: NativeReadingNode[];
  initialPageIndex?: number | null;
  sourceId?: string;
  baseUrl?: string;
  accessToken?: string;
  previousSection?: PageReadingSectionLink | null;
  nextSection?: PageReadingSectionLink | null;
  onNavigateToSection?: (sourceId: string) => void;
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisiblePageChange?: (pageIndex: number) => void;
}

export interface NativePageReadingRendererHandle {
  jumpToPage: (pageIndex: number, options?: { animated?: boolean }) => void;
}

const EMPTY_PAGE_NODE: EmptyPageNode = { kind: "empty", nodeId: "empty-pages" };
const CONTINUATION_NODE: ContinuationNode = {
  kind: "continuation",
  nodeId: "page-continuation",
};
const VIEWPORT_TOP_ANCHOR_OFFSET = 32;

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
  itemOffsets,
  scrollOffset,
  fallbackPageListOffset,
}: {
  viewableItems?: ViewablePageEntry[];
  imagePages: NativeImageNode[];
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

    const denseIndex = imagePages.findIndex((page) => page.nodeId === item.nodeId);
    if (denseIndex < 0) {
      return;
    }

    if (fallbackDenseIndex === null) {
      fallbackDenseIndex = denseIndex;
    }

    const itemIndex =
      typeof entry.index === "number"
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
  const lastVisiblePageRef = useRef<number | null>(null);
  const itemOffsetsRef = useRef<Map<number, number>>(new Map());
  const scrollOffsetRef = useRef(0);
  const imagePages = useMemo(
    () =>
      nodes.filter(
        (node): node is NativeImageNode =>
          node.kind === "image" && Boolean(node.imagePath),
      ),
    [nodes],
  );
  const [currentDensePageIndex, setCurrentDensePageIndex] = useState(() =>
    getInitialDensePageIndex(initialPageIndex, imagePages.length),
  );

  const data = useMemo<NativePageReadingItem[]>(() => {
    const header = nodes.find(
      (node): node is NativeArticleHeaderNode => node.kind === "article-header",
    );
    const hasContinuation = imagePages.length > 0 && (previousSection || nextSection);
    return [
      header,
      ...(imagePages.length > 0 ? imagePages : [EMPTY_PAGE_NODE]),
      ...(hasContinuation ? [CONTINUATION_NODE] : []),
    ].filter(Boolean) as NativePageReadingItem[];
  }, [imagePages, nextSection, nodes, previousSection]);

  const pageListOffset = data[0]?.kind === "article-header" ? 1 : 0;
  const initialDensePageIndex = getInitialDensePageIndex(
    initialPageIndex,
    imagePages.length,
  );
  const initialScrollIndex =
    imagePages.length > 0 &&
    typeof initialPageIndex === "number" &&
    Number.isFinite(initialPageIndex) &&
    initialPageIndex >= 0 &&
    initialPageIndex < imagePages.length
      ? pageListOffset + initialDensePageIndex
      : undefined;

  useEffect(() => {
    setCurrentDensePageIndex(initialDensePageIndex);
  }, [initialDensePageIndex]);

  useEffect(() => {
    const adjacentDenseIndexes = [
      currentDensePageIndex - 1,
      currentDensePageIndex + 1,
    ].filter((pageIndex) => pageIndex >= 0 && pageIndex < imagePages.length);

    adjacentDenseIndexes.forEach((pageIndex) => {
      const imagePath = imagePages[pageIndex]?.imagePath;
      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId,
        assetPath: imagePath,
        accessToken,
      });
      if (imageUrl) {
        Image.prefetch?.(imageUrl);
      }
    });
  }, [accessToken, baseUrl, currentDensePageIndex, imagePages, sourceId]);

  const publishDensePageIndex = useCallback(
    (densePageIndex: number) => {
      setCurrentDensePageIndex(densePageIndex);
      if (densePageIndex === lastVisiblePageRef.current) {
        return;
      }
      lastVisiblePageRef.current = densePageIndex;
      onVisiblePageChange?.(densePageIndex);
    },
    [onVisiblePageChange],
  );

  const jumpToPage = useCallback(
    (pageIndex: number, options?: { animated?: boolean }) => {
      if (
        !Number.isFinite(pageIndex) ||
        pageIndex < 0 ||
        pageIndex >= imagePages.length
      ) {
        return;
      }

      const nextPageIndex = clampDensePageIndex(pageIndex, imagePages.length);
      publishDensePageIndex(nextPageIndex);
      listRef.current?.scrollToIndex({
        index: pageListOffset + nextPageIndex,
        animated: options?.animated ?? true,
        viewPosition: 0,
      });
    },
    [imagePages.length, pageListOffset, publishDensePageIndex],
  );

  useImperativeHandle(ref, () => ({ jumpToPage }), [jumpToPage]);

  const handleViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems?: ViewablePageEntry[] }) => {
      const densePageIndex = getActiveDensePageIndex({
        viewableItems,
        imagePages,
        itemOffsets: itemOffsetsRef.current,
        scrollOffset: scrollOffsetRef.current,
        fallbackPageListOffset: pageListOffset,
      });
      if (densePageIndex === null) {
        return;
      }
      if (
        densePageIndex < 0 ||
        densePageIndex === lastVisiblePageRef.current
      ) {
        return;
      }

      publishDensePageIndex(densePageIndex);
    },
    [imagePages, pageListOffset, publishDensePageIndex],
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
        return (
          <View style={styles.continuation} testID="page-reading-continuation">
            {previousSection ? (
              <Pressable
                accessibilityLabel={`Previous section: ${previousSection.title}`}
                accessibilityRole="button"
                onPress={() => onNavigateToSection?.(previousSection.sourceId)}
                style={styles.continuationButton}
              >
                <Text style={styles.continuationEyebrow}>Previous section</Text>
                <Text style={styles.continuationTitle}>{previousSection.title}</Text>
              </Pressable>
            ) : null}
            {nextSection ? (
              <Pressable
                accessibilityLabel={`Continue to next section: ${nextSection.title}`}
                accessibilityRole="button"
                onPress={() => onNavigateToSection?.(nextSection.sourceId)}
                style={[styles.continuationButton, styles.continuationButtonPrimary]}
              >
                <Text style={[styles.continuationEyebrow, styles.continuationEyebrowPrimary]}>
                  Continue to next section
                </Text>
                <Text style={styles.continuationTitle}>{nextSection.title}</Text>
              </Pressable>
            ) : null}
          </View>
        );
      }

      const imageUrl = buildReadingAssetUrl({
        baseUrl,
        sourceId,
        assetPath: item.imagePath,
        accessToken,
      });

      return (
        <View testID={`page-${item.pageIndex ?? index}`}>
          <NativeImageBlock
            node={item}
            imageUrl={imageUrl}
            fallbackAspectRatio={2 / 3}
            onPressImage={onImagePress}
          />
        </View>
      );
    },
    [
      accessToken,
      baseUrl,
      nextSection,
      onImagePress,
      onNavigateToSection,
      previousSection,
      sourceId,
    ],
  );

  const CellRendererComponent = useCallback((props: any) => {
    const flattenedStyle = StyleSheet.flatten(props.style) || {};
    const absoluteOffset =
      typeof flattenedStyle.top === "number"
        ? flattenedStyle.top
        : typeof flattenedStyle.left === "number"
          ? flattenedStyle.left
          : undefined;

    if (typeof props.index === "number" && typeof absoluteOffset === "number") {
      itemOffsetsRef.current.set(props.index, absoluteOffset);
    }

    return <View {...props} />;
  }, []);

  return (
    <View style={styles.container}>
      <FlashList
        ref={listRef}
        data={data}
        keyExtractor={(item) => item.nodeId}
        renderItem={renderItem}
        initialScrollIndex={initialScrollIndex}
        CellRendererComponent={CellRendererComponent}
        scrollEventThrottle={16}
        onScroll={(event: { nativeEvent: { contentOffset: { y: number } } }) => {
          scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
        }}
        onViewableItemsChanged={handleViewableItemsChanged}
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
    backgroundColor: "rgba(255, 255, 255, 0.9)",
    borderColor: "rgba(28, 28, 30, 0.14)",
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  continuationButtonPrimary: {
    backgroundColor: "rgba(181, 118, 20, 0.12)",
    borderColor: "rgba(181, 118, 20, 0.36)",
  },
  continuationEyebrow: {
    color: "#6b7280",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  continuationEyebrowPrimary: {
    color: "#b57614",
  },
  continuationTitle: {
    color: "#1b1f24",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
    marginTop: 5,
  },
  emptyState: {
    alignItems: "center",
    borderColor: "#dde1e7",
    borderRadius: 18,
    borderStyle: "dashed",
    borderWidth: 1,
    marginHorizontal: 20,
    marginTop: 18,
    paddingHorizontal: 18,
    paddingVertical: 48,
  },
  emptyText: {
    color: "#6b7280",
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
    backgroundColor: "rgba(181, 118, 20, 0.25)",
    flex: 1,
    height: 1,
  },
  metaLine: {
    borderTopColor: "rgba(28, 28, 30, 0.12)",
    borderTopWidth: 1,
    color: "#6b7280",
    fontFamily: "monospace",
    fontSize: 11,
    letterSpacing: 0.8,
    lineHeight: 18,
    marginTop: 12,
    paddingTop: 10,
    textTransform: "uppercase",
  },
  modeBadge: {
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
  },
  title: {
    color: "#1b1f24",
    fontFamily: "Merriweather",
    fontSize: 24,
    fontWeight: "700",
    letterSpacing: -0.35,
    lineHeight: 30,
  },
});
