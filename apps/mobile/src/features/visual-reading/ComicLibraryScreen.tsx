import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  FlatList,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { authFetch, authService } from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  deriveVisualReadingCardState,
  sortVisualReadingItems,
  useComicLibraryReadModel,
} from "@lumoralingo/shared";
import { AlertTriangle, RefreshCw } from "lucide-react-native";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { LibraryCategoryNav } from "../../components/library/LibraryCategoryNav";
import { MobileNavBackdrop } from "../../components/nav/MobileNavBackdrop";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import { showRefreshNotice } from "../../components/ui/nativeNotice";
import { mobileRoutes } from "../../navigation/routes";
import { trackEvent, trackScreenView } from "../../utils/analyticsTracker";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { useManualRefresh } from "../../hooks/useManualRefresh";
import { getComicSourceId } from "./comicReaderState";
import {
  refreshVisualReadingIndex,
  type ComicCatalogItemWithProgress,
} from "./comicApi";
import { useComicImageAuthToken } from "./useComicImageAuthToken";
import { useComicOcrItemJobs } from "../nav/useComicOcrItemJobs";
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
  const { formatter, t, locale } = useI18n();
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const router = useRouter();
  const { accessToken: imageAuthToken, syncAccessToken: syncImageAuthToken } =
    useComicImageAuthToken();
  const library = useComicLibraryReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
  });
  const { refresh } = library.actions;
  const manualRefresh = useManualRefresh(
    refresh,
    getMobileClientCache().getScope(),
    () => showRefreshNotice(describeMessage("common:refreshFailures.library")),
  );
  const hasFocused = useRef(false);
  const indexRefreshPending = useRef<object | null>(null);
  useEffect(
    () => () => {
      indexRefreshPending.current = null;
    },
    [],
  );

  const items = useMemo(
    () => sortVisualReadingItems(library.data.items, formatter.compare),
    [library.data.items, formatter],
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

  const {
    data: { jobsBySourceId: ocrJobs, startingSourceIds: startingOcrSourceIds },
    actions: { startJob },
  } = useComicOcrItemJobs({ sourceIds });

  useFocusEffect(
    useCallback(() => {
      trackScreenView("visual_reading_library");
      void syncImageAuthToken();
      // The cache-backed query owns initial restore; do not force a second cold
      // read here. Returning focus and pull-to-refresh share its scoped refresh.
      if (hasFocused.current) void refresh();
      hasFocused.current = true;
    }, [refresh, syncImageAuthToken]),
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
      const job = await startJob(sourceId, item.title);
      if (job) {
        trackEvent({
          event_name: "visual_reading_start_comic_ocr_job",
          module: "visual_reading",
          action: "start_comic_ocr_job",
          source_type: "comic",
          content_id: itemId,
          attributes: { status: job.status, total_targets: job.total_targets },
        });
      }
    },
    [startJob],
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

  const refreshCatalogIndex = useCallback(() => {
    if (indexRefreshPending.current) return;
    const flight = {};
    indexRefreshPending.current = flight;
    trackEvent({
      event_name: "visual_reading_retry_catalog_load",
      module: "visual_reading",
      action: "retry_catalog_load",
      source_type: "comic",
      content_id: "visual-reading",
    });
    void (async () => {
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () =>
        indexRefreshPending.current === flight && runtimeCurrent();
      try {
        await refreshVisualReadingIndex();
        if (isCurrent()) assertReadRefreshSucceeded(await refresh());
      } catch (error) {
        if (isCurrent())
          reportMobileActionFailure(error, {
            operation: "comic.library.refresh-index",
          });
        if (isCurrent())
          showRefreshNotice(describeMessage("common:refreshFailures.library"));
      } finally {
        if (indexRefreshPending.current === flight)
          indexRefreshPending.current = null;
      }
    })();
  }, [refresh]);
  const retryCatalogLoad = useCallback(() => {
    void refresh();
  }, [refresh]);

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <MobileNavBackdrop />
      <LibraryCategoryNav activeCategory="comics" />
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
              onPress={refreshCatalogIndex}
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

        {library.data.isLoading && !library.data.hasContent ? (
          <View
            className="rounded-2xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <ActivityIndicator size="small" color={colors.text.primary} />
            <Text className="text-text-muted mt-3 text-center text-xs">
              {t("content:comic.loadingLocal")}
            </Text>
          </View>
        ) : library.data.failure && !library.data.hasContent ? (
          <View
            className="rounded-2xl border border-border-default bg-surface-card p-5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary text-base font-bold">
              {t("content:comic.visualReadingUnavailable")}
            </Text>
            <Text className="text-text-muted mt-2 text-xs leading-5">
              {
                getMobileActionFailureFeedback(library.data.failure, {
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
            refreshing={manualRefresh.refreshing}
            onRefresh={() => void manualRefresh.refresh()}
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
                    sourceId ? Boolean(startingOcrSourceIds[sourceId]) : false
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
                {library.data.hasState
                  ? t("content:comic.mobileSummary", {
                      continueCount: formatter.formatNumber(continueCount),
                      completed: formatter.formatNumber(completedCount),
                      attention: formatter.formatNumber(problemCount),
                    })
                  : t("content:comic.itemCount", {
                      count: items.length,
                      formattedCount: formatter.formatNumber(items.length),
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
