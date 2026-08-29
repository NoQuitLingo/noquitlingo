import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@lumoralingo/shared";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";

export type ReadingTocItemAction =
  | { type: "current"; sourceId: string }
  | { type: "navigate"; sourceId: string };

export type ReadingTocProgress = {
  status?: "not_started" | "in_progress" | "completed" | null;
  progressPercent?: number | null;
};

interface ReadingTocSheetProps {
  visible: boolean;
  toc: EpubTocItem[];
  currentSourceId: string;
  tocProgressBySourceId?: Record<string, ReadingTocProgress>;
  isLoadingMore?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  onClose: () => void;
  onSelectSourceId: (
    sourceId: string,
    actionType: ReadingTocItemAction["type"],
  ) => void;
}

// Keep a little context above the current chapter when auto-scrolling.
const AUTO_SCROLL_TOP_OFFSET = 96;

function scheduleFrame(callback: FrameRequestCallback): () => void {
  if (typeof requestAnimationFrame === "function") {
    const frame = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(frame);
  }

  const timeout = setTimeout(() => callback(Date.now()), 0);
  return () => clearTimeout(timeout);
}

function getTocProgressLabel(progress?: ReadingTocProgress | null) {
  if (!progress) return null;
  if (progress.status === "completed") return "Done";
  const percent = Math.round(Number(progress.progressPercent) || 0);
  if (progress.status === "in_progress" || percent > 0) {
    return `${Math.max(1, Math.min(99, percent))}%`;
  }
  return null;
}

export function resolveReadingTocItemAction(
  item: EpubTocItem,
  currentSourceId: string,
): ReadingTocItemAction | null {
  if (!item.source_id) {
    return null;
  }
  return item.source_id === currentSourceId
    ? { type: "current", sourceId: item.source_id }
    : { type: "navigate", sourceId: item.source_id };
}

