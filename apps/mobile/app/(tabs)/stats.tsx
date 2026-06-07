import {
  ActivityIndicator,
  Alert,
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
  getPerformanceWindowLabel,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { apiGet } from "@lumoralingo/api";
import {
  AlertTriangle,
  BarChart2,
  BookOpen,
  Brain,
  Clock,
  Download,
  FileText,
  Lightbulb,
  RefreshCw,
  Target,
} from "lucide-react-native";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import {
  cacheDirectory,
  EncodingType,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import { trackScreenView } from "../../src/utils/analyticsTracker";
import {
  CHART_COLORS,
  DailyTrendChart,
  LearningActivityHeatmap,
  MemoryCurveChart,
  PodcastRanking,
  SectionCard,
  type DailyStudyEntry,
  type MemoryCurveData,
  type PodcastChannelEntry,
} from "../../src/features/performance/components/PerformanceWidgets";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens, rgbaToken } from "../../src/styles/tokens";

interface StudyTimeDetailData {
  daily: DailyStudyEntry[];
  podcast_channels: PodcastChannelEntry[];
}

const styles = StyleSheet.create({
  surfaceStrong: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.96),
    borderWidth: 1,
    borderColor: colorTokens.border.subtle,
  },
  cardShadow: {
    shadowColor: colorTokens.text.primary,
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  headerBadge: {
    backgroundColor: rgbaToken(colorTokens.status.infoRgb, 0.1),
    borderWidth: 1,
    borderColor: rgbaToken(colorTokens.status.infoRgb, 0.2),
  },
});

const buildLearningTrendsCsv = (dailyData: DailyStudyEntry[]): string => {
  const headers = [
    "Period",
    "Total (min)",
    "Reading (min)",
    "Visual Reading (min)",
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
    Math.round((d.visual_reading || 0) / 60),
    Math.round(d.sentence_study / 60),
    Math.round(d.voice / 60),
    Math.round((d.review || 0) / 60),
    Math.round(((d.podcast_normal ?? d.podcast) || 0) / 60),
    Math.round((d.podcast_intensive || 0) / 60),
  ]);

  return [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
};

