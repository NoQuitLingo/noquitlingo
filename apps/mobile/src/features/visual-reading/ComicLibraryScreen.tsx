import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import {
  deriveVisualReadingCardState,
  sortVisualReadingItems,
} from "@lumoralingo/shared";
import { AlertTriangle, RefreshCw } from "lucide-react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { MobileNavBackdrop } from "../../components/nav/MobileNavBackdrop";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import { mobileRoutes } from "../../navigation/routes";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import { getMobileActionFailureFeedback } from "../../utils/mobileActionFailure";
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
import { isActiveOcrJob } from "./comicOcrJobState";
import { ComicLibraryCard } from "./ComicLibraryParts";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const getComicItemId = (item: ComicCatalogItemWithProgress) =>
  String(item.id || item.filename || "").trim();

const getComicItemSourceId = (item: ComicCatalogItemWithProgress) => {
  const sourceId = String(item.source_id || "").trim();
  if (sourceId) return sourceId;
  const itemId = getComicItemId(item);
  return itemId ? getComicSourceId(itemId) : "";
};

export default function ComicLibraryScreen() {
  const { formatter, t } = useI18n();
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const router = useRouter();
  const { accessToken: imageAuthToken, syncAccessToken: syncImageAuthToken } =
    useComicImageAuthToken();
  const [ocrJobs, setOcrJobs] = useState<
    Record<string, ContentOcrJobResponse | null>
  >({});
  const [startingOcrSourceIds, setStartingOcrSourceIds] = useState<Set<string>>(
    new Set(),
  );
  const comicsQuery = useQuery({
    queryKey: ["mobile-visual-reading", "comic-catalog"],
    queryFn: fetchComicCatalogWithProgress,
    staleTime: 30_000,
  });

  const items = useMemo(
    () => sortVisualReadingItems(comicsQuery.data || [], formatter.compare),
    [comicsQuery.data, formatter],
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
      void syncImageAuthToken();
      void comicsQuery.refetch();
    }, [comicsQuery.refetch, syncImageAuthToken]),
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
          deriveVisualReadingCardState(item) === "continue"
            ? "resume_comic"
            : "open_comic",
        source_type: "comic",
        content_id: itemId,
        attributes: { card_state: deriveVisualReadingCardState(item) },
      });
      router.push(mobileRoutes.comicReader(itemId) as never);
    },
    [router],
  );

  const startOcrJob = useCallback(
    async (item: ComicCatalogItemWithProgress) => {
      const itemId = getComicItemId(item);
      const sourceId = getComicItemSourceId(item);
      if (!itemId || !sourceId) return;
      setStartingOcrSourceIds((previous) => new Set(previous).add(sourceId));
      try {
        const job = await startComicOcrItemJob(sourceId, item.title);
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
    },
    [],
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
      style={surfaces.page}
    >
      <MobileNavBackdrop />
      <View className="flex-1 px-5 pt-4">
        <TouchableOpacity
          className="mb-4 self-start flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => router.back()}
        >
          <BackArrowIcon size={14} color={colors.text.secondary} />
          <Text className="text-text-secondary ms-1.5 text-xs font-bold uppercase">
            {t("common:actions.back")}
          </Text>
        </TouchableOpacity>

        <View className="mb-5">
          <View className="flex-row items-center justify-between gap-3">
            <View
              className="self-start rounded-full border border-border-default bg-surface-raised px-3 py-1"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] font-bold uppercase">
                {t("content:comic.visualReading")}
              </Text>
            </View>
            <TouchableOpacity
              className="flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
              style={nativeWindFallbacks.borderDefault}
              onPress={retryCatalogLoad}
            >
              <RefreshCw size={13} color={colors.text.secondary} />
              <Text className="text-text-secondary ml-1.5 text-[10px] font-bold uppercase">
                {t("common:actions.refresh")}
              </Text>
            </TouchableOpacity>
          </View>
          <Text className="text-text-primary mt-3 text-3xl font-bold tracking-tight">
            {t("content:comic.title")}
          </Text>
          <Text className="text-text-muted mt-2 text-sm leading-6">
            {t("content:comic.mobileLibraryDescription")}
          </Text>
        </View>

        {comicsQuery.isLoading && !comicsQuery.data ? (
          <View
            className="rounded-2xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <ActivityIndicator size="small" color={colors.text.primary} />
            <Text className="text-text-muted mt-3 text-center text-xs">
              {t("content:comic.loadingLocal")}
            </Text>
          </View>
        ) : comicsQuery.error ? (
          <View
            className="rounded-2xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-base font-bold">
              {t("content:comic.visualReadingUnavailable")}
            </Text>
            <Text className="text-text-muted mt-2 text-xs leading-5">
              {
                getMobileActionFailureFeedback(comicsQuery.error, {
                  titleDescriptor: describeMessage(
                    "content:comic.visualReadingUnavailable",
                  ),
                  messageDescriptor: describeMessage(
                    "content:comic.mobileLibraryFailed",
                  ),
                }).message
              }
            </Text>
            <TouchableOpacity
              className="mt-4 self-start flex-row items-center rounded-full border border-border-default bg-surface-raised px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={retryCatalogLoad}
            >
              <RefreshCw size={13} color={colors.text.secondary} />
              <Text className="text-text-secondary ml-1.5 text-xs font-bold uppercase">
                {t("common:actions.retry")}
              </Text>
            </TouchableOpacity>
          </View>
        ) : items.length === 0 ? (
          <View
            className="rounded-3xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-lg font-bold">
              {t("content:comic.empty")}
            </Text>
            <Text className="text-text-muted mt-2 text-sm leading-6">
              {t("content:comic.mobileAddHint")}
            </Text>
          </View>
        ) : (
          <FlatList
            data={items}
            keyExtractor={(item, index) =>
              getComicItemId(item) || `comic-${index}`
            }
            renderItem={({ item }) => {
              const sourceId = getComicItemSourceId(item);
              return (
                <ComicLibraryCard
                  item={item}
                  imageAuthToken={imageAuthToken}
                  ocrJob={sourceId ? ocrJobs[sourceId] : null}
                  isStartingOcrJob={
                    sourceId ? startingOcrSourceIds.has(sourceId) : false
                  }
                  onOpen={openComic}
                  onStartOcrJob={startOcrJob}
                />
              );
            }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 120 }}
            ListHeaderComponent={
              <Text className="text-text-muted mb-3 text-xs font-semibold">
                {t("content:comic.mobileSummary", {
                  continueCount: formatter.formatNumber(continueCount),
                  completed: formatter.formatNumber(completedCount),
                  attention: formatter.formatNumber(problemCount),
                })}
              </Text>
            }
            ListFooterComponent={
              problemCount > 0 ? (
                <View
                  className="mb-6 mt-1 flex-row rounded-2xl border border-border-default bg-surface-raised p-3"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <AlertTriangle size={15} color={colors.text.secondary} />
                  <Text className="text-text-muted ml-2 flex-1 text-xs leading-5">
                    {t("content:comic.problemHint")}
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