export function ReadingTocSheet({
  visible,
  toc,
  currentSourceId,
  tocProgressBySourceId = {},
  isLoadingMore = false,
  hasMore = false,
  onLoadMore,
  onClose,
  onSelectSourceId,
}: ReadingTocSheetProps) {
  const insets = useSafeAreaInsets();
  const flatItems = useMemo(() => flattenEpubToc(toc), [toc]);
  const activeItem = useMemo(
    () => findActiveEpubTocItem(toc, currentSourceId),
    [currentSourceId, toc],
  );
  const navigableCount = useMemo(() => countNavigableEpubTocItems(toc), [toc]);
  const activeFlatIndex = useMemo(
    () => flatItems.findIndex(({ item }) => item.id === activeItem?.id),
    [activeItem?.id, flatItems],
  );
  const listRef = useRef<FlatList<(typeof flatItems)[number]>>(null);

  useEffect(() => {
    if (!visible || activeFlatIndex <= 0) return;
    return scheduleFrame(() => {
      listRef.current?.scrollToIndex({
        index: activeFlatIndex,
        viewOffset: AUTO_SCROLL_TOP_OFFSET,
        animated: false,
      });
    });
  }, [activeFlatIndex, flatItems.length, visible]);

  const renderTocItem = useCallback(
    ({ item: { item, depth } }: { item: (typeof flatItems)[number] }) => {
      const action = resolveReadingTocItemAction(item, currentSourceId);
      const isCurrent = activeItem?.id === item.id;
      const progressLabel = item.source_id
        ? getTocProgressLabel(tocProgressBySourceId[item.source_id])
        : null;
      return (
        <Pressable
          testID={`toc-press-${item.id}`}
          disabled={!action}
          onPress={() => {
            if (action) {
              onSelectSourceId(action.sourceId, action.type);
            }
          }}
        >
          <View
            testID={`toc-row-${item.id}`}
            style={[
              styles.row,
              { paddingLeft: 14 + depth * 18 },
              isCurrent ? styles.currentRow : null,
              !action ? styles.disabledRow : null,
            ]}
          >
            <Text
              style={[
                styles.rowTitle,
                isCurrent ? styles.currentText : null,
                !action ? styles.disabledText : null,
              ]}
              numberOfLines={2}
            >
              {item.title}
            </Text>
            {isCurrent ? (
              <Text testID={`toc-current-${item.id}`} style={styles.badge}>
                Current
              </Text>
            ) : progressLabel ? (
              <Text
                testID={`toc-progress-${item.id}`}
                style={styles.progressBadge}
              >
                {progressLabel}
              </Text>
            ) : !action ? (
              <Text
                testID={`toc-unavailable-${item.id}`}
                style={styles.mutedBadge}
              >
                Unavailable
              </Text>
            ) : null}
          </View>
        </Pressable>
      );
    },
    [activeItem?.id, currentSourceId, onSelectSourceId, tocProgressBySourceId],
  );

  if (!visible) {
    return null;
  }

  return (
    <NativeBottomSheet
      testID="toc-modal"
      backdropTestID="toc-backdrop"
      visible
      onDismiss={onClose}
      snapPoints={["65%", "100%"]}
      backgroundColor={colorTokens.surface.raised}
    >
      <View style={styles.sheet}>
        <View style={styles.header}>
          <View style={styles.headerTextBlock}>
            <Text style={styles.eyebrow}>Contents</Text>
            <Text style={styles.title}>{navigableCount} navigable entries</Text>
          </View>
        </View>

        <FlatList
          ref={listRef}
          data={flatItems}
          keyExtractor={({ item }, index) =>
            `${item.id}:${item.source_id || index}`
          }
          renderItem={renderTocItem}
          style={styles.list}
          contentContainerStyle={{
            paddingBottom: Math.max(insets.bottom + 18, 32),
          }}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={7}
          onEndReachedThreshold={0.4}
          onEndReached={hasMore && !isLoadingMore ? onLoadMore : undefined}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            listRef.current?.scrollToOffset({
              offset: Math.max(0, index * averageItemLength),
              animated: false,
            });
          }}
          ListEmptyComponent={
            <View testID="toc-empty-state" style={styles.emptyState}>
              <Text style={styles.emptyText}>
                No table of contents available.
              </Text>
            </View>
          }
          ListFooterComponent={
            hasMore || isLoadingMore ? (
              <Pressable
                testID="toc-load-more"
                accessibilityRole="button"
                disabled={isLoadingMore}
                onPress={onLoadMore}
                style={styles.loadMore}
              >
                <Text style={styles.loadMoreText}>
                  {isLoadingMore ? "Loading more…" : "Load more chapters"}
                </Text>
              </Pressable>
            ) : null
          }
        />
      </View>
    </NativeBottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: colorTokens.surface.raised,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: colorTokens.border.default,
    paddingHorizontal: 20,
    paddingBottom: 16,
    paddingTop: 8,
  },
  headerTextBlock: {
    flex: 1,
  },
  eyebrow: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 4,
    color: colorTokens.text.primary,
    fontSize: 18,
    fontWeight: "700",
  },
  list: {
    flexShrink: 1,
    paddingHorizontal: 12,
    paddingTop: 12,
  },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "transparent",
    paddingRight: 12,
    paddingVertical: 10,
  },
  currentRow: {
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.42),
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.12),
  },
  disabledRow: {
    opacity: 0.62,
  },
  rowTitle: {
    flex: 1,
    color: colorTokens.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  currentText: {
    color: colorTokens.status.warning,
  },
  disabledText: {
    color: colorTokens.action.secondaryBg,
  },
  badge: {
    color: colorTokens.status.warning,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  mutedBadge: {
    color: colorTokens.action.secondaryBg,
    fontSize: 10,
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  progressBadge: {
    overflow: "hidden",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
    paddingHorizontal: 8,
    paddingVertical: 2,
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  emptyState: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    backgroundColor: colorTokens.surface.card,
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  emptyText: {
    color: colorTokens.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  loadMore: {
    alignItems: "center",
    marginBottom: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colorTokens.border.default,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  loadMoreText: {
    color: colorTokens.text.secondary,
    fontSize: 12,
    fontWeight: "700",
  },
});
