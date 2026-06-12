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
import {
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceType,
} from "@lumoralingo/api";
import {
  BookOpen,
  Check,
  Download,
  Headphones,
  MoreHorizontal,
  ShieldCheck,
  Trash2,
} from "lucide-react-native";
import { buildSourceCoverImageSource } from "../sourceCoverImage";
import {
  coverOverlayActionIconColor,
  coverOverlayActionIconSize,
} from "../coverOverlayActionStyles";
import { resolveSourceShelfCoverUrl } from "../sourceCoverUrl";
import { colorTokens, rgbaToken } from "../../../styles/tokens";
import {
  formatModeLabel,
  formatShelfItemTime,
  getBookMonogram,
  getBookTone,
  getCapabilityRank,
  getDownloadTone,
  getPreferredDownloadMode,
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
  openDownloadMenuItemId: number | null;
  startingDownloadItemIds: Set<number>;
  onDeleteDownload: (downloadId: number) => void;
  onOpenItem: (itemDbId: number, mode: string) => void;
  onStartDownload: (itemDbId: number, mode?: string) => void;
  onToggleDownloadMenu: (itemDbId: number) => void;
  onVerifyDownload: (downloadId: number) => void;
};

export function SourceShelfGrid({
  activeSourceType,
  contentContainerStyle,
  downloadByItemId,
  imageAuthToken,
  isLoading,
  items,
  ListHeaderComponent,
  openDownloadMenuItemId,
  startingDownloadItemIds,
  onDeleteDownload,
  onOpenItem,
  onStartDownload,
  onToggleDownloadMenu,
  onVerifyDownload,
}: SourceShelfGridProps) {
  const renderItem = useCallback(
    ({ item }: { item: SourceShelfItem }) => (
      <SourceShelfItemCard
        activeSourceType={activeSourceType}
        download={downloadByItemId.get(item.item_db_id) ?? null}
        imageAuthToken={imageAuthToken}
        isDownloadMenuOpen={openDownloadMenuItemId === item.item_db_id}
        isStarting={startingDownloadItemIds.has(item.item_db_id)}
        item={item}
        onDeleteDownload={onDeleteDownload}
        onOpenItem={onOpenItem}
        onStartDownload={onStartDownload}
        onToggleDownloadMenu={onToggleDownloadMenu}
        onVerifyDownload={onVerifyDownload}
      />
    ),
    [
      activeSourceType,
      downloadByItemId,
      imageAuthToken,
      onDeleteDownload,
      onOpenItem,
      onStartDownload,
      onToggleDownloadMenu,
      onVerifyDownload,
      openDownloadMenuItemId,
      startingDownloadItemIds,
    ],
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

  const renderHeader = useCallback(
    () => (
      <>
        {ListHeaderComponent}
        {isLoading && items.length > 0 ? (
          <View style={styles.libraryBackgroundBadge} className="mb-3">
            <ActivityIndicator size="small" color={colorTokens.text.muted} />
            <Text className="ml-2 text-xs font-medium text-text-muted">
              Updating shelf in background...
            </Text>
          </View>
        ) : null}
      </>
    ),
    [ListHeaderComponent, isLoading, items.length],
  );

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => String(item.item_db_id)}
      renderItem={renderItem}
      ListEmptyComponent={renderEmpty}
      ListHeaderComponent={renderHeader}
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
  isDownloadMenuOpen: boolean;
  isStarting: boolean;
  item: SourceShelfItem;
  onDeleteDownload: (downloadId: number) => void;
  onOpenItem: (itemDbId: number, mode: string) => void;
  onStartDownload: (itemDbId: number, mode?: string) => void;
  onToggleDownloadMenu: (itemDbId: number) => void;
  onVerifyDownload: (downloadId: number) => void;
};

