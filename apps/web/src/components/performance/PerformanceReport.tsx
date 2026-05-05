import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Clock,
  BookOpen,
  FileText,
  Brain,
  BarChart2,
  ChevronLeft,
  AlertTriangle,
  RefreshCw,
  Target,
  Download,
  Images,
} from "lucide-react";
import {
  getPerformanceWindowDays,
  getPerformanceWindowLabel,
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";
import Card from "./cards/Card";
import MemoryCurveChart from "./widgets/MemoryCurveChart";
import StudyTimeChart from "./widgets/StudyTimeChart";
import PodcastChannelRanking from "./widgets/PodcastChannelRanking";
import StudyContributionGraph from "./widgets/StudyContributionGraph";
import { formatDuration, formatWordCount } from "./utils";
import { selectLearningActivityDailyData } from "./learningActivityData";

import { apiGet } from "../../api/auth";
import { navigateBackOr } from "../../utils/navigation";
import AppTopNav from "../layout/AppTopNav";

interface StudyTimeSummary {
  total_minutes: number;
}

interface DailyStudyEntry {
  date: string;
  label?: string;
  period_start?: string;
  period_end?: string;
  total: number;
  reading: number;
  visual_reading?: number;
  sentence_study: number;
  voice: number;
  review?: number;
  podcast?: number;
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
  breakdown?: {
    visual_reading_seconds?: number;
    visual_reading_pages?: number;
    visual_reading_sources?: number;
  };
}

interface CurvePoint {
  day: number;
  retention: number | null;
}

interface MemoryCurve {
  actual: CurvePoint[];
  ebbinghaus: CurvePoint[];
  total_words_analyzed: number;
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
  memory_curve: MemoryCurve;
}

/**
 * Unified Learning Analytics Dashboard
 * Combines: Study Time, Reading Stats, Memory Curve, and Sentence Study Profile
 */
const PerformanceReport = () => {
  const navigate = useNavigate();
  const [data, setData] = useState<PerformanceData | null>(null);
  const [profile, setProfile] = useState<SentenceProfile | null>(null);
  const [studyTimeDetail, setStudyTimeDetail] =
    useState<StudyTimeDetailData | null>(null);
  const [contributionDaily, setContributionDaily] = useState<DailyStudyEntry[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [granularity, setGranularity] =
    useState<PerformanceGranularity>("day");
  const days = getPerformanceWindowDays(granularity);
  const windowLabel = getPerformanceWindowLabel(granularity);
  const userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    // Don't setLoading(true) here - it's either initial true or set by onClick
    Promise.all([
      apiGet(`/api/performance?days=${days}&granularity=${granularity}`),
      apiGet("/api/sentence-study/profile"),
      apiGet(
        `/api/performance/study-time?days=${days}&granularity=${granularity}&tz=${encodeURIComponent(userTimezone)}`,
      ),
    ])
      .then(([performanceData, profileData, studyTimeData]) => {
        setData(performanceData as PerformanceData);
        setProfile(profileData as SentenceProfile);
        setStudyTimeDetail(studyTimeData as StudyTimeDetailData);
        setLoading(false);
      })
      .catch((err: unknown) => {
        console.error("Fetch error:", err);
        setLoading(false);
      });
  }, [days, granularity, userTimezone]);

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
      .catch((err: unknown) => {
        console.error("Fetch contribution data error:", err);
      });

    return () => {
      cancelled = true;
    };
  }, [userTimezone]);

  const study_time = data?.study_time;
  const reading_stats = data?.reading_stats;
  const memory_curve = data?.memory_curve;
  const visualReadingSeconds = reading_stats?.breakdown?.visual_reading_seconds || 0;
  const visualReadingPages = reading_stats?.breakdown?.visual_reading_pages || 0;
  const visualReadingSources = reading_stats?.breakdown?.visual_reading_sources || 0;

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab="stats" />
      <section className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain bg-bg-base">
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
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
              <div className="flex rounded-xl border border-border-default bg-bg-elevated p-1 backdrop-blur-sm">
                {PERFORMANCE_GRANULARITY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    onClick={() => {
                      setLoading(true);
                      setGranularity(option.value);
                    }}
                    className={`px-4 py-2 rounded-lg text-xs font-mono font-bold transition-all ${
                      granularity === option.value
                        ? "bg-accent-primary text-text-inverse shadow-lg shadow-accent-primary/20"
                        : "text-text-muted hover:bg-bg-surface hover:text-text-primary"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {/* Debug Links */}
              {import.meta.env.DEV ? (
                <div className="flex gap-3">
                  <button
                    onClick={() => navigate("/debug/review-schedule")}
                    className="flex items-center gap-1 text-[10px] uppercase tracking-widest text-text-muted transition-colors hover:text-accent-primary"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Algo
                  </button>
                  <button
                    onClick={() => navigate("/debug/memory-curve")}
                    className="flex items-center gap-1 text-[10px] uppercase tracking-widest text-text-muted transition-colors hover:text-semantic-info"
                  >
                    <Brain className="w-3 h-3" />
                    Curve
                  </button>
                </div>
              ) : null}
            </div>
          </header>
          {loading ? (
            <div className="flex min-h-[45vh] flex-col items-center justify-center gap-4">
              <div className="h-16 w-16 animate-spin rounded-full border-4 border-border-subtle border-t-accent-primary" />
              <div className="text-accent-primary text-xs font-bold tracking-[0.3em] animate-pulse">
                ANALYZING METRICS...
              </div>
            </div>
          ) : !data ? (
            <div className="flex min-h-[45vh] items-center justify-center p-8 text-center text-semantic-danger">
              <div className="rounded-2xl border border-semantic-danger/30 bg-semantic-danger/5 p-6 shadow-xl backdrop-blur-xl">
                <AlertTriangle className="mx-auto mb-4 h-12 w-12 opacity-50" />
                <div className="mb-2 text-lg font-bold">DATA_FETCH_ERROR</div>
                <div className="text-xs opacity-70">
                  Please check your network connection.
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* KPI Cards Row */}
              <div className="mb-8 grid grid-cols-4 gap-2 sm:mb-10 sm:gap-4 md:mb-12 md:gap-6">
                {/* Study Time Card */}
                <div className="group relative min-w-0 overflow-hidden rounded-xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:border-accent-primary/50 sm:rounded-2xl sm:p-5 md:p-6">
                  <Clock
                    className="text-accent-primary mb-2 h-4 w-4 opacity-80 sm:mb-3 sm:h-6 sm:w-6 md:mb-4 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                    {formatDuration(study_time?.total_minutes || 0)}
                  </div>
                  <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                    Total Time
                  </div>
                  <div className="mt-1 hidden text-[9px] font-mono uppercase tracking-wide text-accent-primary/70 sm:mt-2 sm:block sm:text-[10px] sm:tracking-wider">
                    Last {windowLabel}
                  </div>

                  {/* Background Glow */}
                  <div className="absolute -bottom-10 -right-10 w-24 h-24 bg-accent-primary/20 blur-2xl rounded-full opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>

                {/* Reading Words Card */}
                <div className="group relative min-w-0 rounded-xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:border-accent-secondary/50 sm:rounded-2xl sm:p-5 md:p-6">
                  <BookOpen
                    className="text-accent-secondary mb-2 h-4 w-4 opacity-80 sm:mb-3 sm:h-6 sm:w-6 md:mb-4 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                    {formatWordCount(reading_stats?.total_words || 0)}
                  </div>
                  <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                    Words Read
                  </div>
                  <div className="absolute -bottom-10 -right-10 w-24 h-24 bg-accent-secondary/20 blur-2xl rounded-full opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>

                {/* Articles Count Card */}
                <div className="group relative min-w-0 rounded-xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:border-semantic-info/50 sm:rounded-2xl sm:p-5 md:p-6">
                  <FileText
                    className="text-semantic-info mb-2 h-4 w-4 opacity-80 sm:mb-3 sm:h-6 sm:w-6 md:mb-4 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                    {reading_stats?.articles_count || 0}
                  </div>
                  <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                    Articles
                  </div>
                  <div className="absolute -bottom-10 -right-10 w-24 h-24 bg-semantic-info/20 blur-2xl rounded-full opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>

                {/* Clear Rate Card */}
                <div className="group relative min-w-0 rounded-xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:border-semantic-warning/50 sm:rounded-2xl sm:p-5 md:p-6">
                  <Target
                    className="text-semantic-warning mb-2 h-4 w-4 opacity-80 sm:mb-3 sm:h-6 sm:w-6 md:mb-4 md:h-8 md:w-8"
                    strokeWidth={1.5}
                  />
                  <div className="mb-1 truncate text-xs font-mono font-bold leading-tight tracking-tight text-text-primary sm:mb-2 sm:text-2xl md:text-4xl">
                    {profile ? Math.round((profile.clear_rate || 0) * 100) : 0}%
                  </div>
                  <div className="truncate text-[9px] font-bold uppercase tracking-wide text-text-muted sm:text-[10px] sm:tracking-wider md:text-xs md:tracking-widest">
                    Clear Rate
                  </div>
                  <div className="absolute -bottom-10 -right-10 w-24 h-24 bg-semantic-warning/20 blur-2xl rounded-full opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title="Visual Reading" icon={Images}>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="rounded-2xl border border-border-default bg-bg-elevated p-4">
                      <div className="text-2xl font-mono font-bold text-text-primary">
                        {formatDuration(Math.round(visualReadingSeconds / 60))}
                      </div>
                      <div className="mt-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                        Visual time
                      </div>
                    </div>
                    <div className="rounded-2xl border border-border-default bg-bg-elevated p-4">
                      <div className="text-2xl font-mono font-bold text-text-primary">
                        {visualReadingPages}
                      </div>
                      <div className="mt-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                        Pages read
                      </div>
                    </div>
                    <div className="rounded-2xl border border-border-default bg-bg-elevated p-4">
                      <div className="text-2xl font-mono font-bold text-text-primary">
                        {visualReadingSources}
                      </div>
                      <div className="mt-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">
                        Comics touched
                      </div>
                    </div>
                  </div>
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card
                  title="Learning Trends"
                  icon={BarChart2}
                  action={
                    <button
                      onClick={() => {
                        const data = studyTimeDetail?.daily || [];
                        const headers = [
                          "Period",
                          "Total (min)",
                          "Reading (min)",
                          "Visual Reading (min)",
                          "Sentence (min)",
                          "Voice (min)",
                          "Review (min)",
                          "Podcast (min)",
                        ];
                        const rows = data.map((d) => [
                          d.label || d.date,
                          Math.round(d.total / 60),
                          Math.round(d.reading / 60),
                          Math.round((d.visual_reading || 0) / 60),
                          Math.round(d.sentence_study / 60),
                          Math.round(d.voice / 60),
                          Math.round((d.review || 0) / 60),
                          Math.round((d.podcast || 0) / 60),
                        ]);
                        const csv = [
                          headers.join(","),
                          ...rows.map((r) => r.join(",")),
                        ].join("\n");
                        const blob = new Blob([csv], { type: "text/csv" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `learning-trends-${granularity}-${new Date().toISOString().split("T")[0]}.csv`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="flex items-center gap-2 rounded-lg border border-border-default bg-bg-elevated px-3 py-1.5 text-xs font-mono text-text-muted transition-all hover:border-border-hover hover:bg-bg-surface hover:text-text-primary"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Export
                    </button>
                  }
                >
                  <div className="pt-2">
                    <StudyTimeChart dailyData={studyTimeDetail?.daily || []} />
                  </div>
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title="Learning Activity" icon={BarChart2}>
                  <StudyContributionGraph
                    dailyData={selectLearningActivityDailyData({
                      contributionDaily,
                      trendDaily: studyTimeDetail?.daily || [],
                    })}
                  />
                </Card>
              </div>

              <div className="mb-8 sm:mb-10 md:mb-12">
                <Card title="Podcast Listening Ranking" icon={BarChart2}>
                  <PodcastChannelRanking
                    channels={studyTimeDetail?.podcast_channels || []}
                  />
                </Card>
              </div>

              {/* Gap Breakdown Section */}
              {profile && profile.unclear_count > 0 && (
                <Card title="Problem Distribution" icon={AlertTriangle}>
                  <div className="space-y-4">
                    <div className="flex items-center gap-4">
                      <span className="w-24 text-xs font-mono uppercase tracking-widest text-text-muted">
                        Vocabulary
                      </span>
                      <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-bg-elevated">
                        <div
                          className="absolute inset-y-0 left-0 bg-chart-1 rounded-full shadow-[0_0_10px_rgba(var(--color-chart-1-rgb),0.45)]"
                          style={{
                            width: `${Math.min((profile.vocab_gap_count / profile.unclear_count) * 100, 100)}%`,
                          }}
                        />
                      </div>
                      <span className="text-xs text-chart-1 font-mono font-bold w-8 text-right">
                        {profile.vocab_gap_count}
                      </span>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="w-24 text-xs font-mono uppercase tracking-widest text-text-muted">
                        Grammar
                      </span>
                      <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-bg-elevated">
                        <div
                          className="absolute inset-y-0 left-0 bg-chart-4 rounded-full shadow-[0_0_10px_rgba(var(--color-chart-4-rgb),0.45)]"
                          style={{
                            width: `${Math.min((profile.grammar_gap_count / profile.unclear_count) * 100, 100)}%`,
                          }}
                        />
                      </div>
                      <span className="text-xs text-chart-4 font-mono font-bold w-8 text-right">
                        {profile.grammar_gap_count}
                      </span>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="w-24 text-xs font-mono uppercase tracking-widest text-text-muted">
                        Meaning
                      </span>
                      <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-bg-elevated">
                        <div
                          className="absolute inset-y-0 left-0 bg-chart-2 rounded-full shadow-[0_0_10px_rgba(var(--color-chart-2-rgb),0.45)]"
                          style={{
                            width: `${Math.min(((profile.meaning_gap_count || 0) / profile.unclear_count) * 100, 100)}%`,
                          }}
                        />
                      </div>
                      <span className="text-xs text-chart-2 font-mono font-bold w-8 text-right">
                        {profile.meaning_gap_count || 0}
                      </span>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="w-24 text-xs font-mono uppercase tracking-widest text-text-muted">
                        Collocation
                      </span>
                      <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-bg-elevated">
                        <div
                          className="absolute inset-y-0 left-0 bg-chart-6 rounded-full shadow-[0_0_10px_rgba(var(--color-chart-6-rgb),0.45)]"
                          style={{
                            width: `${Math.min((profile.collocation_gap_count / profile.unclear_count) * 100, 100)}%`,
                          }}
                        />
                      </div>
                      <span className="text-xs text-chart-6 font-mono font-bold w-8 text-right">
                        {profile.collocation_gap_count}
                      </span>
                    </div>
                  </div>
                  <div className="mt-6 flex justify-between border-t border-border-default pt-4 font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    <span>
                      Total: {profile.total_sentences_studied} sentences
                    </span>
                    <span>
                      {profile.clear_count} cleared / {profile.unclear_count}{" "}
                      needs work
                    </span>
                  </div>
                </Card>
              )}

              <div className="mt-4 sm:mt-6">
                <Card title="Memory Curve" icon={Brain}>
                  {memory_curve && memory_curve.total_words_analyzed > 0 ? (
                    <MemoryCurveChart data={memory_curve} />
                  ) : (
                    <div className="py-12 text-center font-mono text-text-muted">
                      <Brain className="mx-auto mb-4 opacity-20" size={48} />
                      <div className="text-sm">INSUFFICIENT DATA</div>
                      <div className="text-[10px] mt-2 tracking-wider">
                        COMPLETE REVIEWS TO GENERATE CURVE
                      </div>
                    </div>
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
