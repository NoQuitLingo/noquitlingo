import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useToast } from "../ui/Toast";
import {
  Clock,
  BookOpen,
  FileText,
  AlertTriangle,
  CalendarDays,
  Download,
} from "lucide-react";
import {
  assertReadRefreshSucceeded,
  getPerformanceWindowDays,
  usePerformanceStats,
  useStudyTimeDetail,
  useStatisticsCalendar,
  useCacheAdmission,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import { type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import Card from "./cards/Card";
import StudyTimeChart from "./widgets/StudyTimeChart";
import PodcastChannelRanking from "./widgets/PodcastChannelRanking";
import StudyContributionGraph from "./widgets/StudyContributionGraph";
import {
  LearningTrendsSkeleton,
  LearningActivitySkeleton,
  PodcastRankingSkeleton,
} from "./PerformanceReportSkeleton";
import { StatsMetricValue } from "./StatsMetricValue";
import { useStatsEntrance } from "./useStatsEntrance";
import { useStatsScrollContinuity } from "./useStatsScrollContinuity";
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

// Recovery presentation for missing report data, not retained refresh failures.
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
 * Combines: Study Time, Reading Stats, and Active Days
 */
const PerformanceReport = () => {
  const { formatter, t, locale } = useI18n();
  const [{ granularity, visit }, setPeriod] = useState({
    granularity: "day" as PerformanceGranularity,
    visit: 0,
  });
  const days = getPerformanceWindowDays(granularity);
  const calendar = useStatisticsCalendar();
  const runtime = {
    cache: getWebClientCache(),
    queryClient: getWebClientReadQueryClient(),
    request: authFetch,
    calendar,
    locale,
  };
  const admission = useCacheAdmission(runtime.cache);
  const scopeKey = `${admission.scope}:${admission.epoch}:${calendar.timezone}`;
  const visitKey = `${scopeKey}:${visit}`;
  const { scrollRef, contentRef, capture } = useStatsScrollContinuity(scopeKey);
  const {
    stats: data,
    activeDays,
    coverage: summaryCoverage,
    isLoading,
    error,
    refetch,
  } = usePerformanceStats(days, granularity, runtime);
  const detailQuery = useStudyTimeDetail(days, granularity, runtime);
  const yearQuery = useStudyTimeDetail(365, "day", runtime);
  const studyTimeDetail = detailQuery.data;
  const contributionDaily = yearQuery.data?.daily ?? [];
  const hasData = Boolean(data || studyTimeDetail || yearQuery.data);
  const loading =
    !hasData && (isLoading || detailQuery.isLoading || yearQuery.isLoading);
  const {
    ref: kpiRef,
    entered,
    reducedMotion,
  } = useStatsEntrance(visitKey, Boolean(data));
  const metricMotion = { visitKey, entered, reducedMotion };
  const loadError = error || detailQuery.error || yearQuery.error;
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
  const unavailableSection = (
    <p className="py-8 text-center text-sm text-text-muted">
      {t("learning:performance.errors.sectionUnavailable")}
    </p>
  );

  const study_time = data?.study_time;
  const reading_stats = data?.reading_stats;
  const emptyPeriod = Boolean(
    data &&
    summaryCoverage === "complete" &&
    !error &&
    !activeDays &&
    !study_time?.total_seconds &&
    !study_time?.total_minutes &&
    !reading_stats?.total_words &&
    !reading_stats?.articles_count &&
    !reading_stats?.sessions_count &&
    studyTimeDetail &&
    detailQuery.coverage === "complete" &&
    !detailQuery.error &&
    studyTimeDetail.podcast_channels.length === 0 &&
    !studyTimeDetail.daily.some((day) => day.total > 0),
  );
  const showPodcastRanking =
    !studyTimeDetail ||
    detailQuery.coverage !== "complete" ||
    studyTimeDetail.podcast_channels.length > 0;

  const detailScope = JSON.stringify([scopeKey, calendar.dateKey]);
  const currentDetail = useMemo(
    () =>
      studyTimeDetail
        ? {
            detailScope,
            visitKey,
            studyTimeDetail,
            trendDaily: emptyPeriod ? [] : studyTimeDetail.daily,
            emptyPeriod,
          }
        : null,
    [detailScope, visitKey, studyTimeDetail, emptyPeriod],
  );
  const [lastDetail, setLastDetail] = useState(currentDetail);
  // A range change may keep the previous view mounted, never its visible data
  // or export capability. An admission/date change or error drops that view.
  const mountedDetail =
    currentDetail ??
    (!detailQuery.error && lastDetail?.detailScope === detailScope
      ? lastDetail
      : null);
  if (mountedDetail !== lastDetail) setLastDetail(mountedDetail);
  const deferredRanking = useDeferredValue(mountedDetail);
  const mountedRanking =
    mountedDetail && deferredRanking?.detailScope === detailScope
      ? deferredRanking
      : null;
  const rankingReady = Boolean(
    currentDetail && mountedRanking?.visitKey === currentDetail.visitKey,
  );
  const detailUnavailable = detailQuery.error && !detailQuery.isLoading;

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
            activeDays,
          }
        : undefined,
    },
  });

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col lg:bg-surface-desktopCanvas">
      <AppTopNav activeTab="stats" />
      <section
        ref={scrollRef}
        data-stats-scroll=""
        style={{ scrollbarGutter: "stable", overflowAnchor: "none" }}
        className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain bg-surface-canvas lg:bg-surface-desktopCanvas"
      >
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

        <div
          ref={contentRef}
          className="relative z-10 mx-auto max-w-7xl p-4 pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:p-5 sm:pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:px-12 md:pt-4 md:pb-12"
        >
          {/* Header */}
          <header className="sticky top-0 z-20 mb-3 flex flex-col justify-between gap-4 bg-surface-canvas/95 backdrop-blur-xl sm:mb-4 sm:gap-6 lg:bg-surface-desktopCanvas/95">
            {/* Date Range Selector */}
            <div className="flex items-center justify-between gap-4">
              <div className="no-scrollbar flex min-w-0 items-center gap-0.5 overflow-x-auto sm:gap-1">
                {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={granularity === option.value}
                    onClick={() => {
                      if (granularity === option.value) return;
                      capture();
                      setPeriod({
                        granularity: option.value,
                        visit: visit + 1,
                      });
                    }}
                    className={`inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-focus-ring/50 sm:px-4 sm:py-3 ${
                      granularity === option.value
                        ? "border-action-primary-bg text-action-primary-bg"
                        : "rounded-t-lg border-transparent text-text-muted hover:text-text-primary hover:bg-surface-cardHover"
                    }`}
                  >
                    {t(GRANULARITY_LABEL_KEYS[option.value])}
                  </button>
                ))}
              </div>
            </div>
          </header>
          {!loading && !hasData ? (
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
                  className="mt-4 rounded-lg bg-action-primary-bg px-4 py-2 text-sm font-semibold text-action-primary-fg disabled:opacity-50"
                  disabled={refreshing}
                  onClick={() => void manualRefresh()}
                >
                  {t("learning:performance.actions.retry")}
                </button>
              </div>
            </div>
          ) : (
            <>
              {loading ? (
                <span
                  className="sr-only"
                  role="status"
                  aria-busy="true"
                  aria-label={t("learning:performance.loading.dashboard")}
                >
                  {t("learning:performance.loading.dashboard")}
                </span>
              ) : null}
              {/* Labels remain visible while each metric awaits its own data. */}
              <div
                ref={kpiRef}
                data-stats-section="summary"
                data-testid="stats-kpi-grid"
                className="mb-8 grid grid-cols-2 sm:grid-cols-4 gap-2 sm:mb-10 sm:gap-4 md:mb-12 md:gap-6"
              >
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
                      <StatsMetricValue
                        {...metricMotion}
                        value={
                          study_time ? study_time.total_minutes * 60 : null
                        }
                        format={(value) =>
                          formatter.formatDuration(Math.round(value), {
                            maxUnits: 2,
                            unitDisplay: "narrow",
                          })
                        }
                      />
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
                      <StatsMetricValue
                        {...metricMotion}
                        value={reading_stats?.total_words ?? null}
                        format={(value) =>
                          formatter.formatNumber(Math.round(value), {
                            notation: "compact",
                            maximumFractionDigits: 1,
                          })
                        }
                      />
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
                      <StatsMetricValue
                        {...metricMotion}
                        value={reading_stats?.articles_count ?? null}
                        format={(value) =>
                          formatter.formatNumber(Math.round(value))
                        }
                      />
                    </div>
                    <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                      {t("learning:performance.kpis.articles")}
                    </div>
                  </div>
                </div>

                {/* Active Days Card */}
                <div
                  data-testid="stats-kpi-card"
                  className="relative flex items-center min-w-0 gap-2 rounded-xl border border-border bg-surface-card/95 p-3 backdrop-blur-xl transition-all sm:gap-3 sm:rounded-2xl sm:p-5 md:gap-4 md:p-6"
                >
                  <CalendarDays
                    className="h-4 w-4 shrink-0 text-text-primary opacity-80 sm:h-6 sm:w-6 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                      <StatsMetricValue
                        {...metricMotion}
                        value={activeDays}
                        format={(value) =>
                          formatter.formatNumber(Math.round(value))
                        }
                      />
                    </div>
                    <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                      {t("learning:performance.kpis.activeDays")}
                    </div>
                  </div>
                </div>
              </div>

              <div
                data-stats-section="trends"
                className="mb-8 sm:mb-10 md:mb-12"
              >
                <Card
                  title={t("learning:performance.sections.trends")}
                  action={
                    emptyPeriod ? undefined : (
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
                              t(
                                "learning:performance.csv.visualReadingMinutes",
                              ),
                              t("learning:performance.csv.youtubeMinutes"),
                              t("learning:performance.csv.sentenceMinutes"),
                              t("learning:performance.csv.voiceMinutes"),
                              t("learning:performance.csv.reviewMinutes"),
                              t(
                                "learning:performance.csv.podcastNormalMinutes",
                              ),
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
                    )
                  }
                >
                  <div className="pt-2">
                    {mountedDetail ? (
                      <div
                        key={detailScope}
                        hidden={!currentDetail}
                        inert={!currentDetail}
                      >
                        <StudyTimeChart
                          active={Boolean(currentDetail)}
                          dailyData={mountedDetail.trendDaily}
                          emptyMessage={
                            mountedDetail.emptyPeriod
                              ? t("learning:performance.empty.period")
                              : undefined
                          }
                          visitKey={mountedDetail.visitKey}
                        />
                      </div>
                    ) : null}
                    {!currentDetail ? (
                      detailUnavailable ? (
                        unavailableSection
                      ) : (
                        <div aria-hidden="true">
                          <LearningTrendsSkeleton />
                        </div>
                      )
                    ) : null}
                  </div>
                </Card>
              </div>

              <div
                data-stats-section="activity"
                className="mb-8 sm:mb-10 md:mb-12"
              >
                <Card title={t("learning:performance.sections.activity")}>
                  {yearQuery.data ? (
                    <StudyContributionGraph
                      key={scopeKey}
                      visitKey={visitKey}
                      dailyData={selectLearningActivityDailyData({
                        contributionDaily,
                        trendDaily: [],
                      })}
                    />
                  ) : yearQuery.error && !yearQuery.isLoading ? (
                    unavailableSection
                  ) : (
                    <div aria-hidden="true">
                      <LearningActivitySkeleton />
                    </div>
                  )}
                </Card>
              </div>

              {showPodcastRanking ? (
                <div
                  data-stats-section="ranking"
                  className="mb-8 sm:mb-10 md:mb-12"
                >
                  <Card
                    title={t("learning:performance.sections.podcastRanking")}
                  >
                    {mountedRanking ? (
                      <div
                        key={detailScope}
                        hidden={!rankingReady}
                        inert={!rankingReady}
                      >
                        <PodcastChannelRanking
                          channels={
                            mountedRanking.studyTimeDetail.podcast_channels
                          }
                          visitKey={mountedRanking.visitKey}
                        />
                      </div>
                    ) : null}
                    {!rankingReady &&
                      (detailUnavailable ? (
                        unavailableSection
                      ) : (
                        <div aria-hidden="true">
                          <PodcastRankingSkeleton />
                        </div>
                      ))}
                  </Card>
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );
};

export default PerformanceReport;
