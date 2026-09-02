import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  usePerformanceStats,
  formatDuration,
  formatWordCount,
  getPerformanceWindowDays,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { apiGet } from "@lumoralingo/api";
import {
  BookOpen,
  Clock,
  Download,
  FileText,
  RefreshCw,
  Target,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import {
  cacheDirectory,
  EncodingType,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../src/components/ui/nativeNotice";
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

interface GranularStudyTimeDetail {
  granularity: PerformanceGranularity;
  data: StudyTimeDetailData;
}

const styles = createThemedStyles(({ colors, shadows }) => ({
  surfaceStrong: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colors.border.subtle,
  },
  controlSurface: {
    backgroundColor: rgbaToken(colors.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colors.border.subtle,
    ...shadows.soft,
  },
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
  },
}));

const buildLearningTrendsCsv = (dailyData: DailyStudyEntry[]): string => {
  const headers = [
    "Period",
    "Total (min)",
    "Reading (min)",
    "Visual Reading (min)",
    "YouTube (min)",
    "Sentence (min)",
    "Voice (min)",
    "Review (min)",
    "Podcast Normal (min)",
    "Podcast Intensive (min)",
  ];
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

  return [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
};

export default function StatsScreen() {
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const router = useRouter();
  const [granularity, setGranularity] = useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const { stats, profile, isLoading, refetch } = usePerformanceStats(
    days,
    granularity,
  );
  const [granularStudyTimeDetail, setGranularStudyTimeDetail] =
    useState<GranularStudyTimeDetail | null>(null);
  const [yearlyStudyDetail, setYearlyStudyDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [studyDetailsFailed, setStudyDetailsFailed] = useState(false);
  const [exportingTrends, setExportingTrends] = useState(false);
  const [trendContentHeight, handleTrendContentLayout] =
    useLargestMeasuredHeight();
  const hasHandledInitialFocusRef = useRef(false);

  const userTimezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    [],
  );

  const fetchStudyDetails = useCallback(
    async (windowDays: number, selectedGranularity: PerformanceGranularity) => {
      setStudyDetailsFailed(false);
      try {
        const [detail, yearly] = await Promise.all([
          apiGet(
            `/api/performance/study-time?days=${windowDays}&granularity=${selectedGranularity}&tz=${encodeURIComponent(userTimezone)}`,
          ),
          apiGet(
            `/api/performance/study-time?days=365&granularity=day&tz=${encodeURIComponent(userTimezone)}`,
          ),
        ]);

        const normalizedDetail = detail as Partial<StudyTimeDetailData>;
        const normalizedYearly = yearly as Partial<StudyTimeDetailData>;

        setGranularStudyTimeDetail({
          granularity: selectedGranularity,
          data: {
            daily: Array.isArray(normalizedDetail.daily)
              ? normalizedDetail.daily
              : [],
            podcast_channels: Array.isArray(normalizedDetail.podcast_channels)
              ? normalizedDetail.podcast_channels
              : [],
          },
        });
        setYearlyStudyDetail({
          daily: Array.isArray(normalizedYearly.daily)
            ? normalizedYearly.daily
            : [],
          podcast_channels: Array.isArray(normalizedYearly.podcast_channels)
            ? normalizedYearly.podcast_channels
            : [],
        });
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "performance.study_time_details.load",
          severity: "warning",
        });
        setStudyDetailsFailed(true);
        setGranularStudyTimeDetail({
          granularity: selectedGranularity,
          data: { daily: [], podcast_channels: [] },
        });
        setYearlyStudyDetail({ daily: [], podcast_channels: [] });
      }
    },
    [userTimezone],
  );

  useEffect(() => {
    trackScreenView("stats", { window_days: days, granularity });
  }, [days, granularity]);

  useEffect(() => {
    void fetchStudyDetails(days, granularity);
  }, [days, fetchStudyDetails, granularity]);

  useFocusEffect(
    useCallback(() => {
      if (!hasHandledInitialFocusRef.current) {
        hasHandledInitialFocusRef.current = true;
        return;
      }

      void Promise.all([refetch(), fetchStudyDetails(days, granularity)]);
    }, [days, fetchStudyDetails, granularity, refetch]),
  );

  if (isLoading || !stats) {
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        className="flex-1 bg-surface-canvas"
        style={surfaces.page}
      >
        <StatsLoadingSkeleton />
      </SafeAreaView>
    );
  }

  const { study_time, reading_stats } = stats;
  const studyTimeDetail =
    granularStudyTimeDetail?.granularity === granularity
      ? granularStudyTimeDetail.data
      : null;
  const isStudyTimeDetailLoading = studyTimeDetail === null;
  const dayData = studyTimeDetail?.daily || [];
  const yearlyDayData = yearlyStudyDetail?.daily || [];
  const podcastChannels = studyTimeDetail?.podcast_channels || [];

  const handleExportLearningTrends = async () => {
    setExportingTrends(true);
    try {
      const csv = buildLearningTrendsCsv(dayData);
      const today = new Date().toISOString().split("T")[0];
      const fileUri = `${cacheDirectory || ""}learning-trends-${granularity}-${today}.csv`;

      await writeAsStringAsync(fileUri, csv, { encoding: EncodingType.UTF8 });
      const canShare = await Sharing.isAvailableAsync();
      if (canShare) {
        await Sharing.shareAsync(fileUri, {
          mimeType: "text/csv",
          dialogTitle: "Export Learning Trends",
        });
        showNativeNotice({
          title: "Export ready",
          message: "Learning trends are ready in the share sheet.",
          tone: "success",
        });
      } else {
        showNativeNotice({
          title: "Sharing unavailable",
          message:
            "The CSV was saved temporarily on this device, but sharing isn't available.",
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
          title: "Export not completed",
          message: "Learning trends weren't exported. Try again.",
        }),
      );
    } finally {
      setExportingTrends(false);
    }
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <View className="mb-8">
          <View className="flex-row items-center justify-between">
            <View
              className="flex-row rounded-xl bg-surface-raised p-1"
              style={themedStyles.controlSurface}
            >
              {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                <TouchableOpacity
                  key={option.value}
                  onPress={() => setGranularity(option.value)}
                  className={`px-4 py-2 rounded-lg ${granularity === option.value ? "bg-action-primary-bg" : "bg-transparent"}`}
                >
                  <Text
                    className={`text-xs font-mono font-bold ${granularity === option.value ? "text-text-inverse" : "text-text-muted"}`}
                  >
                    {option.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity
              className="w-9 h-9 rounded-lg bg-surface-card border border-border-default items-center justify-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => {
                void Promise.all([
                  refetch(),
                  fetchStudyDetails(days, granularity),
                ]);
              }}
            >
              <RefreshCw size={15} color={colors.text.muted} />
            </TouchableOpacity>
          </View>

          {(globalThis as { __DEV__?: boolean }).__DEV__ ? (
            <View className="mt-3 flex-row gap-3">
              <TouchableOpacity
                onPress={() => router.push("/performance/analytics-debug")}
              >
                <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                  Events
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityLabel="Open Voice Practice"
                onPress={() => router.push(mobileRoutes.voice())}
              >
                <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                  Voice Practice
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityLabel="Open Voice Lab"
                onPress={() => router.push(mobileRoutes.voiceLab())}
              >
                <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                  Voice Lab
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        {studyDetailsFailed ? (
          <View
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="mb-6 rounded-xl border border-border-default bg-surface-card p-4"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="font-semibold text-text-primary">
              Some trends are unavailable
            </Text>
            <Text className="mt-1 text-sm leading-5 text-text-muted">
              We couldn't load the detailed study-time trends. Your summary is
              still available.
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              className="mt-3 self-start rounded-lg bg-action-primary-bg px-4 py-2"
              onPress={() => void fetchStudyDetails(days, granularity)}
            >
              <Text className="text-sm font-semibold text-text-inverse">
                Try again
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <View
          testID="stats-kpi-strip"
          className="flex-row flex-wrap gap-2 mb-6"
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
                {formatDuration(study_time?.total_minutes || 0)}
              </Text>
              <Text
                numberOfLines={1}
                className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
              >
                Total Time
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
                {formatWordCount(reading_stats?.total_words || 0)}
              </Text>
              <Text
                numberOfLines={1}
                className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
              >
                Words Read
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
                {reading_stats?.articles_count || 0}
              </Text>
              <Text
                numberOfLines={1}
                className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
              >
                Articles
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
                {profile ? Math.round((profile.clear_rate || 0) * 100) : 0}%
              </Text>
              <Text
                numberOfLines={1}
                className="text-text-muted text-[8px] font-bold uppercase tracking-wide"
              >
                Clear Rate
              </Text>
            </View>
          </View>
        </View>

        <SectionCard
          title="Learning Trends"
          action={
            <TouchableOpacity
              testID="stats-learning-trends-export"
              onPress={handleExportLearningTrends}
              disabled={exportingTrends || isStudyTimeDetailLoading}
              className="h-9 w-9 items-center justify-center rounded-lg border border-border-default bg-surface-raised"
              style={nativeWindFallbacks.borderDefault}
              accessibilityLabel="Export Learning Trends"
            >
              <Download size={14} color={colors.text.muted} />
            </TouchableOpacity>
          }
        >
          {isStudyTimeDetailLoading ? (
            <View
              testID="stats-learning-trends-loading"
              style={[
                themedStyles.trendLoadingContainer,
                trendContentHeight === null
                  ? null
                  : { minHeight: trendContentHeight },
              ]}
            >
              <ActivityIndicator
                size="small"
                color={colors.data.studyTimeReading}
              />
              <Text className="mt-3 text-[10px] font-mono font-bold uppercase tracking-widest text-text-muted">
                Loading Trends
              </Text>
            </View>
          ) : (
            <View
              testID="stats-learning-trends-content"
              onLayout={handleTrendContentLayout}
            >
              <DailyTrendChart dailyData={dayData} />
            </View>
          )}
        </SectionCard>

        <SectionCard title="Learning Activity">
          <LearningActivityHeatmap dailyData={yearlyDayData} />
        </SectionCard>

        <SectionCard title="Podcast Listening Ranking">
          <PodcastRanking channels={podcastChannels} />
        </SectionCard>
      </ScrollView>
    </SafeAreaView>
  );
}
