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
import { Image } from "expo-image";
import type {
  SourceDownloadItem,
  SourceShelfItem,
  SourceType,
} from "@lumoralingo/api";

import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { colorTokens } from "../../../styles/tokens";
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

const SOURCE_SHELF_COLUMN_COUNT = 2;
const SOURCE_SWIPE_DISTANCE = 28;
const SOURCE_SWIPE_VELOCITY = 420;
const SOURCE_SWIPE_X_ACTIVATION = 7;
const SOURCE_SWIPE_Y_FAILURE = 28;

type SourceShelfRow = {
  items: SourceShelfItem[];
  key: number;
};

const getIndexBadgeToneStyle = (tone: ShelfIndexPresentation["tone"]) => {
  if (tone === "warning") return styles.libraryStatusBadgeWarning;
  if (tone === "info") return styles.libraryStatusBadgeInfo;
  return styles.libraryStatusBadgeMuted;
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
  downloadByItemId: Map<number, SourceDownloadItem>;
  emptyMessage?: string;
  imageAuthToken: string | null;
  isLoading: boolean;
  items: SourceShelfItem[];
  loadingMessage?: string;
  initialScrollOffset?: number;
  ListHeaderComponent?: ReactElement | null;
  onEndReached?: () => void;
  onHorizontalSourceSwipe?: (releaseX: number) => void;
  onScrollOffsetChange?: (offsetY: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

export function SourceShelfGrid({
  activeSourceType,
  contentContainerStyle,
  downloadByItemId,
  emptyMessage = "No items in this source shelf yet.",
  imageAuthToken,
  isLoading,
  items,
  loadingMessage = "Loading shelf items...",
  initialScrollOffset = 0,
  ListHeaderComponent,
  onEndReached,
  onHorizontalSourceSwipe,
  onScrollOffsetChange,
  onSelectItem,
}: SourceShelfGridProps) {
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
        downloadByItemId={downloadByItemId}
        imageAuthToken={imageAuthToken}
        items={row.items}
        onHorizontalSourceSwipe={onHorizontalSourceSwipe}
        onSelectItem={handleSelectItem}
      />
    ),
    [
      activeSourceType,
      downloadByItemId,
      handleSelectItem,
      imageAuthToken,
      onHorizontalSourceSwipe,
    ],
  );

  const renderEmpty = useCallback(
    () =>
      isLoading ? (
        <View style={styles.glassCard} className="items-center px-4 py-6">
          <ActivityIndicator size="small" color={colorTokens.text.primary} />
          <Text className="mt-3 text-sm text-text-muted">{loadingMessage}</Text>
        </View>
      ) : (
        <View style={styles.emptyCard} className="px-4 py-5">
          <Text className="text-sm text-text-muted">{emptyMessage}</Text>
        </View>
      ),
    [emptyMessage, isLoading, loadingMessage],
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
      contentContainerStyle={[styles.libraryListContent, contentContainerStyle]}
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
  downloadByItemId: Map<number, SourceDownloadItem>;
  imageAuthToken: string | null;
  items: SourceShelfItem[];
  onHorizontalSourceSwipe?: (releaseX: number) => void;
  onSelectItem: (item: SourceShelfItem) => void;
};

const SourceShelfGridRow = memo(function SourceShelfGridRow({
  activeSourceType,
  downloadByItemId,
  imageAuthToken,
  items,
  onHorizontalSourceSwipe,
  onSelectItem,
}: SourceShelfGridRowProps) {
  const horizontalSourceSwipeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(Boolean(onHorizontalSourceSwipe))
        .shouldCancelWhenOutside(false)
        .activeOffsetX([-SOURCE_SWIPE_X_ACTIVATION, SOURCE_SWIPE_X_ACTIVATION])
        .failOffsetY([-SOURCE_SWIPE_Y_FAILURE, SOURCE_SWIPE_Y_FAILURE])
        .runOnJS(true)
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
          onHorizontalSourceSwipe?.(releaseX);
        }),
    [onHorizontalSourceSwipe],
  );

  return (
    <GestureDetector gesture={horizontalSourceSwipeGesture}>
      <View style={styles.libraryGridRow}>
        {items.map((item) => (
          <SourceShelfItemCard
            activeSourceType={activeSourceType}
            download={downloadByItemId.get(item.item_db_id) ?? null}
            imageAuthToken={imageAuthToken}
            item={item}
            key={item.item_db_id}
            onSelectItem={onSelectItem}
          />
        ))}
        {items.length < SOURCE_SHELF_COLUMN_COUNT ? (
          <View style={styles.libraryGridSpacer} />
        ) : null}
      </View>
    </GestureDetector>
  );
});

type SourceShelfItemCardProps = {
  activeSourceType?: SourceType;
  download: SourceDownloadItem | null;
  imageAuthToken: string | null;
  item: SourceShelfItem;
  onSelectItem: (item: SourceShelfItem) => void;
};

const SourceShelfItemCard = memo(function SourceShelfItemCard({
  activeSourceType,
  download,
  imageAuthToken,
  item,
  onSelectItem,
}: SourceShelfItemCardProps) {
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
  const fallbackCoverLabel = getGeneratedCoverLabel(generatedCoverKind);
  const indexState = getShelfIndexPresentation(item);

  return (
    <View style={styles.libraryGridCell}>
      <Pressable
        accessibilityLabel={`Open ${item.title}${activeSourceType === "visual-reading" ? "" : " details"}`}
        accessibilityRole="button"
        onPress={() => onSelectItem(item)}
        style={styles.libraryItemShell}
      >
        <View className="relative">
          <View
            className="overflow-hidden rounded-[14px] border"
            style={[
              styles.libraryItemCover,
              {
                backgroundColor: colorTokens.surface.subtle,
              },
            ]}
          >
            {coverImageSource ? (
              <Image
                source={coverImageSource}
                style={styles.coverMediaFill}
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
                accessibilityLabel={`Index status: ${indexState.label}`}
                style={[
                  styles.libraryStatusBadge,
                  getIndexBadgeToneStyle(indexState.tone),
                ]}
              >
                <Text style={styles.libraryStatusBadgeText} numberOfLines={1}>
                  {indexState.label}
                </Text>
                {indexState.progressLabel ? (
                  <Text style={styles.libraryStatusBadgeText} numberOfLines={1}>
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
            {formatShelfItemTime(item, download)}
          </Text>
          {indexState ? (
            <Text style={styles.libraryStatusHint} numberOfLines={2}>
              {indexState.detail}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
});
