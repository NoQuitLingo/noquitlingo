import { useCallback, useMemo } from "react";
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Image } from "expo-image";
import { useQuery } from "@tanstack/react-query";
import {
  deriveVisualReadingCardState,
  getVisualReadingProblemText,
  getVisualReadingProgressInfo,
  sortVisualReadingItems,
  type VisualReadingCardState,
} from "@lumoralingo/shared";
import { ArrowLeft, AlertTriangle, RefreshCw } from "lucide-react-native";

import { MobileNavBackdrop } from "../../components/nav/MobileNavBackdrop";
import { mobileRoutes } from "../../navigation/routes";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../styles/surfaces";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { resolveAssetUrl, titleGlyph } from "../../utils/navHelpers";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import { buildComicImageSource } from "./comicAssetUrl";
import {
  fetchComicCatalogWithProgress,
  refreshVisualReadingIndex,
  type ComicCatalogItemWithProgress,
} from "./comicApi";
import { useComicImageAuthToken } from "./useComicImageAuthToken";

const ICON_COLOR = colorTokens.text.secondary;

const styles = StyleSheet.create({
  coverFallback: {
    backgroundColor: rgbaToken(colorTokens.action.secondaryBgRgb, 0.16),
  },
  problemBadge: {
    backgroundColor: rgbaToken(colorTokens.status.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.status.warningRgb, 0.35),
  },
  progressTrack: {
    backgroundColor: colorTokens.surface.raised,
  },
  progressFill: {
    backgroundColor: colorTokens.action.primaryBg,
  },
});

const getComicItemId = (item: ComicCatalogItemWithProgress) =>
  String(item.id || item.filename || "").trim();

const getComicTitle = (item: ComicCatalogItemWithProgress) =>
  String(item.title || item.filename || "Untitled comic").trim();

const getComicFormatLabel = (item: ComicCatalogItemWithProgress) =>
  String(item.format || "zip").trim().toUpperCase();

const stateLabel: Record<VisualReadingCardState, string> = {
  continue: "Continue",
  new: "New",
  completed: "Completed",
  unreadable: "Unreadable",
};

const getActionLabel = (state: VisualReadingCardState) =>
  state === "completed" ? "Reread" : state === "continue" ? "Resume" : "Start reader";

const getProblemCopy = (item: ComicCatalogItemWithProgress) => {
  const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
  const parts = [
    getVisualReadingProblemText(item),
    typeof metadata.problem_detail === "string" ? metadata.problem_detail : null,
    typeof metadata.recommended_action === "string" ? metadata.recommended_action : null,
  ];
  return [...new Set(parts.filter((part): part is string => Boolean(part?.trim())))].join(" · ");
};

