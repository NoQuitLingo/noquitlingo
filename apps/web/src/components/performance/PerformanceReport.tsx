import { useEffect, useState } from "react";
import {
  Clock,
  BookOpen,
  FileText,
  AlertTriangle,
  Target,
  Download,
} from "lucide-react";
import {
  getPerformanceWindowDays,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { type MessageDescriptor, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import Card from "./cards/Card";
import StudyTimeChart from "./widgets/StudyTimeChart";
import PodcastChannelRanking from "./widgets/PodcastChannelRanking";
import StudyContributionGraph from "./widgets/StudyContributionGraph";
import PerformanceReportSkeleton from "./PerformanceReportSkeleton";
import {
  buildLearningTrendsCsv,
  selectLearningActivityDailyData,
} from "./learningActivityData";

import { apiGet } from "../../api/auth";
import AppTopNav from "../layout/AppTopNav";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

interface StudyTimeSummary {
  total_minutes: number;
  breakdown?: {
    youtube?: number;
    sentence_review?: number;
    article_review?: number;
    review?: number;
  };
}

interface DailyStudyEntry {
  date: string;
  label?: string;
  period_start?: string;
  period_end?: string;
  total: number;
  reading: number;
  visual_reading?: number;
  youtube?: number;
  sentence_study: number;
  voice: number;
  sentence_review?: number;
  article_review?: number;
  review?: number;
  podcast?: number;
  podcast_normal?: number;
  podcast_intensive?: number;
}

interface StudyTimeDetailData {
  daily: DailyStudyEntry[];
  podcast_channels: PodcastChannelEntry[];
}

interface PodcastChannelEntry {
  feed_id: number;
  title: string;
  image_url?: string | null;
  total_seconds: number;
  total_minutes: number;
}

interface ReadingStats {
  total_words: number;
  articles_count: number;
}

interface SentenceProfile {
  recommendation?: string;
  clear_rate?: number;
  unclear_count: number;
  vocab_gap_count: number;
  grammar_gap_count: number;
  meaning_gap_count?: number;
  collocation_gap_count: number;
  total_sentences_studied: number;
  clear_count: number;
}

interface PerformanceData {
  study_time: StudyTimeSummary;
  reading_stats: ReadingStats;
}

const GRANULARITY_LABEL_KEYS: Record<PerformanceGranularity, MessageKey> = {
  day: "learning:performance.granularity.day",
  week: "learning:performance.granularity.week",
  month: "learning:performance.granularity.month",
};

/**
 * Unified Learning Analytics Dashboard
 * Combines: Study Time, Reading Stats, and Sentence Study Profile
 */
const PerformanceReport = () => {
  const { formatMessage, formatter, t } = useI18n();
  const [data, setData] = useState<PerformanceData | null>(null);
  const [profile, setProfile] = useState<SentenceProfile | null>(null);
  const [studyTimeDetail, setStudyTimeDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [contributionDaily, setContributionDaily] = useState<DailyStudyEntry[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<MessageDescriptor | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [granularity, setGranularity] = useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      apiGet(`/api/performance?days=${days}&granularity=${granularity}`),
      apiGet("/api/sentence-study/profile"),
      apiGet(
        `/api/performance/study-time?days=${days}&granularity=${granularity}&tz=${encodeURIComponent(userTimezone)}`,
      ),
    ])
      .then(([performanceData, profileData, studyTimeData]) => {
        if (cancelled) return;
        setData(performanceData as PerformanceData);
        setProfile(profileData as SentenceProfile);
        setStudyTimeDetail(studyTimeData as StudyTimeDetailData);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          resolveWebActionFailure(
            error,
            {
              titleDescriptor: {
                id: "learning:performance.errors.unavailableTitle",
              },
              messageDescriptor: {
                id: "learning:performance.errors.unavailableMessage",
              },
            },
            { operation: "performance.insights.load" },
          ).messageDescriptor,
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, granularity, reloadVersion, userTimezone]);

  useEffect(() => {
    let cancelled = false;

    apiGet(
      `/api/performance/study-time?days=365&granularity=day&tz=${encodeURIComponent(userTimezone)}`,
    )
      .then((studyTimeData) => {
        if (cancelled) return;
        const payload = studyTimeData as StudyTimeDetailData;
        setContributionDaily(payload.daily || []);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        reportWebActionFailure(error, {
          operation: "performance.contribution.load",
          severity: "warning",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [userTimezone]);

  const study_time = data?.study_time;
  const reading_stats = data?.reading_stats;

  useDetailedActivitySource({
    ownerId: "web:performance-insights",
    domain: "insights",
    activity: "inspecting",
    title: t("learning:performance.activityTitle"),
    data: {
      loading,
      granularity,
      windowDays: days,
      summary: data
        ? {
            studyMinutes: study_time?.total_minutes,
            totalWords: reading_stats?.total_words,
            articles: reading_stats?.articles_count,
            sentencesStudied: profile?.total_sentences_studied,
            clearRate: profile?.clear_rate,
          }
        : undefined,
    },
  });

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab="stats" />
      <section className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain bg-surface-canvas">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto max-w-7xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:p-5 sm:pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12 md:pb-12">
          {/* Header */}
          <header className="mb-3 flex flex-col justify-between gap-4 sm:mb-4 sm:gap-6">
            {/* Date Range Selector */}
            <div className="flex flex-col items-end gap-4">
              <div className="flex rounded-xl border border-border-default bg-surface-raised p-1 backdrop-blur-sm">
                {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => {
                      setLoading(true);
                      setGranularity(option.value);
                    }}
                    className={`px-4 py-2 rounded-lg text-xs font-mono font-bold transition-all ${
                      granularity === option.value
                        ? "bg-action-primary-bg text-text-inverse shadow-accent"
                        : "text-text-muted hover:bg-surface-card hover:text-text-primary"
                    }`}
                  >
                    {t(GRANULARITY_LABEL_KEYS[option.value])}
                  </button>
                ))}
              </div>
            </div>
          </header>
          {loadError && data ? (
            <div
              role="alert"
              className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg"
            >
              <span>
                {formatMessage(loadError)}{" "}
                {t("learning:performance.errors.previousShown")}
              </span>
              <button
                type="button"
                className="font-semibold underline underline-offset-2"
                onClick={() => setReloadVersion((version) => version + 1)}
              >
                {t("learning:performance.actions.retry")}
              </button>
            </div>
          ) : null}
          {loading ? (
            <PerformanceReportSkeleton />
          ) : !data ? (
            <div className="flex min-h-[45vh] items-center justify-center p-8 text-center text-status-error-fg">
              <div
                role="alert"
                className="rounded-2xl border border-status-error-fg/30 bg-status-error-fg/5 p-6 shadow-card backdrop-blur-xl"
              >
                <AlertTriangle className="mx-auto mb-4 h-12 w-12 opacity-50" />
                <div className="mb-2 text-lg font-bold">
                  {t("learning:performance.errors.unavailableTitle")}
                </div>
                <div className="text-sm opacity-80">
                  {loadError
                    ? formatMessage(loadError)
                    : t("learning:performance.errors.unavailableMessage")}
                </div>
                <button
                  type="button"
                  className="mt-4 rounded-lg bg-action-primary-bg px-4 py-2 text-sm font-semibold text-action-primary-fg"
                  onClick={() => setReloadVersion((version) => version + 1)}
                >
                  {t("learning:performance.actions.retry")}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* KPI Cards Row */}
              <div className="mb-8 grid grid-cols-2 sm:grid-cols-4 gap-2 sm:mb-10 sm:gap-4 md:mb-12 md:gap-6">
                {/* Study Time Card */}
                <div
                  data-testid="stats-kpi-card"
                  className="relative flex items-center min-w-0 gap-2 overflow-hidden rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl transition-all sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
                >
                  <Clock
                    className="h-4 w-4 shrink-0 text-text-primary opacity-80 sm:h-6 sm:w-6 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                      {formatter.formatDuration(
                        (study_time?.total_minutes || 0) * 60,
                        { maxUnits: 2, unitDisplay: "narrow" },
                      )}
                    </div>
                    <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                      {t("learning:performance.kpis.totalTime")}
                    </div>
                  </div>
                </div>

                {/* Reading Words Card */}
                <div
                  data-testid="stats-kpi-card"
                  className="relative flex items-center min-w-0 gap-2 rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl transition-all sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
                >
                  <BookOpen
                    className="h-4 w-4 shrink-0 text-text-primary opacity-80 sm:h-6 sm:w-6 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                      {formatter.formatNumber(reading_stats?.total_words || 0, {
                        notation: "compact",
                        maximumFractionDigits: 1,
                      })}
                    </div>
                    <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                      {t("learning:performance.kpis.wordsRead")}
                    </div>
                  </div>
                </div>

                {/* Articles Count Card */}
                <div
                  data-testid="stats-kpi-card"
                  className="relative flex items-center min-w-0 gap-2 rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl transition-all sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
                >
                  <FileText
                    className="h-4 w-4 shrink-0 text-text-primary opacity-80 sm:h-6 sm:w-6 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                      {formatter.formatNumber(
                        reading_stats?.articles_count || 0,
                      )}
                    </div>
                    <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                      {t("learning:performance.kpis.articles")}
                    </div>
                  </div>
                </div>

                {/* Clear Rate Card */}
                <div
                  data-testid="stats-kpi-card"
                  className="relative flex items-center min-w-0 gap-2 rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl transition-all sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
                >
                  <Target
                    className="h-4 w-4 shrink-0 text-text-primary opacity-80 sm:h-6 sm:w-6 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                      {formatter.formatNumber(profile?.clear_rate || 0, {
                        style: "percent",
                        maximumFractionDigits: 0,
                      })}
                    </div>
                    <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                      {t("learning:performance.kpis.clearRate")}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card
                  title={t("learning:performance.sections.trends")}
                  action={
                    <button
                      aria-label={t("learning:performance.actions.export")}
                      title={t("learning:performance.actions.export")}
                      onClick={() => {
                        const csv = buildLearningTrendsCsv(
                          studyTimeDetail?.daily || [],
                          [
                            t("learning:performance.csv.period"),
                            t("learning:performance.csv.totalMinutes"),
                            t("learning:performance.csv.readingMinutes"),
                            t("learning:performance.csv.visualReadingMinutes"),
                            t("learning:performance.csv.youtubeMinutes"),
                            t("learning:performance.csv.sentenceMinutes"),
                            t("learning:performance.csv.voiceMinutes"),
                            t("learning:performance.csv.reviewMinutes"),
                            t("learning:performance.csv.podcastNormalMinutes"),
                            t(
                              "learning:performance.csv.podcastIntensiveMinutes",
                            ),
                          ],
                        );
                        const blob = new Blob([csv], { type: "text/csv" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `learning-trends-${granularity}-${new Date().toISOString().split("T")[0]}.csv`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-default bg-surface-raised text-text-muted transition-all hover:border-border-hover hover:bg-surface-card hover:text-text-primary"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  }
                >
                  <div className="pt-2">
                    <StudyTimeChart dailyData={studyTimeDetail?.daily || []} />
                  </div>
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title={t("learning:performance.sections.activity")}>
                  <StudyContributionGraph
                    dailyData={selectLearningActivityDailyData({
                      contributionDaily,
                      trendDaily: studyTimeDetail?.daily || [],
                    })}
                  />
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title={t("learning:performance.sections.podcastRanking")}>
                  <PodcastChannelRanking
                    channels={studyTimeDetail?.podcast_channels || []}
                  />
                </Card>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
};

export default PerformanceReport;
