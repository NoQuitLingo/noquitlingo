import { useCallback } from "react";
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
  type ComicCatalogItemWithProgress,
} from "./comicApi";
import { formatComicPageLabel, getBoundedComicPageIndex } from "./comicReaderState";
import { useComicImageAuthToken } from "./useComicImageAuthToken";

const ICON_COLOR = "#4b5563";

const styles = StyleSheet.create({
  coverFallback: {
    backgroundColor: rgbaToken("184, 198, 214", 0.16),
  },
  problemBadge: {
    backgroundColor: rgbaToken(colorTokens.semantic.warningRgb, 0.1),
    borderColor: rgbaToken(colorTokens.semantic.warningRgb, 0.35),
  },
  progressTrack: {
    backgroundColor: colorTokens.bg.elevated,
  },
  progressFill: {
    backgroundColor: colorTokens.accent.primaryHex,
  },
});

const getComicItemId = (item: ComicCatalogItemWithProgress) =>
  String(item.id || item.filename || "").trim();

const getComicTitle = (item: ComicCatalogItemWithProgress) =>
  String(item.title || item.filename || "Untitled comic").trim();

const getComicFormatLabel = (item: ComicCatalogItemWithProgress) =>
  String(item.format || "zip").trim().toUpperCase();

const getComicProblemText = (item: ComicCatalogItemWithProgress) => {
  const metadata = item.metadata;
  if (metadata && typeof metadata.error === "string") return metadata.error;
  if (Number(item.page_count || 0) <= 0) {
    return "No readable image pages were found in this archive.";
  }
  return null;
};

const getComicProgressInfo = (item: ComicCatalogItemWithProgress) => {
  const pageCount = Number(item.page_count || 0);
  const anchor = item.progress?.anchor;
  if (pageCount <= 0 || anchor?.kind !== "page") return null;
  const index = getBoundedComicPageIndex(anchor.index, pageCount);
  return {
    label: formatComicPageLabel(index, pageCount),
    percent: Math.max(0, Math.min(100, Math.round(((index + 1) / pageCount) * 100))),
  };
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
  const problemText = getComicProblemText(item);
  const progress = getComicProgressInfo(item);
  const coverUrl = resolveAssetUrl(item.thumbnail_url);
  const imageSource = buildComicImageSource(coverUrl, imageAuthToken);
  const canOpen = Boolean(itemId) && !problemText;

  return (
    <TouchableOpacity
      activeOpacity={canOpen ? 0.82 : 1}
      className="mb-3 rounded-3xl border bg-bg-surface p-3"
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
                  : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`}
              </Text>
            </View>
            <View
              className="rounded-full border px-2 py-1"
              style={problemText ? styles.problemBadge : nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-secondary text-[10px] font-bold uppercase">
                {problemText ? "Problem" : getComicFormatLabel(item)}
              </Text>
            </View>
          </View>

          <Text className="text-text-muted mt-3 text-xs leading-5" numberOfLines={2}>
            {problemText || "Image-based stories and comics with saved page progress."}
          </Text>

          {progress ? (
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
              Open reader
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
        event_name: "visual_reading_open_comic",
        module: "visual_reading",
        action: "open_comic",
        source_type: "comic",
        content_id: itemId,
      });
      router.push(mobileRoutes.comicReader(itemId) as never);
    },
    [router],
  );

  const items = comicsQuery.data || [];

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-bg-base"
      style={surfaceStyles.page}
    >
      <MobileNavBackdrop />
      <View className="flex-1 px-5 pt-4">
        <TouchableOpacity
          className="mb-4 self-start flex-row items-center rounded-full border border-border-default bg-bg-surface px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => router.back()}
        >
          <ArrowLeft size={14} color={ICON_COLOR} />
          <Text className="text-text-secondary ml-1.5 text-xs font-bold uppercase">
            Back
          </Text>
        </TouchableOpacity>

        <View className="mb-5">
          <View
            className="self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-muted text-[10px] font-bold uppercase">
              Visual Reading
            </Text>
          </View>
          <Text className="text-text-primary mt-3 text-3xl font-bold tracking-tight">
            Comics
          </Text>
          <Text className="text-text-muted mt-2 text-sm leading-6">
            ZIP/CBZ image stories with shared Web and Mobile page progress.
          </Text>
        </View>

        {comicsQuery.isLoading && !comicsQuery.data ? (
          <View
            className="rounded-2xl border border-border-default bg-bg-surface p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <ActivityIndicator size="small" color="#1b1f24" />
            <Text className="text-text-muted mt-3 text-center text-xs">
              Loading local comics...
            </Text>
          </View>
        ) : comicsQuery.error ? (
          <View
            className="rounded-2xl border border-border-default bg-bg-surface p-5"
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
              className="mt-4 self-start flex-row items-center rounded-full border border-border-default bg-bg-elevated px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => void comicsQuery.refetch()}
            >
              <RefreshCw size={13} color={ICON_COLOR} />
              <Text className="text-text-secondary ml-1.5 text-xs font-bold uppercase">
                Retry
              </Text>
            </TouchableOpacity>
          </View>
        ) : items.length === 0 ? (
          <View
            className="rounded-3xl border border-border-default bg-bg-surface p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-lg font-bold">
              No comics yet
            </Text>
            <Text className="text-text-muted mt-2 text-sm leading-6">
              Add ZIP or CBZ comics to the local Visual Reading library on your backend.
              Remote comic sources and extra formats are not part of this phase.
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
            ListFooterComponent={
              items.some((item) => getComicProblemText(item)) ? (
                <View className="mb-6 mt-1 flex-row rounded-2xl border border-border-default bg-bg-elevated p-3" style={nativeWindFallbacks.borderDefault}>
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
