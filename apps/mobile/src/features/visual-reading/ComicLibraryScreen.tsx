import { useCallback, useEffect, useMemo, useState } from "react";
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
import { ArrowLeft, AlertTriangle, RefreshCw, ScanText } from "lucide-react-native";

import { MobileNavBackdrop } from "../../components/nav/MobileNavBackdrop";
import { mobileRoutes } from "../../navigation/routes";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../styles/surfaces";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { resolveAssetUrl, titleGlyph } from "../../utils/navHelpers";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import { buildComicImageSource } from "./comicAssetUrl";
import { getComicSourceId } from "./comicReaderState";
import {
  fetchComicCatalogWithProgress,
  getComicOcrItemJob,
  refreshVisualReadingIndex,
  startComicOcrItemJob,
  type ComicCatalogItemWithProgress,
  type ContentOcrJobResponse,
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

const getComicItemSourceId = (item: ComicCatalogItemWithProgress) => {
  const sourceId = String(item.source_id || "").trim();
  if (sourceId) return sourceId;
  const itemId = getComicItemId(item);
  return itemId ? getComicSourceId(itemId) : "";
};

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

const isActiveOcrJob = (job?: ContentOcrJobResponse | null) =>
  job?.status === "queued" || job?.status === "processing";

const getOcrJobLabel = (job?: ContentOcrJobResponse | null) => {
  if (!job) return "OCR whole comic";
  if (job.status === "queued") return "OCR queued";
  if (job.status === "processing") return `OCR ${Math.round(job.progress_percent || 0)}%`;
  if (job.status === "completed") return "OCR ready";
  if (job.status === "failed") return "OCR failed";
  if (job.status === "cancelled") return "OCR cancelled";
  return "OCR whole comic";
};

function ComicLibraryCard({
  item,
  imageAuthToken,
  ocrJob,
  isStartingOcrJob,
  onOpen,
  onStartOcrJob,
}: {
  item: ComicCatalogItemWithProgress;
  imageAuthToken: string | null;
  ocrJob?: ContentOcrJobResponse | null;
  isStartingOcrJob?: boolean;
  onOpen: (item: ComicCatalogItemWithProgress) => void;
  onStartOcrJob: (item: ComicCatalogItemWithProgress) => void;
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
  const isOcrBusy = Boolean(isStartingOcrJob) || isActiveOcrJob(ocrJob);
  const ocrProgressPercent = Math.max(0, Math.min(100, Math.round(ocrJob?.progress_percent || 0)));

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
            <View className="mt-auto pt-3">
              <Text className="text-text-primary text-xs font-bold uppercase">
                {getActionLabel(state)}
              </Text>
              <TouchableOpacity
                accessibilityLabel={`Start OCR for ${title}`}
                className="mt-2 flex-row items-center self-start rounded-full border border-border-default bg-surface-raised px-3 py-2"
                style={nativeWindFallbacks.borderDefault}
                disabled={isOcrBusy}
                onPress={(event) => {
                  event.stopPropagation();
                  onStartOcrJob(item);
                }}
              >
                {isOcrBusy ? (
                  <ActivityIndicator size="small" color={ICON_COLOR} />
                ) : (
                  <ScanText size={13} color={ICON_COLOR} />
                )}
                <Text className="text-text-secondary ml-1.5 text-[10px] font-bold uppercase">
                  {getOcrJobLabel(ocrJob)}
                </Text>
              </TouchableOpacity>
              {ocrJob ? (
                <View className="mt-2">
                  <View className="h-1.5 overflow-hidden rounded-full" style={styles.progressTrack}>
                    <View
                      className="h-full rounded-full"
                      style={[
                        styles.progressFill,
                        { width: `${Math.max(ocrProgressPercent, isOcrBusy ? 4 : 0)}%` },
                      ]}
                    />
                  </View>
                  <Text className="text-text-muted mt-1 text-[10px]">
                    {ocrJob.ready_targets} ready · {ocrJob.no_text_targets} no text · {ocrJob.failed_targets} failed
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
}

export default function ComicLibraryScreen() {
  const router = useRouter();
  const { accessToken: imageAuthToken } = useComicImageAuthToken();
  const [ocrJobs, setOcrJobs] = useState<Record<string, ContentOcrJobResponse | null>>(
    {},
  );
  const [startingOcrSourceIds, setStartingOcrSourceIds] = useState<Set<string>>(
    new Set(),
  );
  const comicsQuery = useQuery({
    queryKey: ["mobile-visual-reading", "comic-catalog"],
    queryFn: fetchComicCatalogWithProgress,
    staleTime: 30_000,
  });

  const items = useMemo(
    () => sortVisualReadingItems(comicsQuery.data || []),
    [comicsQuery.data],
  );
  const sourceIds = useMemo(
    () =>
      Array.from(
        new Set(
          items
            .map(getComicItemSourceId)
            .filter((sourceId): sourceId is string => Boolean(sourceId)),
        ),
      ),
    [items],
  );

  const refreshOcrJobs = useCallback(async () => {
    if (sourceIds.length === 0) return;
    const entries = await Promise.all(
      sourceIds.map(async (sourceId) => {
        try {
          const response = await getComicOcrItemJob(sourceId);
          return [sourceId, response.job ?? null] as const;
        } catch {
          return [sourceId, null] as const;
        }
      }),
    );
    setOcrJobs((previous) => {
      const next = { ...previous };
      entries.forEach(([sourceId, job]) => {
        next[sourceId] = job;
      });
      return next;
    });
  }, [sourceIds]);

  useEffect(() => {
    void refreshOcrJobs();
  }, [refreshOcrJobs]);

  useEffect(() => {
    const hasActiveJob = Object.values(ocrJobs).some(isActiveOcrJob);
    if (!hasActiveJob) return;
    const timerId = setInterval(() => {
      void refreshOcrJobs();
    }, 2_000);
    return () => clearInterval(timerId);
  }, [ocrJobs, refreshOcrJobs]);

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

  const startOcrJob = useCallback(async (item: ComicCatalogItemWithProgress) => {
    const itemId = getComicItemId(item);
    const sourceId = getComicItemSourceId(item);
    if (!itemId || !sourceId) return;
    setStartingOcrSourceIds((previous) => new Set(previous).add(sourceId));
    try {
      const job = await startComicOcrItemJob(sourceId);
      setOcrJobs((previous) => ({ ...previous, [sourceId]: job }));
      trackEvent({
        event_name: "visual_reading_start_comic_ocr_job",
        module: "visual_reading",
        action: "start_comic_ocr_job",
        source_type: "comic",
        content_id: itemId,
        attributes: { status: job.status, total_targets: job.total_targets },
      });
    } finally {
      setStartingOcrSourceIds((previous) => {
        const next = new Set(previous);
        next.delete(sourceId);
        return next;
      });
    }
  }, []);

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
            renderItem={({ item }) => {
              const sourceId = getComicItemSourceId(item);
              return (
                <ComicLibraryCard
                  item={item}
                  imageAuthToken={imageAuthToken}
                  ocrJob={sourceId ? ocrJobs[sourceId] : null}
                  isStartingOcrJob={sourceId ? startingOcrSourceIds.has(sourceId) : false}
                  onOpen={openComic}
                  onStartOcrJob={startOcrJob}
                />
              );
            }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 120 }}
            ListHeaderComponent={
              <Text className="text-text-muted mb-3 text-xs font-semibold">
                {continueCount} continue, {completedCount} completed, {problemCount} needing attention
              </Text>
            }
            ListFooterComponent={
              problemCount > 0 ? (
                <View
                  className="mb-6 mt-1 flex-row rounded-2xl border border-border-default bg-surface-raised p-3"
                  style={nativeWindFallbacks.borderDefault}
                >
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
