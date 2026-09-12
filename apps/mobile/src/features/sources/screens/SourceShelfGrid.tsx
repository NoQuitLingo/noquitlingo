import {
  ActivityIndicator,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  type StyleProp,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import {
  memo,
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { CachedCoverImage as Image } from "../../../components/CachedCoverImage";
import type { SourceShelfItem, SourceType } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";

import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import {
  GeneratedCover,
  type GeneratedCoverKind,
  getGeneratedCoverKind,
  getGeneratedCoverLabel,
} from "../../../components/GeneratedCover";
import {
  formatShelfItemTime,
  getBookMonogram,
  getShelfIndexPresentation,
  type ShelfIndexPresentation,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";
import { useThemedStyles } from "../../../theme/mobileThemeContext";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

const SOURCE_SHELF_COLUMN_COUNT = 2;
const SOURCE_SWIPE_DISTANCE = 28;
const SOURCE_SWIPE_VELOCITY = 420;
const SOURCE_SWIPE_X_ACTIVATION = 7;
const SOURCE_SWIPE_Y_FAILURE = 28;

type SourceShelfRow = {
  items: SourceShelfItem[];
  key: number;
};

const getIndexBadgeToneStyle = (
  tone: ShelfIndexPresentation["tone"],
  themedStyles: (typeof styles)["light"],
) => {
  if (tone === "warning") return themedStyles.libraryStatusBadgeWarning;
  if (tone === "info") return themedStyles.libraryStatusBadgeInfo;
  return themedStyles.libraryStatusBadgeMuted;
};

const getGeneratedCoverKindForShelfItem = (
  sourceType?: SourceType,
  sourceFormat?: string | null,
): GeneratedCoverKind => {
  if (sourceType === "audiobook") return "audio";
  if (sourceType === "visual-reading") return "comic";
  if (sourceFormat?.trim().toLowerCase() === "pdf") return "pdf";
  return getGeneratedCoverKind(sourceType);
};

type SourceShelfGridProps = {
  activeSourceType?: SourceType;
  contentContainerStyle?: StyleProp<ViewStyle>;
  emptyMessage?: string;
  imageAuthToken: string | null;
  isLoading: boolean;
  items: SourceShelfItem[];
  loadingMessage?: string;
  initialScrollOffset?: number;
  ListHeaderComponent?: ReactElement | null;
  ListFooterComponent?: ReactElement | null;
  onEndReached?: () => void;
  onHorizontalSourceSwipe?: (releaseX: number) => void;
  onScrollOffsetChange?: (offsetY: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

export function SourceShelfGrid({
  activeSourceType,
  contentContainerStyle,
  emptyMessage,
  imageAuthToken,
  isLoading,
  items,
  loadingMessage,
  initialScrollOffset = 0,
  ListHeaderComponent,
  ListFooterComponent,
  onEndReached,
  onHorizontalSourceSwipe,
  onScrollOffsetChange,
  onSelectItem,
}: SourceShelfGridProps) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const resolvedEmptyMessage = emptyMessage ?? t("sources:library.empty.shelf");
  const resolvedLoadingMessage =
    loadingMessage ?? t("sources:library.loading.shelfItems");
  const listRef = useRef<LegendListRef>(null);
  const restoredOffsetRef = useRef<number | null>(null);
  const legendListInitialScrollOffset =
    initialScrollOffset > 0 ? initialScrollOffset : undefined;

  const restoreScrollOffset = useCallback(() => {
    if (legendListInitialScrollOffset == null || items.length === 0) return;
    void listRef.current?.scrollToOffset({
      animated: false,
      offset: legendListInitialScrollOffset,
    });
  }, [items.length, legendListInitialScrollOffset]);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScrollOffsetChange?.(Math.max(event.nativeEvent.contentOffset.y, 0));
    },
    [onScrollOffsetChange],
  );

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      const currentScroll = listRef.current?.getState?.().scroll;
      if (typeof currentScroll === "number") {
        onScrollOffsetChange?.(Math.max(currentScroll, 0));
      }
      onSelectItem(item);
    },
    [onScrollOffsetChange, onSelectItem],
  );

  const rows = useMemo(() => {
    const nextRows: SourceShelfRow[] = [];
    for (
      let index = 0;
      index < items.length;
      index += SOURCE_SHELF_COLUMN_COUNT
    ) {
      const firstItem = items[index];
      if (!firstItem) continue;
      nextRows.push({
        items: items.slice(index, index + SOURCE_SHELF_COLUMN_COUNT),
        key: firstItem.item_db_id,
      });
    }
    return nextRows;
  }, [items]);

  const renderItem = useCallback(
    ({ item: row }: { item: SourceShelfRow }) => (
      <SourceShelfGridRow
        activeSourceType={activeSourceType}
        imageAuthToken={imageAuthToken}
        items={row.items}
        onHorizontalSourceSwipe={onHorizontalSourceSwipe}
        onSelectItem={handleSelectItem}
      />
    ),
    [
      activeSourceType,
      handleSelectItem,
      imageAuthToken,
      onHorizontalSourceSwipe,
    ],
  );

  const renderEmpty = useCallback(
    () =>
      isLoading ? (
        <View style={themedStyles.glassCard} className="items-center px-4 py-6">
          <ActivityIndicator size="small" color={colors.text.primary} />
          <Text className="mt-3 text-sm text-text-muted">
            {resolvedLoadingMessage}
          </Text>
        </View>
      ) : (
        <View style={themedStyles.emptyCard} className="px-4 py-5">
          <Text className="text-sm text-text-muted">
            {resolvedEmptyMessage}
          </Text>
        </View>
      ),
    [
      colors,
      isLoading,
      resolvedEmptyMessage,
      resolvedLoadingMessage,
      themedStyles,
    ],
  );

  useEffect(() => {
    if (legendListInitialScrollOffset == null || items.length === 0) return;
    if (restoredOffsetRef.current === legendListInitialScrollOffset) return;
    restoredOffsetRef.current = legendListInitialScrollOffset;
    restoreScrollOffset();
  }, [items.length, legendListInitialScrollOffset, restoreScrollOffset]);

  return (
    <LegendList
      ref={listRef}
      data={rows}
      testID="source-shelf-grid"
      keyExtractor={(row) => String(row.key)}
      renderItem={renderItem}
      ListEmptyComponent={renderEmpty}
      ListHeaderComponent={ListHeaderComponent}
      ListFooterComponent={ListFooterComponent}
      contentContainerStyle={[
        themedStyles.libraryListContent,
        contentContainerStyle,
      ]}
      // LegendList v3 treats even zero as an initial-scroll session. After a
      // paged shelf transitions through empty data, that session can leave its
      // recycled item layer at opacity 0 while the rows remain pressable.
      initialScrollOffset={legendListInitialScrollOffset}
      keyboardShouldPersistTaps="handled"
      // Search filtering reinserts rows; anchoring them makes the list header jump.
      maintainVisibleContentPosition={false}
      onEndReached={onEndReached}
      onEndReachedThreshold={0.6}
      onLoad={restoreScrollOffset}
      onScroll={handleScroll}
      scrollEventThrottle={16}
      recycleItems
      drawDistance={900}
      estimatedItemSize={250}
    />
  );
}

