import { useI18n } from "@lumoralingo/i18n/react";
import React, { memo, useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { CoverCard } from "../../../components/nav/NavCards";
import { rgbaToken } from "../../../styles/tokens";
import type { MobileSourceCardRenderer } from "../collectionRenderers";
import type { SourceCard } from "../navTypes";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

const INITIAL_RENDER_COUNT = 8;
const MAX_RENDER_PER_BATCH = 6;
const WINDOW_SIZE = 5;
export const NAV_SOURCE_GRID_COLUMN_GAP = 14;

type NavSourceGridProps = {
  imageAuthToken?: string | null;
  initialScrollOffset?: number;
  onScrollOffsetChange?: (offset: number) => void;
  onEndReached?: () => void;
  isLoadingMore?: boolean;
  sources: SourceCard[];
  sourceCardWidth: number;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
  renderSourceCard?: MobileSourceCardRenderer;
  renderCoverActions?: (source: SourceCard) => React.ReactNode;
  renderCoverStatus?: (source: SourceCard) => React.ReactNode;
  ListHeaderComponent?: React.ReactElement | null;
  ListFooterComponent?: React.ReactElement | null;
  contentContainerStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
};

type SourceGridCardProps = {
  imageAuthToken?: string | null;
  source: SourceCard;
  cellStyle: StyleProp<ViewStyle>;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
  renderSourceCard?: MobileSourceCardRenderer;
  renderCoverActions?: (source: SourceCard) => React.ReactNode;
  renderCoverStatus?: (source: SourceCard) => React.ReactNode;
  sourceCardWidth: number;
};

const styles = createThemedStyles(({ colors }) => ({
  cell: {
    marginBottom: 8,
  },
  coverContainer: {
    overflow: "visible",
    position: "relative",
  },
  columnWrapper: {
    columnGap: NAV_SOURCE_GRID_COLUMN_GAP,
    justifyContent: "space-between",
  },
  content: {
    paddingBottom: 120,
  },
  list: {
    flex: 1,
  },
  loadingMore: {
    alignItems: "center",
    minHeight: 52,
    paddingVertical: 12,
  },
  coverProblemBadge: {
    alignItems: "center",
    backgroundColor: colors.status.warning,
    borderColor: rgbaToken(colors.status.warningRgb, 0.65),
    borderRadius: 999,
    borderWidth: 1,
    elevation: 6,
    flexDirection: "row",
    position: "absolute",
    end: 8,
    top: 8,
    zIndex: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    shadowColor: colors.text.primary,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
  },
  coverProblemBadgeText: {
    color: colors.text.inverse,
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.7,
  },
  coverActionSlot: {
    position: "absolute",
    end: 8,
    top: 8,
    zIndex: 5,
  },
  problemTooltip: {
    backgroundColor: rgbaToken("255, 255, 255", 0.96),
    borderColor: rgbaToken(colors.status.warningRgb, 0.35),
    borderRadius: 12,
    borderWidth: 1,
    left: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    position: "absolute",
    right: 8,
    top: 38,
    zIndex: 4,
  },
  problemTooltipTitle: {
    color: colors.status.warning,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  problemTooltipText: {
    color: colors.text.primary,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
}));

const problemBadgeTestId = (sourceId: string) =>
  `source-problem-badge-${sourceId.replace(/[^a-zA-Z0-9]+/g, "-")}`;

export const SourceGridCard = memo(function SourceGridCard({
  cellStyle,
  imageAuthToken,
  onOpenSource,
  renderCoverActions,
  renderCoverStatus,
  renderSourceCard,
  resolveRenderCoverUri,
  source,
  sourceCardWidth,
}: SourceGridCardProps) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [showProblemReason, setShowProblemReason] = useState(false);
  const handlePress = useCallback(() => {
    onOpenSource(source);
  }, [onOpenSource, source]);
  const toggleProblemReason = useCallback(() => {
    setShowProblemReason((value) => !value);
  }, []);
  const coverActions = renderCoverActions?.(source) ?? null;
  const coverStatus = renderCoverStatus?.(source) ?? null;

  if (renderSourceCard) {
    return (
      <View className="mb-2" style={cellStyle}>
        {renderSourceCard({
          source,
          imageAuthToken,
          sourceCardWidth,
          resolveRenderCoverUri,
          onOpenSource,
        })}
      </View>
    );
  }

  return (
    <View className="mb-2" style={cellStyle}>
      <View style={themedStyles.coverContainer}>
        <TouchableOpacity onPress={handlePress}>
          <CoverCard
            title={source.title}
            subtitle={source.subtitle}
            coverGlyph={source.coverGlyph}
            coverImage={resolveRenderCoverUri(source.coverImage)}
            imageAuthToken={imageAuthToken}
            recyclingKey={source.id}
            toneIndex={source.toneIndex}
            typeLabel={
              source.sourceType === "epub"
                ? "EPUB"
                : source.sourceType.toUpperCase()
            }
            showBorder={false}
          />
        </TouchableOpacity>
        {coverActions ? (
          <View style={themedStyles.coverActionSlot}>{coverActions}</View>
        ) : null}
        {coverStatus}
        {source.isProblem ? (
          <TouchableOpacity
            accessibilityLabel={t(
              "navigation:dashboard.a11y.showFailureReason",
              { title: source.title },
            )}
            accessibilityRole="button"
            activeOpacity={0.85}
            onPress={toggleProblemReason}
            style={themedStyles.coverProblemBadge}
            testID={problemBadgeTestId(source.id)}
          >
            <Text style={themedStyles.coverProblemBadgeText}>
              {t("navigation:dashboard.source.failed")}
            </Text>
          </TouchableOpacity>
        ) : null}
        {source.isProblem && showProblemReason ? (
          <View style={themedStyles.problemTooltip}>
            <Text style={themedStyles.problemTooltipTitle}>
              {source.problemTitle ||
                t("navigation:dashboard.source.sourceFailed")}
            </Text>
            <Text style={themedStyles.problemTooltipText}>
              {source.problemText || source.summary}
            </Text>
          </View>
        ) : null}
      </View>
      <TouchableOpacity onPress={handlePress}>
        <View className="mt-2 min-h-[48px]">
          <Text
            className="text-text-primary text-xs font-bold"
            numberOfLines={2}
          >
            {source.title}
          </Text>
          <Text
            className="text-text-muted text-[11px] mt-0.5"
            numberOfLines={1}
          >
            {source.subtitle}
          </Text>
        </View>
      </TouchableOpacity>
    </View>
  );
});

export function NavSourceGrid({
  contentContainerStyle,
  imageAuthToken,
  initialScrollOffset = 0,
  ListHeaderComponent,
  ListFooterComponent,
  onEndReached,
  onOpenSource,
  onScrollOffsetChange,
  isLoadingMore = false,
  renderSourceCard,
  renderCoverActions,
  renderCoverStatus,
  resolveRenderCoverUri,
  sourceCardWidth,
  sources,
  style,
}: NavSourceGridProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const cellStyle = useMemo<StyleProp<ViewStyle>>(
    () => [themedStyles.cell, { width: sourceCardWidth }],
    [sourceCardWidth, themedStyles.cell],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<SourceCard>) => (
      <SourceGridCard
        cellStyle={cellStyle}
        imageAuthToken={imageAuthToken}
        source={item}
        sourceCardWidth={sourceCardWidth}
        resolveRenderCoverUri={resolveRenderCoverUri}
        onOpenSource={onOpenSource}
        renderSourceCard={renderSourceCard}
        renderCoverActions={renderCoverActions}
        renderCoverStatus={renderCoverStatus}
      />
    ),
    [
      cellStyle,
      imageAuthToken,
      onOpenSource,
      renderSourceCard,
      renderCoverActions,
      renderCoverStatus,
      resolveRenderCoverUri,
      sourceCardWidth,
    ],
  );

  const keyExtractor = useCallback((item: SourceCard) => item.id, []);
  const contentOffset = useMemo(
    () => ({ x: 0, y: Math.max(0, initialScrollOffset) }),
    [initialScrollOffset],
  );
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScrollOffsetChange?.(Math.max(0, event.nativeEvent.contentOffset.y));
    },
    [onScrollOffsetChange],
  );

  return (
    <FlatList
      testID="nav-source-grid"
      data={sources}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      numColumns={2}
      columnWrapperStyle={themedStyles.columnWrapper}
      initialNumToRender={INITIAL_RENDER_COUNT}
      maxToRenderPerBatch={MAX_RENDER_PER_BATCH}
      windowSize={WINDOW_SIZE}
      removeClippedSubviews
      contentOffset={contentOffset}
      onScroll={handleScroll}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.35}
      scrollEventThrottle={16}
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={ListHeaderComponent}
      ListFooterComponent={
        isLoadingMore ? (
          <View
            accessibilityLabel={t("navigation:dashboard.source.loadingMore")}
            accessibilityRole="progressbar"
            style={themedStyles.loadingMore}
          >
            <ActivityIndicator size="small" color={colors.text.muted} />
          </View>
        ) : (
          (ListFooterComponent ?? null)
        )
      }
      contentContainerStyle={[themedStyles.content, contentContainerStyle]}
      style={[themedStyles.list, style]}
    />
  );
}
