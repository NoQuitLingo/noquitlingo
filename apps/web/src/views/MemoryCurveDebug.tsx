import { useEffect, useState, type ComponentType } from "react";
import {
  Activity,
  RotateCw,
  BarChart2,
  List,
  Info,
  ChevronDown,
  ChevronRight,
  CheckCircle,
  XCircle,
  BookOpen,
  HelpCircle,
} from "lucide-react";
import { apiGet } from "../api/auth";

interface MemoryCurveSummary {
  explanation: string;
  avg_quality?: number | string | null;
  buckets_with_data: number;
  total_buckets: number;
}

interface MemoryCurveBucket {
  day: number;
  interval_range: string;
  sample_size: number;
  success_count: number;
  retention_rate: number | null;
}

interface MemoryCurveLog {
  id: string | number;
  quality: number;
  interval_at_review: number;
  sentence_preview?: string;
  reviewed_at: string;
}

interface MemoryCurveDebugData {
  total_logs: number;
  summary: MemoryCurveSummary;
  interval_distribution: Record<string, number>;
  buckets: MemoryCurveBucket[];
  recent_logs: MemoryCurveLog[];
}

const MemoryCurveDebug = () => {
  const [data, setData] = useState<MemoryCurveDebugData | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedLogs, setExpandedLogs] = useState(false);
  const [showHelp, setShowHelp] = useState(true);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const json = await apiGet("/api/review/debug/memory-curve");
      setData(json);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-canvas font-mono">
        <div className="text-action-primary-bg animate-pulse flex items-center gap-2">
          <Activity className="w-5 h-5 animate-spin" />
          LOADING DEBUG DATA...
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-canvas font-mono">
        <div className="text-status-error-fg">Failed to load debug data.</div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-surface-canvas p-6 pb-20 font-sans text-text-primary">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
      <div className="fixed inset-0 opacity-30 pointer-events-none">
        <div className="absolute top-0 left-1/4 w-[600px] h-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-[800px] h-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="fixed inset-0 opacity-[0.02] pointer-events-none"
        style={{
          backgroundImage: `linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)`,
          backgroundSize: "80px 80px",
        }}
      />

      <div className="max-w-6xl mx-auto space-y-8 relative z-10">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-serif font-bold text-text-primary mb-2 tracking-tight">
              Memory Curve Debug
            </h1>
            <p className="text-text-muted font-mono text-sm uppercase tracking-widest">
              SM-2 Distribution Analysis
            </p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={() => setShowHelp(!showHelp)}
              className={`p-2.5 rounded-lg border transition-all ${showHelp ? "bg-action-primary-bg/10 border-action-primary-bg text-action-primary-bg" : "bg-surface-card border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"}`}
              title="Toggle Help"
            >
              <HelpCircle className="w-5 h-5" />
            </button>
            <button
              onClick={fetchData}
              className="p-2.5 rounded-lg bg-surface-card border border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised transition-all hover:rotate-180 duration-500"
              title="Refresh Data"
            >
              <RotateCw className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Help Section */}
        {showHelp && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-in fade-in slide-in-from-top-4 duration-500">
            {/* What is Memory Curve */}
            <div className="p-6 border border-status-info-fg/20 bg-status-info-fg/5 rounded-2xl relative overflow-hidden group">
              <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                <BookOpen className="w-16 h-16 text-status-info-fg" />
              </div>
              <div className="flex items-start gap-4 relative z-10">
                <div className="p-2 bg-status-info-fg/10 rounded-lg">
                  <BookOpen className="w-5 h-5 text-status-info-fg" />
                </div>
                <div className="space-y-2">
                  <h3 className="font-bold text-status-info-fg">
                    Memory Curve Theory
                  </h3>
                  <p className="text-sm text-status-info-fg/70 leading-relaxed">
                    The <strong>Memory Curve</strong> visualizes retention rates
                    across different review intervals. Ideally, retention should
                    match the theoretical forgetting curve (Ebbinghaus), but
                    active recall (SM-2) can improve actual performance.
                  </p>
                </div>
              </div>
            </div>

            {/* SM-2 Algorithm */}
            <div className="p-6 border border-status-info-fg/20 bg-status-info-fg/5 rounded-2xl relative overflow-hidden group">
              <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                <Info className="w-16 h-16 text-status-info-fg" />
              </div>
              <div className="flex items-start gap-4 relative z-10">
                <div className="p-2 bg-status-info-fg/10 rounded-lg">
                  <Info className="w-5 h-5 text-status-info-fg" />
                </div>
                <div className="space-y-3">
                  <h3 className="font-bold text-status-info-fg">
                    SM-2 Algorithm Intervals
                  </h3>
                  <div className="grid grid-cols-2 gap-2 text-xs text-status-info-fg/70 font-mono">
                    <div className="bg-status-info-fg/5 px-2 py-1 rounded border border-status-info-fg/10">
                      1st: 1 day → Day 1
                    </div>
                    <div className="bg-status-info-fg/5 px-2 py-1 rounded border border-status-info-fg/10">
                      2nd: 6 days → Day 6
                    </div>
                    <div className="bg-status-info-fg/5 px-2 py-1 rounded border border-status-info-fg/10">
                      3rd: ~15 days → Day 15
                    </div>
                    <div className="bg-status-info-fg/5 px-2 py-1 rounded border border-status-info-fg/10">
                      4th: ~37+ days → Day 40
                    </div>
                  </div>
                  <p className="text-xs text-status-info-fg/50 mt-2 italic">
                    * Buckets are optimized to capture data at these specific
                    intervals.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Summary Alert */}
        <div className="p-4 border border-status-warning-fg/20 bg-status-warning-fg/5 rounded-xl flex items-start gap-3 text-sm text-status-warning-fg/80">
          <Info className="w-5 h-5 flex-shrink-0 mt-0.5" />
          <div className="font-mono leading-relaxed">
            {data.summary.explanation}
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <StatCard
            label="Total Logs"
            value={data.total_logs}
            icon={List}
            color="cyan"
            tooltip="Total review records analyzed"
          />
          <StatCard
            label="Avg Quality"
            value={data.summary.avg_quality || "N/A"}
            icon={Activity}
            color="pink"
            tooltip="Mean SM-2 Quality Score (0-5)"
          />
          <StatCard
            label="Data Coverage"
            value={`${data.summary.buckets_with_data}/${data.summary.total_buckets}`}
            icon={BarChart2}
            color="amber"
            tooltip="Buckets with meaningful data / Total defined buckets"
          />
          <StatCard
            label="System Status"
            value={
              data.summary.buckets_with_data === 1
                ? "Day 1 Only"
                : data.summary.buckets_with_data < 3
                  ? "Early Stage"
                  : "Mature"
            }
            icon={data.summary.buckets_with_data === 1 ? XCircle : CheckCircle}
            color={
              data.summary.buckets_with_data === 1
                ? "red"
                : data.summary.buckets_with_data < 3
                  ? "amber"
                  : "green"
            }
            tooltip={
              data.summary.buckets_with_data === 1
                ? "Data concentrated in early intervals."
                : "Good distribution across multiple intervals."
            }
          />
        </div>

        {/* Interval Distribution */}
        <div className="bg-surface-card border border-border rounded-2xl p-6 md:p-8 backdrop-blur-md">
          <div className="flex items-center gap-3 mb-6 border-b border-border pb-4">
            <BarChart2 className="w-5 h-5 text-status-info-fg" />
            <h2 className="text-lg font-bold font-serif text-text-primary tracking-wide">
              Interval Distribution
            </h2>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            {Object.entries(data.interval_distribution).map(
              ([range, count]) => (
                <div
                  key={range}
                  className="bg-surface-raised border border-border p-4 rounded-xl text-center relative group hover:border-status-info-fg/30 transition-colors"
                >
                  <div className="text-3xl font-bold text-text-primary mb-1 group-hover:text-status-info-fg transition-colors font-mono">
                    {count}
                  </div>
                  <div className="text-[10px] text-text-muted font-mono uppercase tracking-widest">
                    {range}
                  </div>
                </div>
              ),
            )}
            {Object.keys(data.interval_distribution).length === 0 && (
              <div className="col-span-full text-center text-text-muted font-mono py-8 border border-dashed border-border rounded-xl">
                NO_DISTRIBUTION_DATA
              </div>
            )}
          </div>
        </div>

        {/* Bucket Statistics Table */}
        <div className="bg-surface-card border border-border rounded-2xl overflow-hidden backdrop-blur-md">
          <div className="p-6 md:p-8 border-b border-border">
            <div className="flex items-center gap-3 mb-2">
              <Activity className="w-5 h-5 text-status-warning-fg" />
              <h2 className="text-lg font-bold font-serif text-text-primary tracking-wide">
                Bucket Statistics
              </h2>
            </div>
            <p className="text-sm text-text-muted font-light">
              Source data for the Memory Curve visualization. Retention Rate =
              Success / Sample Size.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-surface-raised border-b border-border text-left text-[10px] font-mono uppercase tracking-widest text-text-muted">
                  <th className="px-6 py-4 font-bold">Day Label</th>
                  <th className="px-6 py-4 font-normal">Interval Range</th>
                  <th className="px-6 py-4 font-normal">Sample Size</th>
                  <th className="px-6 py-4 font-normal">Success Count</th>
                  <th className="px-6 py-4 font-normal">Retention Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.buckets.map((bucket: MemoryCurveBucket) => (
                  <tr
                    key={bucket.day}
                    className="hover:bg-surface-raised transition-colors group"
                  >
                    <td className="px-6 py-4 font-mono text-sm text-text-primary font-bold group-hover:text-action-primary-bg transition-colors">
                      Day {bucket.day}
                      {bucket.day === 1 && (
                        <span className="ml-2 text-[9px] text-status-info-fg bg-status-info-fg/10 px-1.5 py-0.5 rounded border border-status-info-fg/20">
                          FIRST
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 font-mono text-sm text-text-secondary">
                      {bucket.interval_range} days
                    </td>
                    <td className="px-6 py-4 font-mono text-sm">
                      <span
                        className={
                          bucket.sample_size > 0
                            ? "text-text-primary"
                            : "text-text-muted"
                        }
                      >
                        {bucket.sample_size}
                      </span>
                    </td>
                    <td className="px-6 py-4 font-mono text-sm text-status-success-fg/80">
                      {bucket.success_count}
                    </td>
                    <td className="px-6 py-4 font-mono text-sm">
                      {bucket.retention_rate !== null ? (
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-bold ${bucket.retention_rate >= 0.7 ? "text-status-success-fg" : bucket.retention_rate >= 0.5 ? "text-status-warning-fg" : "text-status-error-fg"}`}
                          >
                            {(bucket.retention_rate * 100).toFixed(0)}%
                          </span>
                          {bucket.retention_rate >= 0.8 && (
                            <CheckCircle className="w-3 h-3 text-status-success-fg" />
                          )}
                        </div>
                      ) : (
                        <span className="text-text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recent Logs */}
        <div className="bg-surface-card border border-border rounded-2xl overflow-hidden backdrop-blur-md">
          <button
            onClick={() => setExpandedLogs(!expandedLogs)}
            className="w-full flex items-center justify-between p-6 md:p-8 hover:bg-surface-raised transition-colors text-left"
          >
            <div className="flex items-center gap-3">
              <List className="w-5 h-5 text-action-primary-bg" />
              <div>
                <h2 className="text-lg font-bold font-serif text-text-primary tracking-wide">
                  Recent Logs
                </h2>
                <p className="text-xs text-text-muted font-mono mt-1 uppercase tracking-widest">
                  Latest {data.recent_logs.length} entries
                </p>
              </div>
            </div>
            {expandedLogs ? (
              <ChevronDown className="w-5 h-5 text-text-muted" />
            ) : (
              <ChevronRight className="w-5 h-5 text-text-muted" />
            )}
          </button>

          {expandedLogs && (
            <div className="border-t border-border">
              {/* Legend */}
              <div className="flex flex-wrap gap-4 p-4 bg-surface-raised border-b border-border text-[10px] font-mono uppercase tracking-wider text-text-muted">
                <span>
                  <strong className="text-text-secondary">Q</strong> = Quality
                  (1-5)
                </span>
                <span>
                  <strong className="text-text-secondary">I</strong> = Interval
                  (Days)
                </span>
                <span className="text-status-success-fg">Q≥3 (Success)</span>
                <span className="text-status-error-fg">Q&lt;3 (Fail)</span>
              </div>

              <div className="max-h-96 overflow-y-auto custom-scrollbar">
                {data.recent_logs.map((log: MemoryCurveLog) => (
                  <div
                    key={log.id}
                    className="p-4 border-b border-border flex items-center gap-4 text-sm font-mono hover:bg-surface-raised transition-colors last:border-0"
                  >
                    <div className="flex-shrink-0 w-16">
                      <span
                        className={`px-2 py-1 rounded text-xs font-bold ${log.quality >= 3 ? "bg-status-success-fg/10 text-status-success-fg border border-status-success-fg/20" : "bg-status-error-fg/10 text-status-error-fg border border-status-error-fg/20"}`}
                      >
                        Q:{log.quality}
                      </span>
                    </div>
                    <div
                      className="flex-shrink-0 w-20 text-status-info-fg/80 text-xs"
                      title={`Interval: ${log.interval_at_review} days`}
                    >
                      I:{log.interval_at_review}d
                    </div>
                    <div
                      className="flex-grow text-text-secondary truncate font-sans text-sm"
                      title={log.sentence_preview}
                    >
                      {log.sentence_preview || (
                        <span className="text-text-muted italic">
                          No Preview
                        </span>
                      )}
                    </div>
                    <div className="flex-shrink-0 text-text-muted text-[10px]">
                      {new Date(log.reviewed_at).toLocaleDateString()}
                    </div>
                  </div>
                ))}
                {data.recent_logs.length === 0 && (
                  <div className="text-center text-text-muted font-mono py-8 italic">
                    No recent logs found
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

type StatCardColor = "cyan" | "pink" | "amber" | "green" | "red";

interface StatCardProps {
  label: string;
  value: string | number;
  icon: ComponentType<{ className?: string }>;
  color: StatCardColor;
  tooltip?: string;
}

const StatCard = ({
  label,
  value,
  icon: Icon,
  color,
  tooltip,
}: StatCardProps) => {
  const colors = {
    cyan: "text-status-info-fg bg-status-info-fg/5 border-status-info-fg/20",
    pink: "text-status-error-fg bg-status-error-fg/5 border-status-error-fg/20",
    amber:
      "text-status-warning-fg bg-status-warning-fg/5 border-status-warning-fg/20",
    green:
      "text-status-success-fg bg-status-success-fg/5 border-status-success-fg/20",
    red: "text-status-error-fg bg-status-error-fg/5 border-status-error-fg/20",
  };

  const colorClass = colors[color] ?? colors.cyan;

  return (
    <div
      className={`p-5 rounded-2xl border ${colorClass} relative group transition-all hover:scale-[1.02] hover:shadow-lg`}
    >
      <div className="flex items-center gap-2 mb-3 opacity-80">
        <Icon className="w-4 h-4" />
        <span className="text-[10px] font-mono uppercase tracking-widest">
          {label}
        </span>
      </div>
      <div className="text-2xl md:text-3xl font-bold font-mono tracking-tight">
        {value}
      </div>

      {/* Tooltip */}
      {tooltip && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 w-48 p-3 bg-surface-card border border-border rounded-xl text-[10px] text-text-secondary shadow-xl opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-20 text-center font-sans leading-relaxed backdrop-blur-xl">
          {tooltip}
          <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-1 w-2 h-2 bg-surface-card border-r border-b border-border transform rotate-45"></div>
        </div>
      )}
    </div>
  );
};

export default MemoryCurveDebug;
