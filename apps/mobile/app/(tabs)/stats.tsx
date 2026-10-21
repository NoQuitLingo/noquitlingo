import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { MobileTabScreen } from "../../src/navigation/MobileTabScreen";
import {
  usePerformanceStats,
  useStudyTimeDetail,
  useStatisticsCalendar,
  getPerformanceWindowDays,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { getLocalDataRuntime } from "@lumoralingo/shared/local-data";
import { authFetch } from "@lumoralingo/api";
import { getMobileClientCache } from "../../src/lib/mobileClientCache";
import { message, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  BookOpen,
  Clock,
  Download,
  FileText,
  Target,
} from "lucide-react-native";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useFocusEffect, useRouter } from "expo-router";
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
  PodcastRanking,
  SectionCard,
  type DailyStudyEntry,
  type PodcastChannelEntry,
} from "../../src/features/performance/components/PerformanceWidgets";
import { StatsLoadingSkeleton } from "../../src/features/performance/components/StatsLoadingSkeleton";
import { PerformanceRefreshNotice } from "../../src/features/performance/components/PerformanceRefreshNotice";
import { useLargestMeasuredHeight } from "../../src/features/performance/useLargestMeasuredHeight";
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
  surfaceStrong: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  granularitySelector: { flexDirection: "row" },
  granularityTab: {
    minHeight: 44,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  granularityTabSelected: {
    borderBottomColor: colors.action.primaryBg,
  },
  granularityLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.text.muted,
  },
  granularityLabelSelected: { color: colors.text.primary },
  trendLoadingContainer: {
    minHeight: 244,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: rgbaToken(colors.surface.subtleRgb, 0.5),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  kpiCard: {
    flexBasis: "48%",
    flexGrow: 1,
    minHeight: 66,
  },
  kpiLoadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  hiddenContent: { opacity: 0 },
}));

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
  const { formatter, t, locale } = useI18n();
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const [granularity, setGranularity] = useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const calendar = useStatisticsCalendar();
  const runtime = {
    cache: getMobileClientCache(),
    request: authFetch,
    calendar,
    locale,
  };
  const {
    stats,
    profile,
    isLoading,
    isProfileLoading,
    error: statsError,
    profileError,
    refetch,
  } = usePerformanceStats(days, granularity, runtime);
  const hasLoadedStatsRef = useRef(false);
  useEffect(() => {
    if (stats && !isLoading) hasLoadedStatsRef.current = true;
  }, [stats, isLoading]);
  const [exportingTrends, setExportingTrends] = useState(false);
  const [trendContentHeight, handleTrendContentLayout] =
    useLargestMeasuredHeight();
  const hasHandledInitialFocusRef = useRef(false);

  const detailQuery = useStudyTimeDetail(days, granularity, runtime);
  const yearQuery = useStudyTimeDetail(365, "day", runtime);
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
  const hasData = Boolean(
    stats || profile || detailQuery.data || yearQuery.data,
  );
  const missingSummary = Boolean(
    (statsError && !stats) || (profileError && !profile),
  );
  const missingDetails = Boolean(
    (detailQuery.error && !detailQuery.data) ||
    (yearQuery.error && !yearQuery.data),
  );
  const manualRefresh = useManualRefresh(
    () => Promise.all([refetch(), fetchStudyDetails()]),
    `${getMobileClientCache().getScope()}:${granularity}`,
    () => showRefreshNotice(message("common:refreshFailures.statistics")),
  );

  useEffect(() => {
    const error = detailQuery.error || yearQuery.error;
    if (error) {
      reportMobileActionFailure(error, {
        operation: "performance.study_time_details.load",
        severity: "warning",
      });
    }
  }, [detailQuery.error, yearQuery.error]);

  useEffect(() => {
    trackScreenView("stats", { window_days: days, granularity });
  }, [days, granularity]);

  useFocusEffect(
    useCallback(() => {
      if (!hasHandledInitialFocusRef.current) {
        hasHandledInitialFocusRef.current = true;
        return;
      }

      // Background work can retire during an account/window transition.
      // Explicit retries own notices; focus must not leak that rejection.
      void Promise.all([refetch(), fetchStudyDetails()]).catch(() => undefined);
    }, [fetchStudyDetails, refetch]),
  );

  // Cold loading belongs to the body, not a replacement page/scroll host.
  // Keep the real controls and their geometry mounted across publication.
  const isInitialLoading =
    !hasData &&
    !hasLoadedStatsRef.current &&
    Boolean(
      isLoading ||
      isProfileLoading ||
      detailQuery.isLoading ||
      yearQuery.isLoading,
    );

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

  const handleExportLearningTrends = async () => {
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
        showNativeNotice({
          title: message("learning:performance.export.readyTitle"),
          message: message("learning:performance.export.readyMessage"),
          tone: "success",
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
  };

  return (
    <MobileTabScreen testID="stats-screen">
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <View className="mb-8">
          <View className="flex-row items-center justify-between">
            <View
              testID="stats-granularity-selector"
              style={themedStyles.granularitySelector}
            >
              {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                <Pressable
                  key={option.value}
                  accessibilityRole="tab"
                  accessibilityState={{
                    selected: granularity === option.value,
                  }}
                  onPress={() => setGranularity(option.value)}
                  testID={`stats-granularity-${option.value}`}
                  style={[
                    themedStyles.granularityTab,
                    granularity === option.value
                      ? themedStyles.granularityTabSelected
                      : undefined,
                  ]}
                >
                  <Text
                    style={[
                      themedStyles.granularityLabel,
                      granularity === option.value
                        ? themedStyles.granularityLabelSelected
                        : undefined,
                    ]}
                  >
                    {t(GRANULARITY_LABEL_KEYS[option.value])}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          {(globalThis as { __DEV__?: boolean }).__DEV__ ? (
            <View className="mt-3 flex-row gap-3">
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
            </View>
          ) : null}
        </View>

        {isInitialLoading ? <StatsLoadingSkeleton /> : null}

        {!isInitialLoading && !hasData && (missingDetails || missingSummary) ? (
          <PerformanceRefreshNotice
            kind={missingSummary ? "summary" : "details"}
            showingSavedData={false}
            onRetry={() => void manualRefresh.refresh()}
          />
        ) : null}

        {hasData ? (
          <>
            <View className="mb-6">
              <View
                testID="stats-kpi-strip"
                className="flex-row flex-wrap gap-2"
                style={isLoading ? { opacity: 0 } : undefined}
                accessibilityElementsHidden={isLoading}
                importantForAccessibility={
                  isLoading ? "no-hide-descendants" : "auto"
                }
              >
                <View
                  testID="stats-kpi-card"
                  className="flex-1 min-w-0 flex-row items-center gap-2 rounded-xl p-3"
                  style={[themedStyles.surfaceStrong, themedStyles.kpiCard]}
                >
                  <Clock
                    size={16}
                    color={colors.text.primary}
                    className="opacity-70"
                  />
                  <View className="min-w-0 flex-1">
                    <Text
                      numberOfLines={1}
                      className="text-sm font-mono font-bold leading-tight text-text-primary"
                    >
                      {study_time
                        ? formatter.formatDuration(
                            study_time.total_minutes * 60,
                            {
                              maxUnits: 2,
                              unitDisplay: "narrow",
                            },
                          )
                        : "—"}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
                    >
                      {t("learning:performance.kpis.totalTime")}
                    </Text>
                  </View>
                </View>

                <View
                  testID="stats-kpi-card"
                  className="flex-1 min-w-0 flex-row items-center gap-2 rounded-xl p-3"
                  style={[themedStyles.surfaceStrong, themedStyles.kpiCard]}
                >
                  <BookOpen
                    size={16}
                    color={colors.text.primary}
                    className="opacity-80"
                  />
                  <View className="min-w-0 flex-1">
                    <Text
                      numberOfLines={1}
                      className="text-sm font-mono font-bold leading-tight text-text-primary"
                    >
                      {reading_stats
                        ? formatter.formatNumber(reading_stats.total_words, {
                            notation: "compact",
                            maximumFractionDigits: 1,
                          })
                        : "—"}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
                    >
                      {t("learning:performance.kpis.wordsRead")}
                    </Text>
                  </View>
                </View>

                <View
                  testID="stats-kpi-card"
                  className="flex-1 min-w-0 flex-row items-center gap-2 rounded-xl p-3"
                  style={[themedStyles.surfaceStrong, themedStyles.kpiCard]}
                >
                  <FileText
                    size={16}
                    color={colors.text.primary}
                    className="opacity-80"
                  />
                  <View className="min-w-0 flex-1">
                    <Text
                      numberOfLines={1}
                      className="text-sm font-mono font-bold leading-tight text-text-primary"
                    >
                      {reading_stats
                        ? formatter.formatNumber(reading_stats.articles_count)
                        : "—"}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
                    >
                      {t("learning:performance.kpis.articles")}
                    </Text>
                  </View>
                </View>

                <View
                  testID="stats-kpi-card"
                  className="flex-1 min-w-0 flex-row items-center gap-2 rounded-xl p-3"
                  style={[themedStyles.surfaceStrong, themedStyles.kpiCard]}
                >
                  <Target
                    size={16}
                    color={colors.text.primary}
                    className="opacity-80"
                  />
                  <View className="min-w-0 flex-1">
                    <Text
                      numberOfLines={1}
                      className="text-sm font-mono font-bold leading-tight text-text-primary"
                    >
                      {profile
                        ? formatter.formatNumber(profile.clear_rate, {
                            style: "percent",
                            maximumFractionDigits: 0,
                          })
                        : "—"}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
                    >
                      {t("learning:performance.kpis.clearRate")}
                    </Text>
                  </View>
                </View>
              </View>
              {isLoading ? (
                <View
                  testID="stats-kpi-loading"
                  style={themedStyles.kpiLoadingOverlay}
                  accessibilityRole="progressbar"
                  accessibilityLabel={t(
                    "learning:performance.loading.statistics",
                  )}
                >
                  <ActivityIndicator size="small" color={colors.text.primary} />
                </View>
              ) : null}
            </View>

            <SectionCard
              title={t("learning:performance.sections.trends")}
              action={
                <TouchableOpacity
                  testID="stats-learning-trends-export"
                  onPress={handleExportLearningTrends}
                  disabled={exportingTrends || !detailQuery.data}
                  className="h-9 w-9 items-center justify-center rounded-lg border border-border-default bg-surface-raised"
                  style={nativeWindFallbacks.borderDefault}
                  accessibilityLabel={t("learning:performance.actions.export")}
                >
                  <Download size={14} color={colors.text.muted} />
                </TouchableOpacity>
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
                    <DailyTrendChart
                      key={detailIdentity}
                      rangeKey={mountedGranularity}
                      dailyData={mountedDetail.daily}
                    />
                  </View>
                ) : null}
                {isStudyTimeDetailLoading ? (
                  <View
                    testID="stats-learning-trends-loading"
                    style={[
                      themedStyles.trendLoadingContainer,
                      trendContentHeight === null
                        ? null
                        : { minHeight: trendContentHeight },
                      mountedDetail ? StyleSheet.absoluteFill : undefined,
                    ]}
                  >
                    <ActivityIndicator
                      size="small"
                      color={colors.data.studyTimeReading}
                    />
                    <Text className="mt-3 text-[10px] font-mono font-bold uppercase tracking-widest text-text-muted">
                      {t("learning:performance.loading.trends")}
                    </Text>
                  </View>
                ) : !detailQuery.data ? (
                  <Text className="p-4 text-text-muted">
                    {t("learning:performance.errors.sectionUnavailable")}
                  </Text>
                ) : null}
              </View>
            </SectionCard>

            <SectionCard title={t("learning:performance.sections.activity")}>
              {yearQuery.data ? (
                <LearningActivityHeatmap
                  key={`${runtime.cache.getScope()}:${calendar.timezone}`}
                  dailyData={yearlyDayData}
                />
              ) : (
                <Text className="p-4 text-text-muted">
                  {t(
                    yearQuery.error
                      ? "learning:performance.errors.sectionUnavailable"
                      : "common:status.loading",
                  )}
                </Text>
              )}
            </SectionCard>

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
                    <PodcastRanking
                      key={detailIdentity}
                      channels={mountedDetail.podcast_channels}
                    />
                  </View>
                ) : null}
                {!detailQuery.data ? (
                  <Text
                    className="p-4 text-text-muted"
                    style={mountedDetail ? StyleSheet.absoluteFill : undefined}
                  >
                    {t(
                      detailQuery.error
                        ? "learning:performance.errors.sectionUnavailable"
                        : "common:status.loading",
                    )}
                  </Text>
                ) : null}
              </View>
            </SectionCard>
          </>
        ) : null}
      </ScrollView>
    </MobileTabScreen>
  );
}
