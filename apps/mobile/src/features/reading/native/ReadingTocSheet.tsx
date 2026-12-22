import type { ReadingChapterCompletionRequest } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import React, { useCallback, useMemo, useState } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import {
  countNavigableEpubTocItems,
  findActiveEpubTocItem,
  flattenEpubToc,
  type EpubTocItem,
} from "@noquitlingo/shared";
import { rgbaToken } from "../../../styles/tokens";
import { LayoutText as TocText } from "../../../components/ui/ChromeText";
import { useBoundedViewport } from "../../../lib/mobileWindowInsets";
import {
  canAnchorRow,
  ReadingAnchor,
  ReflowBoundary,
} from "../../../../modules/reading-end-anchor";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { NativeNoticeHost } from "../../../components/ui/NativeNoticeHost";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { LegendList } from "./LegendListAdapter";

export type ReadingTocItemAction =
  | { type: "current"; sourceId: string }
  | { type: "navigate"; sourceId: string };

export type ReadingTocProgress = {
  status?: "not_started" | "in_progress" | "completed" | null;
  progressPercent?: number | null;
  completionTarget?: {
    request: ReadingChapterCompletionRequest;
    total: number;
  };
};

interface ReadingTocSheetProps {
  visible: boolean;
  toc: EpubTocItem[];
  currentSourceId: string;
  tocProgressBySourceId?: Record<string, ReadingTocProgress>;
  pendingCompletionSourceId?: string | null;
  onMarkComplete?: (sourceId: string, title: string) => void;
  isLoadingMore?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  onClose: () => void;
  onSelectSourceId: (
    sourceId: string,
    actionType: ReadingTocItemAction["type"],
  ) => void;
}

// Keep the original opening offset on phones. Leave two complete preceding
// rows visible when a short pane can rotate underneath the current chapter.
const AUTO_SCROLL_TOP_OFFSET = 96;
const REFLOW_TOP_OFFSET = 2 * (48 + 2 + 8);
const INITIAL_TOC_ROWS = 18;
const COMPLETION_RING_LENGTH = 2 * Math.PI * 10;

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
  if (!item.source_id?.trim()) {
    return null;
  }
  return item.source_id === currentSourceId
    ? { type: "current", sourceId: item.source_id }
    : { type: "navigate", sourceId: item.source_id };
}

export function ReadingTocSheet(props: ReadingTocSheetProps) {
  return props.visible ? <OpenReadingTocSheet {...props} /> : null;
}

