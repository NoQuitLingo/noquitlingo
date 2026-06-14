import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  type StyleProp,
  Text,
  TouchableOpacity,
  View,
  type ViewStyle,
} from "react-native";
import { memo, type ReactNode, useCallback } from "react";
import { Image } from "expo-image";
import type {
  SourceDownloadItem,
  SourceShelfItem,
  SourceType,
} from "@lumoralingo/api";
import { Check, MoreHorizontal } from "lucide-react-native";

import { buildSourceCoverImageSource } from "../sourceCoverImage";
import {
  coverOverlayActionIconColor,
  coverOverlayActionIconSize,
} from "../coverOverlayActionStyles";
import { resolveSourceListCoverUrl } from "../sourceCoverUrl";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import {
  formatModeLabel,
  formatShelfItemTime,
  getBookMonogram,
  getBookTone,
  getCapabilityRank,
  getDownloadTone,
  getFallbackIcon,
} from "./SourcesScreen.helpers";
import { styles } from "./SourcesScreen.styles";

type SourceShelfGridProps = {
  activeSourceType?: SourceType;
  contentContainerStyle?: StyleProp<ViewStyle>;
  downloadByItemId: Map<number, SourceDownloadItem>;
  imageAuthToken: string | null;
  isLoading: boolean;
  items: SourceShelfItem[];
  ListHeaderComponent?: ReactNode;
  onOpenItem: (itemDbId: number, mode: string) => void;
};

export function SourceShelfGrid({
  activeSourceType,
  contentContainerStyle,
  downloadByItemId,
  imageAuthToken,
  isLoading,
  items,
  ListHeaderComponent,
  onOpenItem,
}: SourceShelfGridProps) {
  const renderItem = useCallback(
    ({ item }: { item: SourceShelfItem }) => (
      <SourceShelfItemCard
        activeSourceType={activeSourceType}
        download={downloadByItemId.get(item.item_db_id) ?? null}
        imageAuthToken={imageAuthToken}
        item={item}
        onOpenItem={onOpenItem}
      />
    ),
    [activeSourceType, downloadByItemId, imageAuthToken, onOpenItem],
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
      ListHeaderComponent={ListHeaderComponent ? () => <>{ListHeaderComponent}</> : undefined}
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
  onOpenItem: (itemDbId: number, mode: string) => void;
};

const SourceShelfItemCard = memo(function SourceShelfItemCard({
  activeSourceType,
  download,
  imageAuthToken,
  item,
  onOpenItem,
}: SourceShelfItemCardProps) {
  const sortedEntries = Object.entries(item.mode_capabilities ?? {}).sort(
    (a, b) => {
      const rankDiff = getCapabilityRank(b[1]) - getCapabilityRank(a[1]);
      if (rankDiff !== 0) return rankDiff;
      return a[0].localeCompare(b[0]);
    },
  );
  const actionableEntries = sortedEntries.filter(
    ([, capability]) => capability !== "unsupported",
  );
  const tone = getBookTone(item.title);
  const coverImageUrl = resolveSourceListCoverUrl(item);
  const CoverFallbackIcon = getFallbackIcon(activeSourceType);

  return (
    <View style={styles.libraryGridCell}>
      <View style={styles.libraryItemShell} className="p-3">
        <View className="relative">
          <View
            className="overflow-hidden rounded-[20px] border"
            style={[styles.libraryItemCover, { backgroundColor: tone.cover }]}
          >
            {coverImageUrl ? (
              <Image
                source={buildSourceCoverImageSource(coverImageUrl, imageAuthToken)}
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
                  className="absolute inset-x-4 top-6 items-center rounded-xl border px-3 py-3"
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
                backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.14),
              }}
            />

            <Text
              className="absolute bottom-3 left-3 text-lg font-bold"
              style={{ color: tone.text }}
            >
              {getBookMonogram(item.title)}
            </Text>

            {download ? (
              <View
                className="absolute left-3 top-3 rounded-full border px-2.5 py-1"
                style={styles.libraryStatusBadge}
              >
                <Text
                  className={`text-[10px] font-semibold uppercase ${getDownloadTone(download.status)}`}
                >
                  {download.status}
                </Text>
              </View>
            ) : null}

            <View style={styles.libraryCoverButtonRow}>
              <View
                style={[
                  styles.coverActionButton,
                  download?.status === "completed"
                    ? styles.coverActionButtonCompleted
                    : undefined,
                ]}
              >
                {download?.status === "completed" ? (
                  <Check
                    size={coverOverlayActionIconSize}
                    color={colorTokens.status.success}
                  />
                ) : (
                  <MoreHorizontal
                    size={coverOverlayActionIconSize}
                    color={coverOverlayActionIconColor}
                  />
                )}
              </View>
            </View>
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

          <Text className="mt-3 text-[11px] font-semibold uppercase tracking-[1px] text-text-muted">
            Open In
          </Text>
          {actionableEntries.length > 0 ? (
            <View className="mt-2 flex-row flex-wrap gap-1.5">
              {actionableEntries.map(([mode, capability]) => (
                <TouchableOpacity
                  key={`${item.item_db_id}-${mode}`}
                  className="rounded-full border px-2.5 py-1"
                  style={
                    capability === "native"
                      ? styles.modeChipNative
                      : styles.modeChipFallback
                  }
                  onPress={() => onOpenItem(item.item_db_id, mode)}
                >
                  <Text
                    className={`text-[10px] font-semibold ${
                      capability === "native"
                        ? "text-text-primary"
                        : "text-text-secondary"
                    }`}
                    numberOfLines={1}
                  >
                    {formatModeLabel(mode)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : (
            <Text className="mt-1 text-xs text-text-muted">
              No available mode.
            </Text>
          )}
        </View>
      </View>
    </View>
  );
});
