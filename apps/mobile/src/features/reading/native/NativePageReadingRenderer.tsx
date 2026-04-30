import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import { StyleSheet, Text, View } from "react-native";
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

type NativePageReadingItem =
  | NativeArticleHeaderNode
  | NativeImageNode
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
  onImagePress?: (imageUrl: string, alt?: string, caption?: string) => void;
  onVisiblePageChange?: (pageIndex: number) => void;
}

export interface NativePageReadingRendererHandle {
  jumpToPage: (pageIndex: number, options?: { animated?: boolean }) => void;
}

const EMPTY_PAGE_NODE: EmptyPageNode = { kind: "empty", nodeId: "empty-pages" };
const VIEWPORT_TOP_ANCHOR_OFFSET = 32;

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

  const data = useMemo<NativePageReadingItem[]>(() => {
    const header = nodes.find(
      (node): node is NativeArticleHeaderNode => node.kind === "article-header",
    );
    return [header, ...(imagePages.length > 0 ? imagePages : [EMPTY_PAGE_NODE])].filter(
      Boolean,
    ) as NativePageReadingItem[];
  }, [imagePages, nodes]);

  const pageListOffset = data[0]?.kind === "article-header" ? 1 : 0;
  const initialScrollIndex =
    typeof initialPageIndex === "number" &&
    Number.isFinite(initialPageIndex) &&
    initialPageIndex >= 0 &&
    initialPageIndex < imagePages.length
      ? pageListOffset + Math.floor(initialPageIndex)
      : undefined;

  const jumpToPage = useCallback(
    (pageIndex: number, options?: { animated?: boolean }) => {
      if (
        !Number.isFinite(pageIndex) ||
        pageIndex < 0 ||
        pageIndex >= imagePages.length
      ) {
        return;
      }

      listRef.current?.scrollToIndex({
        index: pageListOffset + Math.floor(pageIndex),
        animated: options?.animated ?? true,
        viewPosition: 0,
      });
    },
    [imagePages.length, pageListOffset],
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

      lastVisiblePageRef.current = densePageIndex;
      onVisiblePageChange?.(densePageIndex);
    },
    [imagePages, onVisiblePageChange, pageListOffset],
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
    [accessToken, baseUrl, onImagePress, sourceId],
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
  );
});

const styles = StyleSheet.create({
  contentContainer: {
    paddingBottom: 72,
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
    paddingBottom: 30,
    paddingHorizontal: 24,
    paddingTop: 40,
  },
  headerMetaRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    marginBottom: 20,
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
    marginTop: 18,
    paddingTop: 14,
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
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.6,
    lineHeight: 38,
  },
});