type SourceShelfGridRowProps = {
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  items: SourceShelfItem[];
  onHorizontalSourceSwipe?: (releaseX: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

const SourceShelfGridRow = memo(function SourceShelfGridRow({
  activeSourceType,
  imageAuthToken,
  items,
  onHorizontalSourceSwipe,
  onSelectItem,
}: SourceShelfGridRowProps) {
  const themedStyles = useThemedStyles(styles);
  const horizontalSourceSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(Boolean(onHorizontalSourceSwipe))
        .shouldCancelWhenOutside(false)
        .activeOffsetX([-SOURCE_SWIPE_X_ACTIVATION, SOURCE_SWIPE_X_ACTIVATION])
        .failOffsetY([-SOURCE_SWIPE_Y_FAILURE, SOURCE_SWIPE_Y_FAILURE])
        .onEnd(({ translationX, translationY, velocityX }) => {
          const horizontalDistance = Math.abs(translationX);
          if (horizontalDistance <= Math.abs(translationY)) return;
          if (
            horizontalDistance < SOURCE_SWIPE_DISTANCE &&
            Math.abs(velocityX) < SOURCE_SWIPE_VELOCITY
          ) {
            return;
          }
          const releaseX =
            horizontalDistance >= SOURCE_SWIPE_DISTANCE
              ? translationX
              : velocityX;
          if (onHorizontalSourceSwipe) {
            scheduleOnRN(onHorizontalSourceSwipe, releaseX);
          }
        }),
    [onHorizontalSourceSwipe],
  );

  return (
    <GestureDetector gesture={horizontalSourceSwipeGesture}>
      <View style={themedStyles.libraryGridRow}>
        {items.map((item) => (
          <SourceShelfItemCard
            activeSourceType={activeSourceType}
            imageAuthToken={imageAuthToken}
            item={item}
            key={item.item_db_id}
            onSelectItem={onSelectItem}
          />
        ))}
        {items.length < SOURCE_SHELF_COLUMN_COUNT ? (
          <View style={themedStyles.libraryGridSpacer} />
        ) : null}
      </View>
    </GestureDetector>
  );
});

type SourceShelfItemCardProps = {
  activeSourceType?: SourceType;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  onSelectItem: (item: SourceShelfItem) => void;
};

const SourceShelfItemCard = memo(function SourceShelfItemCard({
  activeSourceType,
  imageAuthToken,
  item,
  onSelectItem,
}: SourceShelfItemCardProps) {
  const themedStyles = useThemedStyles(styles);
  const { colors } = useMobileTheme();
  const { formatter, t } = useI18n();
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const coverImageSource = buildSourceCoverImageSource(
    coverImageUrl,
    imageAuthToken,
    { deferProtectedUntilToken: true },
  );
  const generatedCoverKind = getGeneratedCoverKindForShelfItem(
    activeSourceType,
    item.source_format,
  );
  const fallbackCoverLabel = getGeneratedCoverLabel(generatedCoverKind, t);
  const indexState = getShelfIndexPresentation(item, { formatter, t });

  return (
    <View style={themedStyles.libraryGridCell}>
      <Pressable
        accessibilityLabel={t(
          activeSourceType === "visual-reading"
            ? "sources:library.a11y.openItem"
            : "sources:library.a11y.openItemDetails",
          { title: item.title },
        )}
        accessibilityRole="button"
        onPress={() => onSelectItem(item)}
        style={themedStyles.libraryItemShell}
      >
        <View className="relative">
          <View
            className="overflow-hidden rounded-[14px] border"
            style={[
              themedStyles.libraryItemCover,
              {
                backgroundColor: colors.surface.subtle,
              },
            ]}
          >
            {coverImageSource ? (
              <Image
                source={coverImageSource}
                style={themedStyles.coverMediaFill}
                contentFit="cover"
                cachePolicy="memory-disk"
                recyclingKey={coverImageUrl}
              />
            ) : (
              <GeneratedCover
                glyph={getBookMonogram(item.title)}
                kind={generatedCoverKind}
                label={fallbackCoverLabel}
                title={item.title}
              />
            )}

            {indexState ? (
              <View
                accessibilityLabel={t("sources:library.index.statusA11y", {
                  status: indexState.label,
                })}
                style={[
                  themedStyles.libraryStatusBadge,
                  getIndexBadgeToneStyle(indexState.tone, themedStyles),
                ]}
              >
                <Text
                  style={themedStyles.libraryStatusBadgeText}
                  numberOfLines={1}
                >
                  {indexState.label}
                </Text>
                {indexState.progressLabel ? (
                  <Text
                    style={themedStyles.libraryStatusBadgeText}
                    numberOfLines={1}
                  >
                    {indexState.progressLabel}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        </View>

        <View className="mt-3">
          <Text
            className="text-sm font-semibold leading-5 text-text-primary"
            numberOfLines={2}
          >
            {item.title}
          </Text>
          <Text className="mt-1 text-xs text-text-muted">
            {formatShelfItemTime(item, { formatter, t })}
          </Text>
          {indexState ? (
            <Text style={themedStyles.libraryStatusHint} numberOfLines={2}>
              {indexState.detail}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
});
