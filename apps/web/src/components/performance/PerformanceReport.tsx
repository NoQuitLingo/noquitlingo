import { useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useToast } from "../ui/Toast";
import {
  Clock,
  BookOpen,
  FileText,
  AlertTriangle,
  Target,
  Download,
  RefreshCw,
} from "lucide-react";
import {
  assertReadRefreshSucceeded,
  getPerformanceWindowDays,
  usePerformanceStats,
  useStudyTimeDetail,
  useStatisticsCalendar,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { type MessageKey } from "@lumoralingo/i18n";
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

import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import AppTopNav from "../layout/AppTopNav";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

const GRANULARITY_LABEL_KEYS: Record<PerformanceGranularity, MessageKey> = {
  day: "learning:performance.granularity.day",
  week: "learning:performance.granularity.week",
  month: "learning:performance.granularity.month",
};

export function PerformanceRefreshNotice({
  showingSavedData,
  onRetry,
}: {
  showingSavedData: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3 text-sm text-status-warning-fg"
    >
      <span>{t("learning:performance.errors.unavailableMessage")}</span>
      {showingSavedData ? (
        <span>{t("learning:performance.errors.previousShown")}</span>
      ) : null}
      <button
        type="button"
        className="font-semibold underline underline-offset-2"
        onClick={onRetry}
      >
        {t("learning:performance.actions.retry")}
      </button>
    </div>
  );
}

/**
 * Unified Learning Analytics Dashboard
 * Combines: Study Time, Reading Stats, and Sentence Study Profile
 */
const PerformanceReport = () => {
  const { formatter, t, locale } = useI18n();
  const [granularity, setGranularity] = useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const calendar = useStatisticsCalendar();
  const runtime = {
    cache: getWebClientCache(),
    queryClient: getWebClientReadQueryClient(),
    request: authFetch,
    calendar,
    locale,
  };
  const {
    stats: data,
    profile,
    isLoading,
    error,
    profileError,
    showingSavedData,
    asOf,
    refetch,
  } = usePerformanceStats(days, granularity, runtime);
  const detailQuery = useStudyTimeDetail(days, granularity, runtime);
  const yearQuery = useStudyTimeDetail(365, "day", runtime);
  const studyTimeDetail = detailQuery.data;
  const contributionDaily = yearQuery.data?.daily ?? [];
  const hasData = Boolean(data || profile || studyTimeDetail || yearQuery.data);
  const loading =
    !hasData && (isLoading || detailQuery.isLoading || yearQuery.isLoading);
  const loadError =
    error || profileError || detailQuery.error || yearQuery.error;
  const refresh = () =>
    Promise.all([
      refetch(),
      detailQuery.refetch({ cancelRefetch: false }),
      yearQuery.refetch({ cancelRefetch: false }),
    ]);
  const { addToast } = useToast();
  const [refreshing, setRefreshing] = useState(false);
  const refreshFlight = useRef<object | null>(null);
  useEffect(() => {
    setRefreshing(false);
    return () => {
      refreshFlight.current = null;
    };
  }, [granularity]);
  const manualRefresh = async () => {
    if (refreshFlight.current) return;
    const flight = {};
    refreshFlight.current = flight;
    const isCurrent = authService.captureRuntimeGuard();
    setRefreshing(true);
    try {
      assertReadRefreshSucceeded(await refresh());
    } catch {
      if (refreshFlight.current === flight && isCurrent())
        addToast(t("common:refreshFailures.statistics"), "info", 4500);
    } finally {
      if (refreshFlight.current === flight) {
        refreshFlight.current = null;
        setRefreshing(false);
      }
    }
  };
  useEffect(() => {
    if (loadError)
      reportWebActionFailure(loadError, {
        operation: "performance.insights.load",
        severity: "warning",
      });
  }, [loadError]);
  const detailPlaceholder = (
    <p className="py-8 text-center text-sm text-text-muted">
      {t(
        detailQuery.error
          ? "learning:performance.errors.detailsMessage"
          : "common:status.loading",
      )}
    </p>
  );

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
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="stats" />
      <section className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain bg-surface-canvas lg:bg-surface-desktopCanvas">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas lg:hidden" />
        <div className="fixed inset-0 opacity-30 pointer-events-none lg:hidden">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none lg:hidden"
          style={{
            backgroundImage:
              "linear-gradient(color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <div className="relative z-10 mx-auto max-w-7xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:p-5 sm:pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:p-12 md:pb-12">
          {/* Header */}
          <header className="mb-3 flex flex-col justify-between gap-4 sm:mb-4 sm:gap-6">
            {/* Date Range Selector */}
            <div className="flex items-center justify-end gap-4">
              <button
                type="button"
                aria-label={t("learning:performance.actions.refresh")}
                disabled={refreshing}
                onClick={() => void manualRefresh()}
                className="rounded-lg p-3 text-text-muted hover:text-text-primary disabled:opacity-50"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="flex rounded-xl border border-border-default bg-surface-raised p-1 backdrop-blur-sm">
                {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => {
                      setGranularity(option.value);
                    }}
                    className={`px-4 py-2 rounded-lg text-xs font-mono font-bold transition-all ${
                      granularity === option.value
                        ? "bg-action-primary-bg text-text-inverse shadow-accent"
                        : "text-text-muted hover:bg-surface-cardHover hover:text-text-primary"
                    }`}
                  >
                    {t(GRANULARITY_LABEL_KEYS[option.value])}
                  </button>
                ))}
              </div>
            </div>
          </header>
          {hasData &&
          ((error && !data) ||
            (profileError && !profile) ||
            (detailQuery.error && !detailQuery.data) ||
            (yearQuery.error && !yearQuery.data)) ? (
            <PerformanceRefreshNotice
              showingSavedData={false}
              onRetry={() => {
                void refresh();
              }}
            />
          ) : null}
          {showingSavedData && asOf ? (
            <p role="status" className="mb-4 text-sm text-text-muted">
              {t("learning:performance.errors.savedCoverage", {
                date: formatter.formatInstant(asOf),
              })}
            </p>
          ) : null}
          {loading ? (
            <PerformanceReportSkeleton />
          ) : !hasData ? (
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
                  {t("learning:performance.errors.unavailableMessage")}
                </div>
                <button
                  type="button"
                  className="mt-4 rounded-lg bg-action-primary-bg px-4 py-2 text-sm font-semibold text-action-primary-fg"
                  onClick={() => {
                    void refresh();
                  }}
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
                      {study_time
                        ? formatter.formatDuration(
                            study_time.total_minutes * 60,
                            { maxUnits: 2, unitDisplay: "narrow" },
                          )
                        : "—"}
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
                      {reading_stats
                        ? formatter.formatNumber(reading_stats.total_words, {
                            notation: "compact",
                            maximumFractionDigits: 1,
                          })
                        : "—"}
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
                      {reading_stats
                        ? formatter.formatNumber(reading_stats.articles_count)
                        : "—"}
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
                      {profile
                        ? formatter.formatNumber(profile.clear_rate, {
                            style: "percent",
                            maximumFractionDigits: 0,
                          })
                        : "—"}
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
                      disabled={!studyTimeDetail}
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
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-default bg-surface-raised text-text-muted transition-all hover:border-border-hover hover:bg-surface-cardHover hover:text-text-primary"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  }
                >
                  <div className="pt-2">
                    {studyTimeDetail ? (
                      <StudyTimeChart dailyData={studyTimeDetail.daily} />
                    ) : (
                      detailPlaceholder
                    )}
                  </div>
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title={t("learning:performance.sections.activity")}>
                  {yearQuery.data ? (
                    <StudyContributionGraph
                      key={`${runtime.cache.getScope()}:${calendar.timezone}`}
                      dailyData={selectLearningActivityDailyData({
                        contributionDaily,
                        trendDaily: [],
                      })}
                    />
                  ) : (
                    <p className="py-8 text-center text-sm text-text-muted">
                      {t(
                        yearQuery.error
                          ? "learning:performance.errors.detailsMessage"
                          : "common:status.loading",
                      )}
                    </p>
                  )}
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title={t("learning:performance.sections.podcastRanking")}>
                  {studyTimeDetail ? (
                    <PodcastChannelRanking
                      channels={studyTimeDetail.podcast_channels}
                    />
                  ) : (
                    detailPlaceholder
                  )}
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
