import { Platform, StyleSheet, TouchableOpacity, View } from "react-native";
import {
  useSafePaneWidth,
  useToolbarScrollsToTop,
} from "../../src/lib/mobileWindowInsets";
import {
  ChromeFontScale,
  ChromeText as Text,
} from "../../src/components/ui/ChromeText";
import Animated from "react-native-reanimated";
import {
  MobileTabScreen,
  useTabScrollPadding,
} from "../../src/navigation/MobileTabScreen";
import { MobileTopTabPager } from "../../src/components/ui/MobileTopTabPager";
import {
  usePerformanceStats,
  useStudyTimeDetail,
  useStatisticsCalendar,
  getPerformanceWindowDays,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@noquitlingo/shared";
import { getLocalDataRuntime } from "@noquitlingo/shared/local-data";
import { useClientCapabilities } from "@noquitlingo/shared/client-policy";
import { authFetch, authService } from "@noquitlingo/api";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import { message, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  BookOpen,
  Clock,
  Download,
  FileText,
  CalendarDays,
} from "lucide-react-native";
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFocusEffect, useIsFocused, useRouter } from "expo-router";
import {
  cacheDirectory,
  EncodingType,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../src/components/ui/nativeNotice";
import { useManualRefresh } from "../../src/hooks/useManualRefresh";
import { mobileRoutes } from "../../src/navigation/routes";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../src/utils/mobileActionFailure";

import { trackScreenView } from "../../src/utils/analyticsTracker";
import {
  DailyTrendChart,
  LearningActivityHeatmap,
  SectionCard,
  type DailyStudyEntry,
  type PodcastChannelEntry,
} from "../../src/features/performance/components/PerformanceWidgets";
import { StatsChartReveal } from "../../src/features/performance/components/StatsChartReveal";
import { StatsMetricValue } from "../../src/features/performance/components/StatsMetricValue";
import { StatsPodcastRanking } from "../../src/features/performance/components/StatsPodcastRanking";
import { useStatsWidgetVisibility } from "../../src/features/performance/useStatsWidgetVisibility";
import { PerformanceRefreshNotice } from "../../src/features/performance/components/PerformanceRefreshNotice";
import { useLargestMeasuredHeight } from "../../src/features/performance/useLargestMeasuredHeight";
import {
  useStatsChartGestureExclusions,
  type StatsChartRefs,
} from "../../src/features/performance/useStatsChartGestureExclusions";
import {
  useStatsScrollContinuity,
  useStatsPeriodScroll,
  type StatsScrollContinuity,
} from "../../src/features/performance/useStatsScrollContinuity";
import { rgbaToken } from "../../src/styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../src/theme/mobileThemeContext";
import { createThemedStyles } from "../../src/theme/mobileTheme";

interface StudyTimeDetailData {
  daily: DailyStudyEntry[];
  podcast_channels: PodcastChannelEntry[];
}

const EMPTY_STUDY_DETAIL: StudyTimeDetailData = {
  daily: [],
  podcast_channels: [],
};

const styles = createThemedStyles(({ colors }) => ({
  reportScroll: { flex: 1 },
  surfaceStrong: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  pendingTrend: {
    minHeight: 244,
    borderRadius: 12,
    backgroundColor: rgbaToken(colors.surface.subtleRgb, 0.5),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  kpiCard: {
    minHeight: 66,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    overflow: "hidden",
  },
  kpiArtwork: {
    position: "absolute",
    start: -8,
    top: 0,
    bottom: 0,
    justifyContent: "center",
    opacity: 0.1,
  },
  kpiFileArtwork: { start: -12 },
  pendingActivity: { minHeight: 156 },
  pendingRanking: { minHeight: 168 },
  hiddenContent: { opacity: 0 },
}));

// The shared trend height settles after native layout. Its updates must not
// rebuild twelve KPI cards while the first graph is animating.
const StatsKpiStrip = memo(function StatsKpiStrip({
  active,
  minutes,
  words,
  articles,
  activeDays,
  entrance: metricEntrance,
}: {
  active: boolean;
  minutes: number | null;
  words: number | null;
  articles: number | null;
  activeDays: number | null;
  entrance: ReturnType<typeof useStatsWidgetVisibility>;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const fontScale = useContext(ChromeFontScale);
  const paneWidth = useSafePaneWidth();
  // Artwork sits behind the value. Budget only the gutters, gap and card padding.
  const stack = paneWidth > 0 && paneWidth < 40 + 2 * (21 + 112 * fontScale);
  const metrics = [
    {
      labelKey: "learning:performance.kpis.totalTime",
      icon: Clock,
      kind: "duration",
      value: minutes === null ? null : minutes * 60,
    },
    {
      labelKey: "learning:performance.kpis.wordsRead",
      icon: BookOpen,
      kind: "words",
      value: words,
    },
    {
      labelKey: "learning:performance.kpis.articles",
      icon: FileText,
      kind: "count",
      value: articles,
    },
    {
      labelKey: "learning:performance.kpis.activeDays",
      icon: CalendarDays,
      kind: "count",
      value: activeDays,
    },
  ] as const;

  // Keep the pairs stable as native tabs add or remove a side rail.
  // A wrapped percentage basis can still describe the previous viewport.
  const rowClass = stack ? "gap-2" : "flex-row gap-2";
  const cards = metrics.map(({ labelKey, icon: Icon, kind, value }) => (
    <View
      key={labelKey}
      testID="stats-kpi-card"
      className="min-w-0 p-3"
      style={[
        themedStyles.surfaceStrong,
        themedStyles.kpiCard,
        !stack && { flex: 1 },
      ]}
    >
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[
          themedStyles.kpiArtwork,
          Icon === FileText && themedStyles.kpiFileArtwork,
        ]}
      >
        <Icon size={64} strokeWidth={1.25} color={colors.text.primary} />
      </View>
      <StatsMetricValue
        active={active}
        kind={kind}
        value={value}
        entrance={metricEntrance}
      />
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        className="text-center text-text-muted text-[10px] font-bold uppercase tracking-wide"
      >
        {t(labelKey)}
      </Text>
    </View>
  ));

  return (
    <View className="mb-6">
      <View
        ref={metricEntrance.ref}
        onLayout={metricEntrance.onLayout}
        collapsable={false}
        testID="stats-kpi-strip"
        className="gap-2"
      >
        <View className={rowClass}>{cards.slice(0, 2)}</View>
        <View className={rowClass}>{cards.slice(2)}</View>
      </View>
    </View>
  );
});

type LearningTrendsCsvHeaders = readonly [
  period: string,
  totalMinutes: string,
  readingMinutes: string,
  visualReadingMinutes: string,
  youtubeMinutes: string,
  sentenceMinutes: string,
  voiceMinutes: string,
  reviewMinutes: string,
  podcastNormalMinutes: string,
  podcastIntensiveMinutes: string,
];

const GRANULARITY_LABEL_KEYS: Record<PerformanceGranularity, MessageKey> = {
  day: "learning:performance.granularity.day",
  week: "learning:performance.granularity.week",
  month: "learning:performance.granularity.month",
};

const escapeCsvCell = (value: string | number): string => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const buildLearningTrendsCsv = (
  dailyData: DailyStudyEntry[],
  headers: LearningTrendsCsvHeaders,
): string => {
  const rows = dailyData.map((d) => [
    d.label || d.date,
    Math.round(d.total / 60),
    Math.round(d.reading / 60),
    Math.round((d.visual_reading ?? 0) / 60),
    Math.round((d.youtube ?? 0) / 60),
    Math.round(d.sentence_study / 60),
    Math.round(d.voice / 60),
    Math.round((d.review || 0) / 60),
    Math.round(((d.podcast_normal ?? d.podcast) || 0) / 60),
    Math.round((d.podcast_intensive || 0) / 60),
  ]);

  return [headers, ...rows]
    .map((row) => row.map(escapeCsvCell).join(","))
    .join("\n");
};

export default function StatsScreen() {
  const { t, locale } = useI18n();
  const focused = useIsFocused();
  const [granularity, setGranularity] = useState<PerformanceGranularity>("day");
  // A tap changes selection before the old report slides away; a swipe
  // reveals the new report before selection. Don't clear a visible page.
  const [exposed, setExposed] = useState<string[]>([]);
  const calendar = useStatisticsCalendar();
  const cache = getMobileClientCache();
  const runtime = useMemo(
    () => ({ cache, request: authFetch, calendar, locale }),
    [cache, calendar, locale],
  );
  const yearResult = useStudyTimeDetail(365, "day", runtime);
  // Query result wrappers change during fetch bookkeeping. Only propagate the
  // fields the pages consume, so three retained reports don't rebuild for it.
  const yearQuery = useMemo(
    () => ({
      data: yearResult.data,
      coverage: yearResult.coverage,
      error: yearResult.error,
      isLoading: yearResult.isLoading,
      refetch: yearResult.refetch,
      revalidate: yearResult.revalidate,
    }),
    [
      yearResult.data,
      yearResult.coverage,
      yearResult.error,
      yearResult.isLoading,
      yearResult.refetch,
      yearResult.revalidate,
    ],
  );
  const [trendContentHeight, handleTrendContentLayout] =
    useLargestMeasuredHeight();
  const { regions, onTouchesDown } = useStatsChartGestureExclusions();
  const scrollContinuity = useStatsScrollContinuity(granularity);
  const admission = getLocalDataRuntime(cache)?.getAdmission();
  const activityIdentity = JSON.stringify([
    admission?.scope,
    admission?.epoch,
    calendar.timezone,
  ]);
  const [activitySelection, setActivitySelection] = useState<{
    identity: string;
    date: string;
  } | null>(null);
  const selectedActivityDate =
    activitySelection?.identity === activityIdentity
      ? activitySelection.date
      : null;
  const onSelectActivityDate = useCallback(
    (date: string) =>
      setActivitySelection({ identity: activityIdentity, date }),
    [activityIdentity],
  );
  const activeRefresh = useRef<(() => Promise<unknown>) | null>(null);
  const registerRefresh = useCallback((refresh: () => Promise<unknown>) => {
    activeRefresh.current = refresh;
  }, []);
  const hasHandledInitialFocusRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!hasHandledInitialFocusRef.current) {
        hasHandledInitialFocusRef.current = true;
        return;
      }
      void activeRefresh.current?.().catch(() => undefined);
    }, []),
  );
  const tabs = useMemo(
    () =>
      PERFORMANCE_GRANULARITY_OPTIONS.map(({ value }) => ({
        key: value,
        label: t(GRANULARITY_LABEL_KEYS[value]),
        testID: `stats-granularity-${value}`,
      })),
    [t],
  );
  const renderPage = useCallback(
    (key: string) => {
      const period = key as PerformanceGranularity;
      return (
        <StatsPeriodPage
          granularity={period}
          active={period === granularity}
          revealActive={
            focused && (period === granularity || exposed.includes(period))
          }
          runtime={runtime}
          yearQuery={yearQuery}
          chartRefs={regions[period]}
          scrollContinuity={scrollContinuity}
          trendContentHeight={trendContentHeight}
          handleTrendContentLayout={handleTrendContentLayout}
          selectedActivityDate={selectedActivityDate}
          onSelectActivityDate={onSelectActivityDate}
          registerRefresh={registerRefresh}
        />
      );
    },
    [
      granularity,
      focused,
      exposed,
      runtime,
      yearQuery,
      regions,
      scrollContinuity,
      trendContentHeight,
      handleTrendContentLayout,
      selectedActivityDate,
      onSelectActivityDate,
      registerRefresh,
    ],
  );
  return (
    <MobileTabScreen testID="stats-screen" avoidBottomTabs>
      <MobileTopTabPager
        tabs={tabs}
        activeTab={granularity}
        mountAllPages={Platform.OS !== "android"}
        mountAdjacentPages={Platform.OS !== "android"}
        onTabChange={(key) => setGranularity(key as PerformanceGranularity)}
        onVisibleTabsChange={Platform.OS === "ios" ? setExposed : undefined}
        renderPage={renderPage}
        onTouchesDown={onTouchesDown}
        testIDPrefix="stats"
      />
    </MobileTabScreen>
  );
}

