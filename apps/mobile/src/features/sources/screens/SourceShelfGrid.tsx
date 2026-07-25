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
import {
  LegendList,
  type ColumnWrapperStyle,
  type LegendListRef,
} from "@legendapp/list/react-native";
import { memo, type ReactElement, useCallback, useEffect, useRef } from "react";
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

  const renderItem = useCallback(
    ({ item }: { item: SourceShelfItem }) => (
      <SourceShelfItemCard
        activeSourceType={activeSourceType}
        download={downloadByItemId.get(item.item_db_id) ?? null}
        imageAuthToken={imageAuthToken}
        item={item}
        onSelectItem={handleSelectItem}
      />
    ),
    [activeSourceType, downloadByItemId, handleSelectItem, imageAuthToken],
  );

  const renderEmpty = useCallback(
    () =>
      isLoading ? (
        <View style={styles.glassCard} className="items-center px-4 py-6">
          <ActivityIndicator size="small" color={colorTokens.text.primary} />
          <Text className="mt-3 text-sm text-text-muted">
            {loadingMessage}
          </Text>
        </View>
      ) : (
        <View style={styles.emptyCard} className="px-4 py-5">
          <Text className="text-sm text-text-muted">
            {emptyMessage}
          </Text>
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
      data={items}
      testID="source-shelf-grid"
      keyExtractor={(item) => String(item.item_db_id)}
      renderItem={renderItem}
      ListEmptyComponent={renderEmpty}
      ListHeaderComponent={ListHeaderComponent}
      numColumns={2}
      columnWrapperStyle={styles.libraryGridRow as ColumnWrapperStyle}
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
