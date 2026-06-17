import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  type StyleProp,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { memo, type ReactElement, useCallback } from "react";
import { Image } from "expo-image";
import type {
  SourceDownloadItem,
  SourceShelfItem,
  SourceType,
} from "@lumoralingo/api";

import { buildSourceCoverImageSource } from "../sourceCoverImage";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import {
  formatShelfItemTime,
  getBookMonogram,
  getBookTone,
  getFallbackIcon,
  getShelfIndexPresentation,
  type ShelfIndexPresentation,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";

const getIndexBadgeToneStyle = (tone: ShelfIndexPresentation["tone"]) => {
  if (tone === "warning") return styles.libraryStatusBadgeWarning;
  if (tone === "info") return styles.libraryStatusBadgeInfo;
  return styles.libraryStatusBadgeMuted;
};

type SourceShelfGridProps = {
  activeSourceType?: SourceType;
  contentContainerStyle?: StyleProp<ViewStyle>;
  downloadByItemId: Map<number, SourceDownloadItem>;
  imageAuthToken: string | null;
  isLoading: boolean;
  items: SourceShelfItem[];
  ListHeaderComponent?: ReactElement | null;
  onSelectItem: (item: SourceShelfItem) => void;
};

export function SourceShelfGrid({
  activeSourceType,
  contentContainerStyle,
  downloadByItemId,
  imageAuthToken,
  isLoading,
  items,
  ListHeaderComponent,
  onSelectItem,
}: SourceShelfGridProps) {
  const renderItem = useCallback(
    ({ item }: { item: SourceShelfItem }) => (
      <SourceShelfItemCard
        activeSourceType={activeSourceType}
        download={downloadByItemId.get(item.item_db_id) ?? null}
        imageAuthToken={imageAuthToken}
        item={item}
        onSelectItem={onSelectItem}
      />
    ),
    [activeSourceType, downloadByItemId, imageAuthToken, onSelectItem],
  );

  const renderEmpty = useCallback(
    () =>
      isLoading ? (
        <View style={styles.glassCard} className="items-center px-4 py-6">
          <ActivityIndicator size="small" color={colorTokens.text.primary} />
          <Text className="mt-3 text-sm text-text-muted">
            Loading shelf items...
          </Text>
        </View>
      ) : (
        <View style={styles.emptyCard} className="px-4 py-5">
          <Text className="text-sm text-text-muted">
            No items in this source shelf yet.
          </Text>
        </View>
      ),
    [isLoading],
  );

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => String(item.item_db_id)}
      renderItem={renderItem}
      ListEmptyComponent={renderEmpty}
      ListHeaderComponent={ListHeaderComponent}
      numColumns={2}
      columnWrapperStyle={styles.libraryGridRow}
      contentContainerStyle={[styles.libraryListContent, contentContainerStyle]}
      keyboardShouldPersistTaps="handled"
      removeClippedSubviews={false}
      initialNumToRender={8}
      maxToRenderPerBatch={6}
      updateCellsBatchingPeriod={50}
      windowSize={7}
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
  const tone = getBookTone(item.title);
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const CoverFallbackIcon = getFallbackIcon(activeSourceType);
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
            style={[styles.libraryItemCover, { backgroundColor: tone.cover }]}
          >
            {coverImageUrl ? (
              <Image
                source={buildSourceCoverImageSource(
                  coverImageUrl,
                  imageAuthToken,
                )}
                style={styles.coverMediaFill}
                contentFit="cover"
                cachePolicy="memory-disk"
              />
            ) : (
              <>
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: 14,
                    backgroundColor: tone.spine,
                  }}
                />
                <View
                  className="absolute inset-x-3 top-5 items-center rounded-xl border px-2.5 py-2.5"
                  style={styles.libraryCoverFallbackPanel}
                >
                  <CoverFallbackIcon size={18} color={tone.text} />
                  <Text
                    className="mt-2 text-center text-[10px] font-semibold leading-4"
                    style={{ color: tone.text }}
                    numberOfLines={2}
                  >
                    {item.title}
                  </Text>
                </View>
              </>
            )}

            <View
              style={{
                ...StyleSheet.absoluteFillObject,
                backgroundColor: rgbaToken(
                  colorTokens.action.primaryBgRgb,
                  0.14,
                ),
              }}
            />

            <Text
              className="absolute bottom-3 left-3 text-lg font-bold"
              style={{ color: tone.text }}
            >
              {getBookMonogram(item.title)}
            </Text>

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