const StatsPeriodPage = memo(function StatsPeriodPage({
  granularity,
  active,
  revealActive,
  runtime,
  yearQuery,
  chartRefs,
  scrollContinuity,
  trendContentHeight,
  handleTrendContentLayout,
  selectedActivityDate,
  onSelectActivityDate,
  registerRefresh,
}: {
  granularity: PerformanceGranularity;
  active: boolean;
  revealActive: boolean;
  runtime: Parameters<typeof usePerformanceStats>[2];
  yearQuery: Pick<
    ReturnType<typeof useStudyTimeDetail>,
    "data" | "coverage" | "error" | "isLoading" | "refetch" | "revalidate"
  >;
  chartRefs: StatsChartRefs;
  scrollContinuity: StatsScrollContinuity;
  trendContentHeight: ReturnType<typeof useLargestMeasuredHeight>[0];
  handleTrendContentLayout: ReturnType<typeof useLargestMeasuredHeight>[1];
  selectedActivityDate: string | null;
  onSelectActivityDate: (date: string) => void;
  registerRefresh: (refresh: () => Promise<unknown>) => void;
}) {
  const { t } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const { calendar } = runtime;
  const development = (globalThis as { __DEV__?: boolean }).__DEV__ === true;
  const caps = useClientCapabilities(development);
  const assistant =
    caps?.features?.live_assistant &&
    (require("@noquitlingo/shared/assistant") as typeof import("@noquitlingo/shared/assistant"));
  const paddingBottom = useTabScrollPadding(120);
  const scroll = useStatsPeriodScroll(granularity, active, scrollContinuity);
  const scrollsToTop = useToolbarScrollsToTop() && active;
  const days = getPerformanceWindowDays(granularity);
  const {
    stats,
    activeDays,
    coverage: summaryCoverage,
    isLoading,
    error: statsError,
    refetch,
    revalidate,
  } = usePerformanceStats(days, granularity, runtime);
  const [exportingTrends, setExportingTrends] = useState(false);
  const detailQuery = useStudyTimeDetail(days, granularity, runtime);
  const refetchDetail = detailQuery.refetch;
  const refetchYear = yearQuery.refetch;
  const fetchStudyDetails = useCallback(
    () =>
      Promise.all([
        refetchDetail({ cancelRefetch: false }),
        refetchYear({ cancelRefetch: false }),
      ]),
    [refetchDetail, refetchYear],
  );
  const hasData = Boolean(stats || detailQuery.data || yearQuery.data);
  const metricEntrance = useStatsWidgetVisibility({
    ready: Boolean(stats),
    active: revealActive,
    viewportRef: scroll.ref,
    scrollPosition: scrollContinuity.position,
  });
  const missingSummary = Boolean(statsError && !stats);
  const missingDetails = Boolean(
    (detailQuery.error && !detailQuery.data) ||
    (yearQuery.error && !yearQuery.data),
  );
  const refreshSources = useCallback(
    () => Promise.all([refetch(), fetchStudyDetails()]),
    [refetch, fetchStudyDetails],
  );
  const revalidateDetail = detailQuery.revalidate;
  const revalidateYear = yearQuery.revalidate;
  const revalidateSources = useCallback(
    () => Promise.all([revalidate(), revalidateDetail(), revalidateYear()]),
    [revalidate, revalidateDetail, revalidateYear],
  );
  const reportRefreshFailure = useCallback(
    () => showRefreshNotice(message("common:refreshFailures.statistics")),
    [],
  );
  const manualRefresh = useManualRefresh(
    refreshSources,
    `${getMobileClientCache().getScope()}:${granularity}`,
    reportRefreshFailure,
  );

  useEffect(() => {
    const error = detailQuery.error || yearQuery.error;
    if (active && error) {
      reportMobileActionFailure(error, {
        operation: "performance.study_time_details.load",
        severity: "warning",
      });
    }
  }, [active, detailQuery.error, yearQuery.error]);

  useEffect(() => {
    if (active) trackScreenView("stats", { window_days: days, granularity });
  }, [active, days, granularity]);

  useLayoutEffect(() => {
    if (active) {
      registerRefresh(revalidateSources);
    }
  }, [active, revalidateSources, registerRefresh]);

  // Pending reads keep the real widget shells mounted, including after an
  // account switch. Missing values stay unknown; never borrow another scope.
  const isInitialLoading =
    !hasData &&
    Boolean(isLoading || detailQuery.isLoading || yearQuery.isLoading);

  const study_time = stats?.study_time;
  const reading_stats = stats?.reading_stats;
  const isStudyTimeDetailLoading = !detailQuery.data && detailQuery.isLoading;
  const admission = getLocalDataRuntime(runtime.cache)?.getAdmission();
  const detailIdentity = admission
    ? JSON.stringify([
        admission.scope,
        admission.epoch,
        calendar.timezone,
        calendar.dateKey,
      ])
    : null;
  const committedDetail = useRef<{
    identity: string;
    granularity: PerformanceGranularity;
    data: StudyTimeDetailData;
  } | null>(null);
  // Retain only a hidden, noninteractive tree while the next local range reads.
  // This is not placeholder Query data and never authorizes display or export.
  const retainedDetail =
    isStudyTimeDetailLoading &&
    detailIdentity !== null &&
    committedDetail.current?.identity === detailIdentity
      ? committedDetail.current
      : null;
  const mountedDetail = detailQuery.data ?? retainedDetail?.data;
  const mountedGranularity = detailQuery.data
    ? granularity
    : (retainedDetail?.granularity ?? granularity);
  useLayoutEffect(() => {
    if (detailIdentity && detailQuery.data) {
      committedDetail.current = {
        identity: detailIdentity,
        granularity,
        data: detailQuery.data,
      };
    } else if (
      !isStudyTimeDetailLoading ||
      committedDetail.current?.identity !== detailIdentity
    ) {
      committedDetail.current = null;
    }
  }, [detailIdentity, detailQuery.data, granularity, isStudyTimeDetailLoading]);
  const dayData = detailQuery.data?.daily ?? EMPTY_STUDY_DETAIL.daily;
  const yearlyDayData = yearQuery.data?.daily ?? EMPTY_STUDY_DETAIL.daily;
  const hasPeriodActivity = dayData.some(({ total }) => total > 0);
  const emptyPeriod = Boolean(
    detailQuery.data &&
    detailQuery.coverage === "complete" &&
    !detailQuery.error &&
    !hasPeriodActivity,
  );
  const emptyHistory = Boolean(
    stats &&
    summaryCoverage === "complete" &&
    !statsError &&
    !activeDays &&
    !study_time?.total_minutes &&
    !reading_stats?.total_words &&
    !reading_stats?.articles_count &&
    yearQuery.data &&
    yearQuery.coverage === "complete" &&
    !yearQuery.error &&
    !yearlyDayData.some(({ total }) => total > 0) &&
    emptyPeriod &&
    detailQuery.data?.podcast_channels.length === 0,
  );
  const showPodcastRanking =
    !detailQuery.data || Boolean(detailQuery.data.podcast_channels.length);
  const contentScope = runtime.cache.getScope();
  const refresh = manualRefresh.refresh;

  const handleExportLearningTrends = useCallback(async () => {
    setExportingTrends(true);
    try {
      const csv = buildLearningTrendsCsv(dayData, [
        t("learning:performance.csv.period"),
        t("learning:performance.csv.totalMinutes"),
        t("learning:performance.csv.readingMinutes"),
        t("learning:performance.csv.visualReadingMinutes"),
        t("learning:performance.csv.youtubeMinutes"),
        t("learning:performance.csv.sentenceMinutes"),
        t("learning:performance.csv.voiceMinutes"),
        t("learning:performance.csv.reviewMinutes"),
        t("learning:performance.csv.podcastNormalMinutes"),
        t("learning:performance.csv.podcastIntensiveMinutes"),
      ]);
      const today = new Date().toISOString().split("T")[0];
      const fileUri = `${cacheDirectory || ""}learning-trends-${granularity}-${today}.csv`;

      await writeAsStringAsync(fileUri, csv, { encoding: EncodingType.UTF8 });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: "text/csv",
          dialogTitle: t("learning:performance.export.dialogTitle"),
        });
      } else {
        showNativeNotice({
          title: message("learning:performance.export.unavailableTitle"),
          message: message("learning:performance.export.unavailableMessage"),
          tone: "warning",
          durationMs: 6000,
        });
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "performance.learning_trends.export",
      });
      void showNativeAlert(
        getMobileActionFailureFeedback(error, {
          titleDescriptor: message("learning:performance.export.failedTitle"),
          messageDescriptor: message(
            "learning:performance.export.failedMessage",
          ),
        }),
      );
    } finally {
      setExportingTrends(false);
    }
  }, [dayData, granularity, t]);

  // Query synchronization flags can change several times during cold restore.
  // Reconcile the retained native report only when its displayed inputs change,
  // not for bookkeeping from either of its shared-resource observers.
  return useMemo(
    () => (
      <Animated.ScrollView
        ref={scroll.ref}
        scrollsToTop={scrollsToTop}
        onScrollToTop={scroll.onScrollToTop}
        onScroll={scroll.onScroll}
        scrollEventThrottle={16}
        onLayout={scroll.restore}
        onContentSizeChange={scroll.restore}
        testID={`stats-report-${granularity}`}
        style={themedStyles.reportScroll}
        // In RTL, padding the native scroll viewport displaces its content
        // origin. Keep the gutters inside the measured report instead.
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom,
        }}
      >
        {development ? (
          <View className="mb-8">
            <View className="mt-3 flex-row flex-wrap items-center gap-3">
              {!emptyHistory && (
                <>
                  <TouchableOpacity
                    onPress={() => router.push("/performance/analytics-debug")}
                    testID="stats-debug-events"
                  >
                    <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                      {t("learning:performance.actions.events")}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityLabel={t(
                      "learning:performance.actions.openVoicePractice",
                    )}
                    onPress={() => router.push(mobileRoutes.voice())}
                  >
                    <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                      {t("learning:performance.actions.voicePractice")}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityLabel={t(
                      "learning:performance.actions.openVoiceLab",
                    )}
                    onPress={() => router.push(mobileRoutes.voiceLab())}
                  >
                    <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                      {t("learning:performance.actions.voiceLab")}
                    </Text>
                  </TouchableOpacity>
                </>
              )}
              {assistant?.liveAssistantFeature(caps) && (
                <TouchableOpacity
                  style={nativeWindFallbacks.borderDefault}
                  className="min-h-11 justify-center rounded-lg border border-border-default px-2"
                  accessibilityRole="button"
                  accessibilityLabel={t("settings:liveAssistant.lab.open")}
                  onPress={() => {
                    if (
                      !assistant.isLocalAssistantOrigin(
                        authService.getBaseUrl(),
                      )
                    ) {
                      showNativeNotice({
                        message: t(
                          "settings:liveAssistant.lab.selectLocalServer",
                        ),
                        tone: "warning",
                      });
                      return;
                    }
                    router.push(mobileRoutes.assistantLab());
                  }}
                >
                  <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                    {t("settings:liveAssistant.lab.title")}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        ) : null}

        {!isInitialLoading && !hasData && (missingDetails || missingSummary) ? (
          <PerformanceRefreshNotice
            kind={missingSummary ? "summary" : "details"}
            showingSavedData={false}
            onRetry={() => void refresh()}
          />
        ) : (
          <>
            <StatsKpiStrip
              active={revealActive}
              minutes={study_time?.total_minutes ?? null}
              words={reading_stats?.total_words ?? null}
              articles={reading_stats?.articles_count ?? null}
              activeDays={activeDays}
              entrance={metricEntrance}
            />

            <View
              ref={chartRefs.trends}
              onLayout={scroll.onTrendsLayout}
              collapsable={false}
              testID="stats-learning-trends-gesture-region"
            >
              <SectionCard
                title={t("learning:performance.sections.trends")}
                action={
                  emptyPeriod ? undefined : (
                    <TouchableOpacity
                      testID="stats-learning-trends-export"
                      onPress={handleExportLearningTrends}
                      disabled={exportingTrends || !detailQuery.data}
                      className="h-9 w-9 items-center justify-center rounded-lg border border-border-default bg-surface-raised"
                      style={nativeWindFallbacks.borderDefault}
                      accessibilityLabel={t(
                        "learning:performance.actions.export",
                      )}
                    >
                      <Download size={14} color={colors.text.muted} />
                    </TouchableOpacity>
                  )
                }
              >
                <View>
                  {mountedDetail ? (
                    <View
                      testID="stats-learning-trends-content"
                      onLayout={handleTrendContentLayout}
                      style={
                        isStudyTimeDetailLoading
                          ? themedStyles.hiddenContent
                          : undefined
                      }
                      pointerEvents={detailQuery.data ? "auto" : "none"}
                      accessibilityElementsHidden={!detailQuery.data}
                      importantForAccessibility={
                        detailQuery.data ? "auto" : "no-hide-descendants"
                      }
                    >
                      <StatsChartReveal
                        testID="stats-learning-trends-reveal"
                        ready={Boolean(detailQuery.data)}
                        active={revealActive}
                        viewportRef={scroll.ref}
                        scrollPosition={scrollContinuity.position}
                      >
                        <DailyTrendChart
                          key={detailIdentity}
                          rangeKey={mountedGranularity}
                          dailyData={
                            emptyPeriod
                              ? EMPTY_STUDY_DETAIL.daily
                              : mountedDetail.daily
                          }
                          emptyMessage={
                            emptyPeriod
                              ? t("learning:performance.empty.period")
                              : undefined
                          }
                        />
                      </StatsChartReveal>
                    </View>
                  ) : null}
                  {isStudyTimeDetailLoading ? (
                    <View
                      testID="stats-learning-trends-pending"
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                      style={[
                        themedStyles.pendingTrend,
                        trendContentHeight === null
                          ? null
                          : { minHeight: trendContentHeight },
                        mountedDetail ? StyleSheet.absoluteFill : undefined,
                      ]}
                    />
                  ) : !detailQuery.data ? (
                    <Text className="p-4 text-text-muted">
                      {t("learning:performance.errors.sectionUnavailable")}
                    </Text>
                  ) : null}
                </View>
              </SectionCard>
            </View>

            <View
              ref={chartRefs.activity}
              onLayout={scroll.onActivityLayout}
              collapsable={false}
              testID="stats-learning-activity-gesture-region"
            >
              <SectionCard title={t("learning:performance.sections.activity")}>
                {yearQuery.data ? (
                  <StatsChartReveal
                    testID="stats-learning-activity-reveal"
                    ready
                    active={revealActive}
                    viewportRef={scroll.ref}
                    scrollPosition={scrollContinuity.position}
                  >
                    <LearningActivityHeatmap
                      key={`${contentScope}:${calendar.timezone}`}
                      dailyData={yearlyDayData}
                      selectedDate={selectedActivityDate}
                      onSelectDate={onSelectActivityDate}
                    />
                  </StatsChartReveal>
                ) : yearQuery.error ? (
                  <Text className="p-4 text-text-muted">
                    {t("learning:performance.errors.sectionUnavailable")}
                  </Text>
                ) : (
                  <View
                    testID="stats-learning-activity-pending"
                    style={themedStyles.pendingActivity}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  />
                )}
              </SectionCard>
            </View>

            {showPodcastRanking ? (
              <SectionCard
                title={t("learning:performance.sections.podcastRanking")}
              >
                <View>
                  {mountedDetail ? (
                    <View
                      style={
                        isStudyTimeDetailLoading
                          ? themedStyles.hiddenContent
                          : undefined
                      }
                      pointerEvents={detailQuery.data ? "auto" : "none"}
                      accessibilityElementsHidden={!detailQuery.data}
                      importantForAccessibility={
                        detailQuery.data ? "auto" : "no-hide-descendants"
                      }
                    >
                      <StatsPodcastRanking
                        key={detailIdentity}
                        channels={mountedDetail.podcast_channels}
                        ready={Boolean(detailQuery.data)}
                        active={revealActive}
                        viewportRef={scroll.ref}
                        scrollPosition={scrollContinuity.position}
                      />
                    </View>
                  ) : null}
                  {!detailQuery.data ? (
                    detailQuery.error ? (
                      <Text
                        className="p-4 text-text-muted"
                        style={
                          mountedDetail ? StyleSheet.absoluteFill : undefined
                        }
                      >
                        {t("learning:performance.errors.sectionUnavailable")}
                      </Text>
                    ) : (
                      <View
                        testID="stats-podcast-ranking-pending"
                        style={[
                          themedStyles.pendingRanking,
                          mountedDetail ? StyleSheet.absoluteFill : undefined,
                        ]}
                        accessibilityElementsHidden
                        importantForAccessibility="no-hide-descendants"
                      />
                    )
                  ) : null}
                </View>
              </SectionCard>
            ) : null}
          </>
        )}
        {scroll.endAnchor}
      </Animated.ScrollView>
    ),
    [
      paddingBottom,
      scroll,
      scrollsToTop,
      router,
      t,
      themedStyles,
      metricEntrance,
      colors,
      nativeWindFallbacks,
      granularity,
      emptyHistory,
      emptyPeriod,
      showPodcastRanking,
      isInitialLoading,
      hasData,
      missingDetails,
      missingSummary,
      refresh,
      study_time,
      reading_stats,
      activeDays,
      chartRefs,
      handleExportLearningTrends,
      exportingTrends,
      detailQuery.data,
      detailQuery.error,
      mountedDetail,
      isStudyTimeDetailLoading,
      handleTrendContentLayout,
      detailIdentity,
      revealActive,
      scrollContinuity.position,
      mountedGranularity,
      trendContentHeight,
      yearQuery.data,
      yearQuery.error,
      yearlyDayData,
      contentScope,
      calendar.timezone,
      selectedActivityDate,
      onSelectActivityDate,
    ],
  );
});