function OpenReadingTocSheet({
  toc,
  currentSourceId,
  tocProgressBySourceId = {},
  pendingCompletionSourceId,
  onMarkComplete,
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
  // Replacing the reader while SwiftUI is still presenting its sheet tears
  // down the sheet's content before the dismissal animation can finish.
  const [selection, setSelection] = useState<ReadingTocItemAction | null>(null);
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

  const { fontScale } = useWindowDimensions();
  const stacked = fontScale > 1.3;
  const formattedCount = formatter.formatNumber(navigableCount);
  const entryCount = t("reading:toc.entryCount", {
    count: navigableCount,
    formattedCount,
  });
  // Keep the current chapter in view until a drag gives the reader
  // control. Don't restart the list for new row heights or TOC enrichment
  // after the reader starts browsing.
  const [browsingFromIndex, setBrowsingFromIndex] = useState<number | null>(
    null,
  );
  const openingIndex = browsingFromIndex ?? Math.max(0, activeFlatIndex);
  const bounded = useBoundedViewport();
  const reflow = bounded || stacked;
  const viewOffset = stacked
    ? 0
    : bounded
      ? REFLOW_TOP_OFFSET
      : AUTO_SCROLL_TOP_OFFSET;
  const anchorOpeningRow =
    canAnchorRow && browsingFromIndex === null && openingIndex > 0;
  const firstOpeningRow = Math.max(
    0,
    Math.min(openingIndex - 3, flatItems.length - INITIAL_TOC_ROWS),
  );

  const renderTocItem = useCallback(
    ({ item: { item, depth } }: { item: (typeof flatItems)[number] }) => {
      const action = resolveReadingTocItemAction(item, currentSourceId);
      const isCurrent = activeItem?.id === item.id;
      const progress = action ? tocProgressBySourceId[action.sourceId] : null;
      const progressLabel = getTocProgressLabel(
        progress,
        t("reading:toc.done"),
        (value) =>
          formatter.formatNumber(value, {
            style: "percent",
            maximumFractionDigits: 0,
          }),
      );
      const percent = Math.max(
        0,
        Math.min(100, progress?.progressPercent ?? 0),
      );
      const canMark =
        action &&
        onMarkComplete &&
        progressLabel &&
        progress?.completionTarget &&
        progress.status !== "completed" &&
        percent > 0 &&
        percent < 100;
      return (
        <View
          testID={`toc-row-${item.id}`}
          style={[
            themedStyles.row,
            !action && themedStyles.disabledRow,
            isCurrent ? themedStyles.currentRow : null,
          ]}
        >
          {isCurrent && anchorOpeningRow && ReadingAnchor ? (
            <ReadingAnchor
              accessible={false}
              pointerEvents="none"
              style={StyleSheet.absoluteFill}
              rowOffset={viewOffset}
            />
          ) : null}
          <Pressable
            testID={`toc-press-${item.id}`}
            accessibilityRole={action ? "button" : "text"}
            accessibilityState={{ disabled: !action, selected: isCurrent }}
            disabled={!action}
            style={[
              themedStyles.rowLink,
              stacked && themedStyles.stackedLink,
              { paddingStart: 14 + Math.min(depth, 3) * (stacked ? 8 : 18) },
            ]}
            onPress={() => {
              if (!action) return;
              // A phone's current row repositions the reader without leaving
              // Contents. No route replacement needs to wait for dismissal.
              if (!reflow && action.type === "current") {
                onSelectSourceId(action.sourceId, action.type);
              } else if (Platform.OS === "ios") {
                setSelection(action);
              } else {
                onClose();
                onSelectSourceId(action.sourceId, action.type);
              }
            }}
          >
            <TocText
              style={[
                themedStyles.rowTitle,
                !stacked && themedStyles.inlineTitle,
                isCurrent && themedStyles.currentText,
                !action && themedStyles.disabledText,
              ]}
              numberOfLines={stacked ? undefined : 2}
            >
              {item.title}
            </TocText>
            {isCurrent ? (
              <TocText
                testID={`toc-current-${item.id}`}
                style={themedStyles.badge}
              >
                {t("reading:toc.current")}
              </TocText>
            ) : null}
            {!action ? (
              <TocText
                testID={`toc-unavailable-${item.id}`}
                style={themedStyles.mutedBadge}
              >
                {t("reading:toc.unavailable")}
              </TocText>
            ) : progressLabel && !canMark ? (
              <TocText
                testID={`toc-progress-${item.id}`}
                style={themedStyles.progressBadge}
              >
                {progressLabel}
              </TocText>
            ) : null}
          </Pressable>
          {canMark ? (
            <Pressable
              testID={`toc-mark-complete-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={t("reading:toc.markCompleteA11y", {
                title: item.title,
                progress: progressLabel,
              })}
              accessibilityState={{
                disabled: Boolean(pendingCompletionSourceId),
                busy: pendingCompletionSourceId === action.sourceId,
              }}
              disabled={Boolean(pendingCompletionSourceId)}
              onPress={() => onMarkComplete(action.sourceId, item.title)}
              style={[
                themedStyles.completionButton,
                stacked && themedStyles.stackedCompletion,
              ]}
            >
              {({ pressed }) => (
                <>
                  <TocText style={themedStyles.completionPercent}>
                    {progressLabel}
                  </TocText>
                  <View
                    style={[
                      themedStyles.completionDisc,
                      pressed ? themedStyles.completionPressed : null,
                    ]}
                  >
                    <Svg
                      width={25}
                      height={25}
                      viewBox="0 0 24 24"
                      accessible={false}
                    >
                      <Circle
                        cx={12}
                        cy={12}
                        r={10}
                        fill="none"
                        stroke={colors.border.strong}
                        strokeWidth={1.2}
                      />
                      <Circle
                        cx={12}
                        cy={12}
                        r={10}
                        fill="none"
                        stroke={colors.action.secondaryFg}
                        strokeWidth={1.2}
                        opacity={0.65}
                        strokeDasharray={COMPLETION_RING_LENGTH}
                        strokeDashoffset={
                          COMPLETION_RING_LENGTH * (1 - percent / 100)
                        }
                        transform="rotate(-90 12 12)"
                      />
                      <Path
                        d="m9 12 2 2 4-4"
                        fill="none"
                        stroke={colors.action.secondaryFg}
                        strokeWidth={1.6}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                  </View>
                </>
              )}
            </Pressable>
          ) : null}
        </View>
      );
    },
    [
      activeItem?.id,
      anchorOpeningRow,
      colors,
      currentSourceId,
      formatter,
      onMarkComplete,
      onClose,
      onSelectSourceId,
      pendingCompletionSourceId,
      reflow,
      stacked,
      t,
      themedStyles,
      tocProgressBySourceId,
      viewOffset,
    ],
  );

  const listProps = {
    testID: "toc-list",
    data: flatItems,
    onScrollBeginDrag: () => setBrowsingFromIndex(openingIndex),
    keyExtractor: ({ item }: (typeof flatItems)[number], index: number) =>
      `${item.id}:${item.source_id || index}`,
    renderItem: renderTocItem,
    extraData: renderTocItem,
    style: [themedStyles.list, reflow && themedStyles.reflowList],
    contentContainerStyle: {
      paddingTop: reflow ? 0 : 12,
      paddingBottom: Math.max(insets.bottom + 18, 32),
    },
    onEndReachedThreshold: 0.4,
    onEndReached: hasMore && !isLoadingMore ? onLoadMore : undefined,
    ListEmptyComponent: (
      <View testID="toc-empty-state" style={themedStyles.emptyState}>
        <TocText style={themedStyles.emptyText}>
          {t("reading:toc.empty")}
        </TocText>
      </View>
    ),
    ListFooterComponent:
      hasMore || isLoadingMore ? (
        <Pressable
          testID="toc-load-more"
          accessibilityRole="button"
          disabled={isLoadingMore}
          onPress={onLoadMore}
          style={themedStyles.loadMore}
        >
          <TocText style={themedStyles.loadMoreText}>
            {t(
              isLoadingMore
                ? "reading:toc.loadingMore"
                : "reading:toc.loadMore",
            )}
          </TocText>
        </Pressable>
      ) : null,
  };

  return (
    <NativeBottomSheet
      testID="toc-modal"
      backdropTestID="toc-backdrop"
      visible={!selection}
      onDismiss={() => {
        onClose();
        if (selection) onSelectSourceId(selection.sourceId, selection.type);
      }}
      snapPoints={["65%", "100%"]}
      initialIndex={stacked ? 1 : 0}
      backgroundColor={colors.surface.raised}
    >
      <View style={themedStyles.sheet}>
        <View style={themedStyles.header}>
          <View
            style={[
              themedStyles.headerTextBlock,
              stacked && themedStyles.compactHeader,
            ]}
          >
            <TocText accessibilityRole="header" style={themedStyles.eyebrow}>
              {t("reading:toc.contents")}
            </TocText>
            {/* Keep the fully scaled count without spending most of a short
                sheet on a multi-line summary instead of its chapter list. */}
            <TocText accessibilityLabel={entryCount} style={themedStyles.title}>
              {stacked ? formattedCount : entryCount}
            </TocText>
          </View>
        </View>

        {canAnchorRow ? (
          // Flow the rows in one native layout. Absolute recycled positions
          // still describe the previous line breaks for a frame on rotation.
          // Retain a full opening window alongside the usual top rows. A
          // nonzero initialScrollIndex would stall virtualization waiting
          // for a scroll when assistive focus disables the native marker.
          <FlatList
            {...listProps}
            key={openingIndex}
            ListHeaderComponent={ReflowBoundary}
            retainedCellRange={
              anchorOpeningRow
                ? {
                    first: firstOpeningRow,
                    last:
                      Math.min(
                        flatItems.length,
                        firstOpeningRow + INITIAL_TOC_ROWS,
                      ) - 1,
                  }
                : undefined
            }
            removeClippedSubviews={false}
            windowSize={7}
          />
        ) : (
          <LegendList
            {...listProps}
            key={openingIndex}
            initialScrollIndex={
              openingIndex > 0 ? { index: openingIndex, viewOffset } : undefined
            }
            recycleItems
            estimatedItemSize={56}
          />
        )}
        <NativeNoticeHost />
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
    gap: 4,
  },
  compactHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    // Keep the count beside its label, clear of the moving status corner.
    justifyContent: Platform.OS === "ios" ? "flex-start" : "space-between",
    columnGap: 12,
  },
  eyebrow: {
    color: colors.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  title: {
    color: colors.text.primary,
    fontSize: 18,
    fontWeight: "700",
  },
  list: {
    flexShrink: 1,
    paddingHorizontal: 12,
  },
  reflowList: { marginTop: 8 },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "transparent",
    paddingEnd: 12,
  },
  rowLink: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 48,
    paddingVertical: 10,
  },
  stackedLink: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 4,
  },
  completionButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    minHeight: 44,
    minWidth: 44,
  },
  stackedCompletion: {
    flexDirection: "column",
  },
  completionPercent: {
    color: colors.text.muted,
    fontSize: 11,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  completionDisc: {
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 15,
  },
  completionPressed: {
    backgroundColor: colors.action.secondaryBgPressed,
  },
  currentRow: {
    borderColor: rgbaToken(colors.status.warningRgb, 0.42),
    backgroundColor: rgbaToken(colors.status.warningRgb, 0.12),
  },
  disabledRow: { opacity: 0.62 },
  inlineTitle: {
    flex: 1,
  },
  rowTitle: {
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