export default function StatsScreen() {
  const router = useRouter();
  const [granularity, setGranularity] =
    useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const windowLabel = getPerformanceWindowLabel(granularity);
  const { stats, profile, isLoading, refetch } = usePerformanceStats(
    days,
    granularity,
  );
  const [studyTimeDetail, setStudyTimeDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [yearlyStudyDetail, setYearlyStudyDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [exportingTrends, setExportingTrends] = useState(false);

  const userTimezone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    [],
  );

  const fetchStudyDetails = async (
    windowDays: number,
    selectedGranularity: PerformanceGranularity,
  ) => {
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

      setStudyTimeDetail({
        daily: Array.isArray(normalizedDetail.daily)
          ? normalizedDetail.daily
          : [],
        podcast_channels: Array.isArray(normalizedDetail.podcast_channels)
          ? normalizedDetail.podcast_channels
          : [],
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
      console.error("Failed to load study-time details:", error);
      setStudyTimeDetail({ daily: [], podcast_channels: [] });
      setYearlyStudyDetail({ daily: [], podcast_channels: [] });
    }
  };

  useEffect(() => {
    trackScreenView("stats", { window_days: days, granularity });
  }, [days, granularity]);

  useEffect(() => {
    void fetchStudyDetails(days, granularity);
  }, [days, granularity, userTimezone]);

  if (isLoading || !stats) {
    return (
      <SafeAreaView
        edges={["top", "left", "right"]}
        className="flex-1 bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color={colorTokens.text.primary} />
          <Text className="text-action-primary-bg text-xs font-bold tracking-[0.25em] mt-4">
            ANALYZING METRICS...
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const { study_time, reading_stats, memory_curve } = stats;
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
      } else {
        Alert.alert("Exported", `CSV saved to ${fileUri}`);
      }
    } catch (error: any) {
      Alert.alert("Export failed", error?.message || "Unknown error");
    } finally {
      setExportingTrends(false);
    }
  };

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <ScrollView
        className="flex-1 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        <View className="mb-8">
          <View className="flex-row items-center gap-2 mb-2">
            <View className="px-2 py-0.5 rounded" style={styles.headerBadge}>
              <Text className="text-action-primary-bg text-[10px] font-bold uppercase tracking-widest">
                Analytics
              </Text>
            </View>
          </View>
          <Text className="text-text-primary text-4xl font-serif font-bold tracking-tight">
            Performance
          </Text>

          <View className="mt-4 flex-row items-center justify-between">
            <View
              className="flex-row rounded-xl bg-surface-raised p-1"
              style={styles.surfaceStrong}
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
              <RefreshCw size={15} color={colorTokens.text.muted} />
            </TouchableOpacity>
          </View>

          <View className="mt-3 flex-row gap-3">
            <TouchableOpacity onPress={() => router.push("/performance/debug")}>
              <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                Algo
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push("/performance/memory-debug")}
            >
              <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                Curve
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push("/performance/analytics-debug")}
            >
              <Text className="text-[10px] uppercase tracking-widest text-text-muted">
                Events
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View testID="stats-kpi-strip" className="flex-row gap-2 mb-6">
          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <Clock
              size={16}
              color={colorTokens.text.primary}
              className="mb-1.5 opacity-70"
            />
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
            <Text
              numberOfLines={1}
              className="text-[8px] uppercase tracking-wide mt-1"
              style={{ color: rgbaToken(colorTokens.status.infoRgb, 0.8) }}
            >
              Last {windowLabel}
            </Text>
          </View>

          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <BookOpen
              size={16}
              color={CHART_COLORS.podcast}
              className="mb-1.5 opacity-80"
            />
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

          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <FileText
              size={16}
              color={CHART_COLORS.sentence}
              className="mb-1.5 opacity-80"
            />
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

          <View
            testID="stats-kpi-card"
            className="flex-1 min-w-0 rounded-xl p-3"
            style={[styles.surfaceStrong, styles.cardShadow]}
          >
            <Target
              size={16}
              color={CHART_COLORS.review}
              className="mb-1.5 opacity-80"
            />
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

        <SectionCard
          title="Learning Trends"
          icon={<BarChart2 size={16} color={CHART_COLORS.reading} />}
          action={
            <TouchableOpacity
              testID="stats-learning-trends-export"
              onPress={handleExportLearningTrends}
              disabled={exportingTrends}
              className="flex-row items-center gap-1.5 rounded-lg border border-border-default bg-surface-raised px-3 py-1.5"
              style={nativeWindFallbacks.borderDefault}
              accessibilityLabel="Export Learning Trends"
            >
              <Download size={14} color={colorTokens.text.muted} />
              <Text className="text-xs font-mono text-text-muted">
                {exportingTrends ? "Exporting" : "Export"}
              </Text>
            </TouchableOpacity>
          }
        >
          <DailyTrendChart dailyData={dayData} />
        </SectionCard>

        <SectionCard
          title="Learning Activity"
          icon={<BarChart2 size={16} color={CHART_COLORS.reading} />}
        >
          <LearningActivityHeatmap dailyData={yearlyDayData} />
        </SectionCard>

        <SectionCard
          title="Podcast Listening Ranking"
          icon={<BarChart2 size={16} color={CHART_COLORS.reading} />}
        >
          <PodcastRanking channels={podcastChannels} />
        </SectionCard>

        {profile && profile.unclear_count > 0 ? (
          <SectionCard
            title="Problem Distribution"
            icon={<AlertTriangle size={16} color={CHART_COLORS.review} />}
          >
            <View>
              {[
                {
                  label: "Vocabulary",
                  count: profile.vocab_gap_count,
                  color: CHART_COLORS.reading,
                },
                {
                  label: "Grammar",
                  count: profile.grammar_gap_count,
                  color: CHART_COLORS.voice,
                },
                {
                  label: "Meaning",
                  count: profile.meaning_gap_count || 0,
                  color: CHART_COLORS.review,
                },
                {
                  label: "Collocation",
                  count: profile.collocation_gap_count,
                  color: CHART_COLORS.podcast,
                },
              ].map((item, index) => (
                <View
                  key={`${item.label}-${index}`}
                  className="flex-row items-center mb-3"
                >
                  <Text className="w-24 text-xs font-mono uppercase tracking-widest text-text-muted">
                    {item.label}
                  </Text>
                  <View className="relative h-2 flex-1 overflow-hidden rounded-full bg-surface-raised mr-3">
                    <View
                      className="absolute inset-y-0 left-0 rounded-full"
                      style={{
                        width: `${Math.min((item.count / profile.unclear_count) * 100, 100)}%`,
                        backgroundColor: item.color,
                      }}
                    />
                  </View>
                  <Text
                    className="w-8 text-right text-xs font-mono font-bold"
                    style={{ color: item.color }}
                  >
                    {item.count}
                  </Text>
                </View>
              ))}
            </View>

            <View
              className="mt-3 pt-3 border-t border-border-default flex-row justify-between"
              style={nativeWindFallbacks.borderTopDefault}
            >
              <Text className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
                Total: {profile.total_sentences_studied} sentences
              </Text>
              <Text className="text-[10px] font-mono uppercase tracking-wider text-text-muted">
                {profile.clear_count} cleared / {profile.unclear_count} needs
                work
              </Text>
            </View>
          </SectionCard>
        ) : null}

        <SectionCard
          title="Memory Curve"
          icon={<Brain size={16} color={CHART_COLORS.reading} />}
        >
          <MemoryCurveChart
            data={memory_curve as MemoryCurveData | undefined}
          />
        </SectionCard>

        {profile?.insights && profile.insights.length > 0 ? (
          <SectionCard
            title="Insights"
            icon={<Lightbulb size={16} color={CHART_COLORS.review} />}
          >
            {profile.insights.map((insight: string, index: number) => (
              <Text
                key={`${index}-${insight.slice(0, 12)}`}
                className="text-text-secondary text-sm mb-2 font-serif leading-relaxed"
              >
                • {insight}
              </Text>
            ))}
          </SectionCard>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