const SourceShelfItemCard = memo(function SourceShelfItemCard({
  activeSourceType,
  download,
  imageAuthToken,
  isDownloadMenuOpen,
  isStarting,
  item,
  onDeleteDownload,
  onOpenItem,
  onStartDownload,
  onToggleDownloadMenu,
  onVerifyDownload,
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
  const nativeModes = sortedEntries
    .filter(([, capability]) => capability === "native")
    .map(([mode]) => mode);
  const primaryNativeMode = nativeModes[0] ?? null;
  const downloadMode =
    primaryNativeMode ??
    getPreferredDownloadMode(item, activeSourceType) ??
    undefined;
  const hasDownloadableNative = Boolean(
    (item.resources?.native || []).some((resource) =>
      Boolean(resource.download_url && resource.download_url.trim().length > 0),
    ),
  );
  const tone = getBookTone(item.title);
  const isDownloading =
    isStarting ||
    download?.status === "downloading" ||
    download?.status === "queued";
  const needsRetry =
    download?.status === "failed" ||
    download?.status === "missing" ||
    download?.status === "deleted";
  const canTriggerDownload = Boolean(downloadMode) && hasDownloadableNative;
  const canDownloadNow =
    canTriggerDownload && !isDownloading && download?.status !== "completed";
  const coverImageUrl = resolveSourceShelfCoverUrl(item);
  const CoverFallbackIcon =
    activeSourceType === "audiobook" ? Headphones : BookOpen;
  const progressPercent =
    isDownloading && download?.total_bytes && download.total_bytes > 0
      ? Math.min(
          100,
          Math.max(0, (download.progress_bytes / download.total_bytes) * 100),
        )
      : 0;

  return (
    <View
      style={[
        styles.libraryGridCell,
        isDownloadMenuOpen ? styles.libraryGridCellRaised : undefined,
      ]}
    >
      <View style={styles.libraryItemShell} className="p-3">
        <View className="relative">
          <View
            className="overflow-hidden rounded-[20px] border"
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
              <TouchableOpacity
                style={[
                  styles.coverActionButton,
                  download?.status === "completed"
                    ? styles.coverActionButtonCompleted
                    : isDownloading
                      ? styles.coverActionButtonBusy
                      : needsRetry
                        ? styles.subtleWarningChip
                        : undefined,
                ]}
                disabled={!canDownloadNow}
                onPress={() => {
                  if (!downloadMode) return;
                  onStartDownload(item.item_db_id, downloadMode);
                }}
              >
                {isDownloading ? (
                  <ActivityIndicator
                    size="small"
                    color={colorTokens.action.infoBg}
                  />
                ) : download?.status === "completed" ? (
                  <Check
                    size={coverOverlayActionIconSize}
                    color={colorTokens.status.success}
                  />
                ) : (
                  <Download
                    size={coverOverlayActionIconSize}
                    color={coverOverlayActionIconColor}
                  />
                )}
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.libraryMenuButton}
                onPress={() => onToggleDownloadMenu(item.item_db_id)}
              >
                <MoreHorizontal
                  size={coverOverlayActionIconSize}
                  color={coverOverlayActionIconColor}
                />
              </TouchableOpacity>
            </View>

            {progressPercent > 0 ? (
              <View className="absolute inset-x-0 bottom-0">
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${progressPercent}%` },
                    ]}
                  />
                </View>
              </View>
            ) : null}
          </View>

          {isDownloadMenuOpen ? (
            <View style={styles.libraryDownloadMenu} className="p-1.5">
              {download?.last_error ? (
                <Text className="px-2 pb-1 text-xs text-action-destructive-bg">
                  {download.last_error}
                </Text>
              ) : null}

              {canTriggerDownload ? (
                <TouchableOpacity
                  className="flex-row items-center justify-between"
                  style={styles.libraryDownloadMenuItem}
                  disabled={isDownloading}
                  onPress={() => {
                    if (!downloadMode) return;
                    onStartDownload(item.item_db_id, downloadMode);
                  }}
                >
                  <Text className="text-sm text-text-primary">
                    {download?.status === "completed"
                      ? "Re-download"
                      : needsRetry
                        ? "Retry download"
                        : "Download"}
                  </Text>
                  <Download size={14} color={colorTokens.text.primary} />
                </TouchableOpacity>
              ) : null}

              {download ? (
                <>
                  <TouchableOpacity
                    className="flex-row items-center justify-between"
                    style={styles.libraryDownloadMenuItem}
                    onPress={() => onVerifyDownload(download.download_id)}
                  >
                    <Text className="text-sm text-text-secondary">
                      Check file
                    </Text>
                    <ShieldCheck size={14} color={colorTokens.text.muted} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    className="flex-row items-center justify-between"
                    style={styles.libraryDownloadMenuItem}
                    onPress={() => onDeleteDownload(download.download_id)}
                  >
                    <Text className="text-sm text-text-secondary">
                      Delete local file
                    </Text>
                    <Trash2 size={14} color={colorTokens.text.muted} />
                  </TouchableOpacity>
                </>
              ) : null}

              {!download && !canTriggerDownload ? (
                <Text className="px-2 py-1 text-xs text-text-muted">
                  No download actions available.
                </Text>
              ) : null}
            </View>
          ) : null}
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