function ComicLibraryCard({
  item,
  imageAuthToken,
  onOpen,
}: {
  item: ComicCatalogItemWithProgress;
  imageAuthToken: string | null;
  onOpen: (item: ComicCatalogItemWithProgress) => void;
}) {
  const title = getComicTitle(item);
  const itemId = getComicItemId(item);
  const pageCount = Number(item.page_count || 0);
  const state = deriveVisualReadingCardState(item);
  const problemText = getProblemCopy(item);
  const progress = getVisualReadingProgressInfo(item);
  const coverUrl = resolveAssetUrl(item.thumbnail_url);
  const imageSource = buildComicImageSource(coverUrl, imageAuthToken);
  const canOpen = Boolean(itemId) && state !== "unreadable";

  return (
    <TouchableOpacity
      activeOpacity={canOpen ? 0.82 : 1}
      className="mb-3 rounded-3xl border bg-surface-card p-3"
      style={[surfaceStyles.card, nativeWindFallbacks.borderDefault]}
      onPress={() => {
        if (canOpen) onOpen(item);
      }}
    >
      <View className="flex-row gap-3">
        <View className="h-32 w-24 overflow-hidden rounded-2xl" style={styles.coverFallback}>
          {imageSource ? (
            <Image source={imageSource} style={StyleSheet.absoluteFill} contentFit="cover" />
          ) : (
            <View className="flex-1 items-center justify-center px-2">
              <Text className="text-text-primary text-xl font-bold">
                {titleGlyph(title)}
              </Text>
            </View>
          )}
        </View>

        <View className="min-w-0 flex-1 py-1">
          <View className="flex-row items-start justify-between gap-2">
            <View className="min-w-0 flex-1">
              <Text className="text-text-primary text-base font-bold" numberOfLines={2}>
                {title}
              </Text>
              <Text className="text-text-muted mt-1 text-xs" numberOfLines={1}>
                {problemText
                  ? "Unreadable archive"
                  : state === "completed"
                    ? "Completed"
                  : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`}
              </Text>
            </View>
            <View
              className="rounded-full border px-2 py-1"
              style={problemText ? styles.problemBadge : nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-secondary text-[10px] font-bold uppercase">
                {stateLabel[state]}
              </Text>
            </View>
          </View>

          <Text className="text-text-muted mt-3 text-xs leading-5" numberOfLines={2}>
            {problemText || progress?.label || `${getComicFormatLabel(item)} comic`}
          </Text>

          {progress && state === "continue" ? (
            <View className="mt-3">
              <View className="flex-row items-center justify-between">
                <Text className="text-text-secondary text-[11px] font-bold uppercase">
                  {progress.label}
                </Text>
                <Text className="text-text-muted text-[11px] font-semibold">
                  {progress.percent}%
                </Text>
              </View>
              <View className="mt-1 h-1.5 overflow-hidden rounded-full" style={styles.progressTrack}>
                <View
                  className="h-full rounded-full"
                  style={[styles.progressFill, { width: `${Math.max(progress.percent, 4)}%` }]}
                />
              </View>
            </View>
          ) : null}

          {canOpen ? (
            <Text className="text-text-primary mt-auto pt-3 text-xs font-bold uppercase">
              {getActionLabel(state)}
            </Text>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
}

export default function ComicLibraryScreen() {
  const router = useRouter();
  const { accessToken: imageAuthToken } = useComicImageAuthToken();
  const comicsQuery = useQuery({
    queryKey: ["mobile-visual-reading", "comic-catalog"],
    queryFn: fetchComicCatalogWithProgress,
    staleTime: 30_000,
  });

  useFocusEffect(
    useCallback(() => {
      trackScreenView("visual_reading_library");
      void comicsQuery.refetch();
    }, [comicsQuery.refetch]),
  );

  const openComic = useCallback(
    (item: ComicCatalogItemWithProgress) => {
      const itemId = getComicItemId(item);
      if (!itemId) return;
      trackEvent({
        event_name:
          deriveVisualReadingCardState(item) === "continue"
            ? "visual_reading_resume_comic"
            : "visual_reading_open_comic",
        module: "visual_reading",
        action:
          deriveVisualReadingCardState(item) === "continue" ? "resume_comic" : "open_comic",
        source_type: "comic",
        content_id: itemId,
        attributes: { card_state: deriveVisualReadingCardState(item) },
      });
      router.push(mobileRoutes.comicReader(itemId) as never);
    },
    [router],
  );

  const items = useMemo(
    () => sortVisualReadingItems(comicsQuery.data || []),
    [comicsQuery.data],
  );
  const continueCount = items.filter(
    (item) => deriveVisualReadingCardState(item) === "continue",
  ).length;
  const completedCount = items.filter(
    (item) => deriveVisualReadingCardState(item) === "completed",
  ).length;
  const problemCount = items.filter(
    (item) => deriveVisualReadingCardState(item) === "unreadable",
  ).length;

  const retryCatalogLoad = useCallback(() => {
    trackEvent({
      event_name: "visual_reading_retry_catalog_load",
      module: "visual_reading",
      action: "retry_catalog_load",
      source_type: "comic",
      content_id: "visual-reading",
    });
    void (async () => {
      try {
        await refreshVisualReadingIndex();
      } finally {
        await comicsQuery.refetch();
      }
    })();
  }, [comicsQuery.refetch]);

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <MobileNavBackdrop />
      <View className="flex-1 px-5 pt-4">
        <TouchableOpacity
          className="mb-4 self-start flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => router.back()}
        >
          <ArrowLeft size={14} color={ICON_COLOR} />
          <Text className="text-text-secondary ml-1.5 text-xs font-bold uppercase">
            Back
          </Text>
        </TouchableOpacity>

        <View className="mb-5">
          <View className="flex-row items-center justify-between gap-3">
            <View
              className="self-start rounded-full border border-border-default bg-surface-raised px-3 py-1"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] font-bold uppercase">
                Visual Reading
              </Text>
            </View>
            <TouchableOpacity
              className="flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
              style={nativeWindFallbacks.borderDefault}
              onPress={retryCatalogLoad}
            >
              <RefreshCw size={13} color={ICON_COLOR} />
              <Text className="text-text-secondary ml-1.5 text-[10px] font-bold uppercase">
                Refresh
              </Text>
            </TouchableOpacity>
          </View>
          <Text className="text-text-primary mt-3 text-3xl font-bold tracking-tight">
            Comics
          </Text>
          <Text className="text-text-muted mt-2 text-sm leading-6">
            CBZ, ZIP, CBR, RAR, and image-page EPUB stories with shared Web and Mobile page progress.
          </Text>
        </View>

        {comicsQuery.isLoading && !comicsQuery.data ? (
          <View
            className="rounded-2xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <ActivityIndicator size="small" color={colorTokens.text.primary} />
            <Text className="text-text-muted mt-3 text-center text-xs">
              Loading local comics...
            </Text>
          </View>
        ) : comicsQuery.error ? (
          <View
            className="rounded-2xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-base font-bold">
              Visual Reading unavailable
            </Text>
            <Text className="text-text-muted mt-2 text-xs leading-5">
              {comicsQuery.error instanceof Error
                ? comicsQuery.error.message
                : "Please retry."}
            </Text>
            <TouchableOpacity
              className="mt-4 self-start flex-row items-center rounded-full border border-border-default bg-surface-raised px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={retryCatalogLoad}
            >
              <RefreshCw size={13} color={ICON_COLOR} />
              <Text className="text-text-secondary ml-1.5 text-xs font-bold uppercase">
                Retry
              </Text>
            </TouchableOpacity>
          </View>
        ) : items.length === 0 ? (
          <View
            className="rounded-3xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-lg font-bold">
              No comics yet
            </Text>
            <Text className="text-text-muted mt-2 text-sm leading-6">
              Add CBZ, ZIP, CBR, RAR, or image-page EPUB files to the local Visual Reading library on your backend, then refresh to scan them.
            </Text>
          </View>
        ) : (
            <FlatList
              data={items}
            keyExtractor={(item, index) => getComicItemId(item) || `comic-${index}`}
            renderItem={({ item }) => (
              <ComicLibraryCard
                item={item}
                imageAuthToken={imageAuthToken}
                onOpen={openComic}
              />
            )}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 120 }}
            ListHeaderComponent={
              <Text className="text-text-muted mb-3 text-xs font-semibold">
                {continueCount} continue, {completedCount} completed, {problemCount} needing attention
              </Text>
            }
            ListFooterComponent={
              problemCount > 0 ? (
                <View className="mb-6 mt-1 flex-row rounded-2xl border border-border-default bg-surface-raised p-3" style={nativeWindFallbacks.borderDefault}>
                  <AlertTriangle size={15} color={ICON_COLOR} />
                  <Text className="text-text-muted ml-2 flex-1 text-xs leading-5">
                    Problem cards stay visible so archive issues are easy to find.
                  </Text>
                </View>
              ) : null
            }
          />
        )}
      </View>
    </SafeAreaView>
  );
}
