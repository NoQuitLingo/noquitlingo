import { useI18n } from "@lumoralingo/i18n/react";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@lumoralingo/shared";
import { rgbaToken } from "../../../styles/tokens";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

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

function getTocProgressLabel(
  progress: ReadingTocProgress | null | undefined,
  doneLabel: string,
  formatPercent: (value: number) => string,
) {
  if (!progress) return null;
  if (progress.status === "completed") return doneLabel;
  const percent = Math.round(Number(progress.progressPercent) || 0);
  if (progress.status === "in_progress" || percent > 0) {
    return formatPercent(Math.max(1, Math.min(99, percent)) / 100);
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
  const { colors } = useMobileTheme();
  const { t, formatter } = useI18n();
  const themedStyles = useThemedStyles(styles);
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
        ? getTocProgressLabel(
            tocProgressBySourceId[item.source_id],
            t("reading:toc.done"),
            (value) =>
              formatter.formatNumber(value, {
                style: "percent",
                maximumFractionDigits: 0,
              }),
          )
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
              themedStyles.row,
              { paddingLeft: 14 + depth * 18 },
              isCurrent ? themedStyles.currentRow : null,
              !action ? themedStyles.disabledRow : null,
            ]}
          >
            <Text
              style={[
                themedStyles.rowTitle,
                isCurrent ? themedStyles.currentText : null,
                !action ? themedStyles.disabledText : null,
              ]}
              numberOfLines={2}
            >
              {item.title}
            </Text>
            {isCurrent ? (
              <Text
                testID={`toc-current-${item.id}`}
                style={themedStyles.badge}
              >
                {t("reading:toc.current")}
              </Text>
            ) : progressLabel ? (
              <Text
                testID={`toc-progress-${item.id}`}
                style={themedStyles.progressBadge}
              >
                {progressLabel}
              </Text>
            ) : !action ? (
              <Text
                testID={`toc-unavailable-${item.id}`}
                style={themedStyles.mutedBadge}
              >
                {t("reading:toc.unavailable")}
              </Text>
            ) : null}
          </View>
        </Pressable>
      );
    },
    [
      activeItem?.id,
      currentSourceId,
      formatter,
      onSelectSourceId,
      t,
      themedStyles,
      tocProgressBySourceId,
    ],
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
      backgroundColor={colors.surface.raised}
    >
      <View style={themedStyles.sheet}>
        <View style={themedStyles.header}>
          <View style={themedStyles.headerTextBlock}>
            <Text style={themedStyles.eyebrow}>
              {t("reading:toc.contents")}
            </Text>
            <Text style={themedStyles.title}>
              {t("reading:toc.entryCount", {
                count: navigableCount,
                formattedCount: formatter.formatNumber(navigableCount),
              })}
            </Text>
          </View>
        </View>

        <FlatList
          ref={listRef}
          data={flatItems}
          keyExtractor={({ item }, index) =>
            `${item.id}:${item.source_id || index}`
          }
          renderItem={renderTocItem}
          style={themedStyles.list}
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
            <View testID="toc-empty-state" style={themedStyles.emptyState}>
              <Text style={themedStyles.emptyText}>
                {t("reading:toc.empty")}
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
                style={themedStyles.loadMore}
              >
                <Text style={themedStyles.loadMoreText}>
                  {t(
                    isLoadingMore
                      ? "reading:toc.loadingMore"
                      : "reading:toc.loadMore",
                  )}
                </Text>
              </Pressable>
            ) : null
          }
        />
      </View>
    </NativeBottomSheet>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  sheet: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: colors.surface.raised,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border.default,
    paddingHorizontal: 20,
    paddingBottom: 16,
    paddingTop: 8,
  },
  headerTextBlock: {
    flex: 1,
  },
  eyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  title: {
    marginTop: 4,
    color: colors.text.primary,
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
    borderColor: rgbaToken(colors.status.warningRgb, 0.42),
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.12),
  },
  disabledRow: {
    opacity: 0.62,
  },
  rowTitle: {
    flex: 1,
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
  currentText: {
    color: colors.status.warning,
  },
  disabledText: {
    color: colors.action.secondaryBg,
  },
  badge: {
    color: colors.status.warning,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  mutedBadge: {
    color: colors.action.secondaryBg,
    fontSize: 10,
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  progressBadge: {
    overflow: "hidden",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    paddingHorizontal: 8,
    paddingVertical: 2,
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  emptyState: {
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  emptyText: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  loadMore: {
    alignItems: "center",
    marginBottom: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border.default,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  loadMoreText: {
    color: colors.text.secondary,
    fontSize: 12,
    fontWeight: "700",
  },
}));
