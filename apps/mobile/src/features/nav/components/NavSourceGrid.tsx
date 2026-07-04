import React, { memo, useCallback, useMemo, useState } from "react";
import {
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type ListRenderItemInfo,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { MoreHorizontal } from "lucide-react-native";

import { CoverCard } from "../../../components/nav/NavCards";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import {
  coverOverlayActionIconColor,
  coverOverlayActionIconSize,
  coverOverlayActionStyles,
} from "../../sources/coverOverlayActionStyles";
import type { MobileSourceCardRenderer } from "../collectionRenderers";
import type { SourceCard } from "../navTypes";

const INITIAL_RENDER_COUNT = 8;
const MAX_RENDER_PER_BATCH = 6;
const WINDOW_SIZE = 5;
export const NAV_SOURCE_GRID_COLUMN_GAP = 14;

type NavSourceGridProps = {
  imageAuthToken?: string | null;
  sources: SourceCard[];
  sourceCardWidth: number;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
  renderSourceCard?: MobileSourceCardRenderer;
  renderCoverActions?: (source: SourceCard, close: () => void) => React.ReactNode;
  renderCoverStatus?: (source: SourceCard) => React.ReactNode;
  ListHeaderComponent?: React.ReactElement | null;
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
  renderCoverActions?: (source: SourceCard, close: () => void) => React.ReactNode;
  renderCoverStatus?: (source: SourceCard) => React.ReactNode;
  sourceCardWidth: number;
};

const styles = StyleSheet.create({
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
  coverProblemBadge: {
    alignItems: "center",
    backgroundColor: colorTokens.status.warning,
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.65),
    borderRadius: 999,
    borderWidth: 1,
    elevation: 6,
    flexDirection: "row",
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 3,
    paddingHorizontal: 8,
    paddingVertical: 4,
    shadowColor: colorTokens.text.primary,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
  },
  coverProblemBadgeText: {
    color: colorTokens.text.inverse,
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.7,
  },
  coverActionButton: {
    ...coverOverlayActionStyles.actionButton,
    position: "absolute",
    right: 8,
    top: 8,
    zIndex: 5,
  },
  coverActionMenu: {
    ...coverOverlayActionStyles.actionMenu,
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 0,
    gap: 4,
    paddingVertical: 0,
    position: "absolute",
    right: 8,
    top: 8,
    width: 34,
    zIndex: 6,
  },
  coverActionMenuButton: {
    ...coverOverlayActionStyles.actionButton,
  },
  problemTooltip: {
    backgroundColor: rgbaToken("255, 255, 255", 0.96),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.35),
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
    color: colorTokens.status.warning,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  problemTooltipText: {
    color: colorTokens.text.primary,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 3,
  },
});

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
  const [showProblemReason, setShowProblemReason] = useState(false);
  const [showCoverActions, setShowCoverActions] = useState(false);
  const handlePress = useCallback(() => {
    onOpenSource(source);
  }, [onOpenSource, source]);
  const toggleProblemReason = useCallback(() => {
    setShowProblemReason((value) => !value);
  }, []);
  const closeCoverActions = useCallback(() => {
    setShowCoverActions(false);
  }, []);
  const toggleCoverActions = useCallback(() => {
    setShowCoverActions((value) => !value);
  }, []);
  const coverActions = renderCoverActions?.(source, closeCoverActions) ?? null;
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
      <View style={styles.coverContainer}>
        <TouchableOpacity onPress={handlePress}>
        <CoverCard
          title={source.title}
          subtitle={source.subtitle}
          coverGlyph={source.coverGlyph}
          coverImage={resolveRenderCoverUri(source.coverImage)}
          imageAuthToken={imageAuthToken}
          toneIndex={source.toneIndex}
          typeLabel={
            source.sourceType === "epub" ? "EPUB" : source.sourceType.toUpperCase()
          }
          showBorder={false}
        />
        </TouchableOpacity>
        {coverActions ? (
          showCoverActions ? (
            <View
              style={styles.coverActionMenu}
              testID={`source-cover-action-menu-${source.id}`}
            >
              <TouchableOpacity
                accessibilityLabel={`Close actions for ${source.title}`}
                accessibilityRole="button"
                activeOpacity={0.85}
                onPress={toggleCoverActions}
                style={styles.coverActionMenuButton}
              >
                <MoreHorizontal
                  size={coverOverlayActionIconSize}
                  color={coverOverlayActionIconColor}
                />
              </TouchableOpacity>
              {coverActions}
            </View>
          ) : (
            <TouchableOpacity
              accessibilityLabel={`Actions for ${source.title}`}
              accessibilityRole="button"
              activeOpacity={0.85}
              onPress={toggleCoverActions}
              style={styles.coverActionButton}
            >
              <MoreHorizontal
                size={coverOverlayActionIconSize}
                color={coverOverlayActionIconColor}
              />
            </TouchableOpacity>
          )
        ) : null}
        {coverStatus}
        {source.isProblem ? (
          <TouchableOpacity
            accessibilityLabel={`Show failure reason for ${source.title}`}
            accessibilityRole="button"
            activeOpacity={0.85}
            onPress={toggleProblemReason}
            style={styles.coverProblemBadge}
            testID={problemBadgeTestId(source.id)}
          >
            <Text style={styles.coverProblemBadgeText}>FAILED</Text>
          </TouchableOpacity>
        ) : null}
        {source.isProblem && showProblemReason ? (
          <View style={styles.problemTooltip}>
            <Text style={styles.problemTooltipTitle}>
              {source.problemTitle || "Source failed"}
            </Text>
            <Text style={styles.problemTooltipText}>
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
  ListHeaderComponent,
  onOpenSource,
  renderSourceCard,
  renderCoverActions,
  renderCoverStatus,
  resolveRenderCoverUri,
  sourceCardWidth,
  sources,
  style,
}: NavSourceGridProps) {
  const cellStyle = useMemo<StyleProp<ViewStyle>>(
    () => [styles.cell, { width: sourceCardWidth }],
    [sourceCardWidth],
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

  return (
    <FlatList
      data={sources}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      numColumns={2}
      columnWrapperStyle={styles.columnWrapper}
      initialNumToRender={INITIAL_RENDER_COUNT}
      maxToRenderPerBatch={MAX_RENDER_PER_BATCH}
      windowSize={WINDOW_SIZE}
      removeClippedSubviews
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={ListHeaderComponent}
      contentContainerStyle={[styles.content, contentContainerStyle]}
      style={[styles.list, style]}
    />
  );
}
