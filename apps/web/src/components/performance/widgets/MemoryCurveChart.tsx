import { useMemo } from "react";
import { Line } from "react-chartjs-2";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  Filler,
  type ScriptableContext,
  type TooltipItem,
} from "chart.js";
import { TrendingUp, TrendingDown, Minus } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";

interface CurvePoint {
  day: number;
  retention: number | null;
}

interface MemoryCurveData {
  actual: CurvePoint[];
  ebbinghaus: CurvePoint[];
  total_words_analyzed: number;
}

interface MemoryCurveChartProps {
  data?: MemoryCurveData;
}

const EMPTY_CURVE: CurvePoint[] = [];

// Register Chart.js components
ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  Filler,
);

/**
 * Memory Curve Chart - Using Chart.js for professional visualization
 * Compares user's actual retention vs Ebbinghaus forgetting curve
 */
const MemoryCurveChart = ({ data }: MemoryCurveChartProps) => {
  const { formatter, t } = useI18n();
  const actual = data?.actual ?? EMPTY_CURVE;
  const ebbinghaus = data?.ebbinghaus ?? EMPTY_CURVE;
  const validActual = actual.filter((p) => p.retention !== null) as Array<{
    day: number;
    retention: number;
  }>;

  const avgRetention = useMemo(() => {
    if (validActual.length === 0) return 0;
    return (
      validActual.reduce((sum, p) => sum + p.retention, 0) / validActual.length
    );
  }, [validActual]);

  // Calculate overall performance vs theory
  const performance = useMemo(() => {
    if (validActual.length === 0) return { diff: 0, status: "neutral" };

    let totalDiff = 0;
    let count = 0;

    validActual.forEach((point) => {
      const theoretical = ebbinghaus.find((e) => e.day === point.day);
      if (theoretical && typeof theoretical.retention === "number") {
        totalDiff += point.retention - theoretical.retention;
        count++;
      }
    });

    if (count === 0) return { diff: 0, status: "neutral" };

    const avgDiff = (totalDiff / count) * 100;

    if (avgDiff > 3) return { diff: avgDiff, status: "better" };
    if (avgDiff < -3) return { diff: avgDiff, status: "worse" };
    return { diff: avgDiff, status: "neutral" };
  }, [validActual, ebbinghaus]);

  const chartColors = useMemo(() => {
    const rootStyle =
      typeof window !== "undefined"
        ? getComputedStyle(document.documentElement)
        : null;

    const readRgb = (token: string, fallback: string) => {
      const value = rootStyle?.getPropertyValue(token).trim();
      return value || fallback;
    };

    const asRgba = (rgb: string, alpha: number) =>
      `rgba(${rgb.trim().replace(/\s+/g, ", ")}, ${alpha})`;

    const chartOneRgb = readRgb("--color-data-series-1-rgb", "0 114 178");
    const chartSixRgb = readRgb("--color-data-series-6-rgb", "86 180 233");
    const accentPrimaryRgb = readRgb(
      "--color-action-primary-bg-rgb",
      "28 28 30",
    );
    const borderSubtleRgb = readRgb("--color-border-subtle-rgb", "239 239 244");
    const borderDefaultRgb = readRgb(
      "--color-border-default-rgb",
      "229 229 234",
    );

    return {
      actual: asRgba(chartOneRgb, 1),
      actualStrong: asRgba(chartOneRgb, 0.25),
      actualSoft: asRgba(chartOneRgb, 0.1),
      actualTint: asRgba(chartOneRgb, 0.02),
      actualBorder: asRgba(chartOneRgb, 0.3),
      pointBorder: asRgba(borderSubtleRgb, 1),
      theoretical: asRgba(chartSixRgb, 0.7),
      tooltipBg: asRgba(accentPrimaryRgb, 0.9),
      tooltipTitle: asRgba(borderSubtleRgb, 1),
      tooltipBody: asRgba(borderDefaultRgb, 1),
      axisStrong: asRgba(chartSixRgb, 0.55),
      axisMid: asRgba(chartSixRgb, 0.25),
      axisSoft: asRgba(chartSixRgb, 0.1),
    };
  }, []);

  if (!data || !data.actual || data.actual.length === 0) {
    return (
      <div className="text-text-muted font-mono text-sm italic">
        {t("learning:performance.memory.continueForData")}
      </div>
    );
  }

  const latestPoint =
    validActual.length > 0 ? validActual[validActual.length - 1] : null;

  // Prepare chart data - use days as labels
  const maxDay = Math.max(
    ...actual.map((p) => p.day),
    ...ebbinghaus.map((p) => p.day),
  );

  // Create unified day labels
  const dayLabels = [];
  for (let d = 0; d <= maxDay; d++) {
    dayLabels.push(d);
  }

  // Map data to labels
  const actualData = dayLabels.map((day) => {
    const point = actual.find((p) => p.day === day);
    return point && typeof point.retention === "number"
      ? point.retention * 100
      : null;
  });

  const ebbinghausData = dayLabels.map((day) => {
    const point = ebbinghaus.find((p) => p.day === day);
    return point && typeof point.retention === "number"
      ? point.retention * 100
      : null;
  });

  const chartData = {
    labels: dayLabels,
    datasets: [
      {
        label: t("learning:performance.memory.actualCurve"),
        data: actualData,
        borderColor: chartColors.actual,
        backgroundColor: (context: ScriptableContext<"line">) => {
          const chart = context.chart;
          const { ctx, chartArea } = chart;
          if (!chartArea) return chartColors.actualSoft;

          const gradient = ctx.createLinearGradient(
            0,
            chartArea.bottom,
            0,
            chartArea.top,
          );
          gradient.addColorStop(0, chartColors.actualTint);
          gradient.addColorStop(1, chartColors.actualStrong);
          return gradient;
        },
        borderWidth: 2.5,
        fill: true,
        tension: 0.4, // Smooth curve
        pointRadius: (context: ScriptableContext<"line">) => {
          // Larger point for latest data
          const index = context.dataIndex;
          const value = context.dataset.data[index];
          if (value === null) return 0;

          const lastValidIndex = actualData.reduce(
            (last, val, i) => (val !== null ? i : last),
            0,
          );
          return index === lastValidIndex ? 5 : 3;
        },
        pointBackgroundColor: chartColors.actual,
        pointBorderColor: chartColors.pointBorder,
        pointBorderWidth: 1.5,
        pointHoverRadius: 6,
        spanGaps: true,
      },
      {
        label: t("learning:performance.memory.theoreticalCurve"),
        data: ebbinghausData,
        borderColor: chartColors.theoretical,
        borderWidth: 1.5,
        borderDash: [6, 4],
        fill: false,
        tension: 0.4,
        pointRadius: 0,
        pointHoverRadius: 3,
        spanGaps: true,
      },
    ],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      mode: "index" as const,
      intersect: false,
    },
    plugins: {
      legend: {
        display: false, // We'll use custom legend
      },
      tooltip: {
        backgroundColor: chartColors.tooltipBg,
        titleColor: chartColors.tooltipTitle,
        bodyColor: chartColors.tooltipBody,
        borderColor: chartColors.actualBorder,
        borderWidth: 1,
        padding: 10,
        displayColors: true,
        callbacks: {
          title: (items: TooltipItem<"line">[]) =>
            t("learning:performance.memory.tooltipDay", {
              day: formatter.formatNumber(Number(items[0]?.label ?? 0)),
            }),
          label: (item: TooltipItem<"line">) => {
            const value = item.parsed.y;
            if (value === null) return undefined;
            return `${item.dataset.label}: ${formatter.formatNumber(
              value / 100,
              { style: "percent", maximumFractionDigits: 0 },
            )}`;
          },
        },
      },
    },
    scales: {
      x: {
        grid: {
          display: false,
        },
        border: {
          color: chartColors.axisMid,
        },
        ticks: {
          color: chartColors.axisStrong,
          font: {
            family: "JetBrains Mono, monospace",
            size: 9,
          },
          maxTicksLimit: 5,
          callback: (value: number | string, index: number) => {
            if (index === 0) return t("learning:performance.memory.today");
            return t("learning:performance.memory.shortDay", {
              day: formatter.formatNumber(Number(value)),
            });
          },
        },
      },
      y: {
        min: 0,
        max: 100,
        grid: {
          color: chartColors.axisSoft,
          drawTicks: false,
        },
        border: {
          color: chartColors.axisMid,
        },
        ticks: {
          color: chartColors.axisStrong,
          font: {
            family: "JetBrains Mono, monospace",
            size: 9,
          },
          stepSize: 50,
          callback: (value: number | string) =>
            formatter.formatNumber(Number(value) / 100, {
              style: "percent",
              maximumFractionDigits: 0,
            }),
        },
      },
    },
  };

  // Get status color and text
  const getStatusConfig = () => {
    switch (performance.status) {
      case "better":
        return {
          icon: TrendingUp,
          color: "text-status-success-fg",
          text: t("learning:performance.memory.better", {
            percent: formatter.formatNumber(Math.abs(performance.diff) / 100, {
              style: "percent",
              maximumFractionDigits: 0,
            }),
          }),
        };
      case "worse":
        return {
          icon: TrendingDown,
          color: "text-status-warning-fg",
          text: t("learning:performance.memory.below", {
            percent: formatter.formatNumber(Math.abs(performance.diff) / 100, {
              style: "percent",
              maximumFractionDigits: 0,
            }),
          }),
        };
      default:
        return {
          icon: Minus,
          color: "text-text-muted",
          text: t("learning:performance.memory.onTrack"),
        };
    }
  };

  const statusConfig = getStatusConfig();
  const StatusIcon = statusConfig.icon;

  return (
    <div className="space-y-3">
      {/* Header with key metric */}
      <div className="flex items-baseline justify-between">
        <div className="flex items-baseline gap-3">
          <div>
            <span className="text-text-muted text-xs font-mono">
              {t("learning:performance.memory.index")}
            </span>
            <div className="text-2xl font-bold text-data-series-1 font-mono">
              {formatter.formatNumber(avgRetention, {
                style: "percent",
                maximumFractionDigits: 0,
              })}
            </div>
          </div>
          <div className={`flex items-center gap-1 ${statusConfig.color}`}>
            <StatusIcon className="w-4 h-4" />
            <span className="text-sm font-mono">{statusConfig.text}</span>
          </div>
        </div>
        {latestPoint && (
          <div className="text-right">
            <span className="text-text-muted text-xs font-mono">
              {t("learning:performance.memory.latest")}
            </span>
            <div className="text-lg font-bold text-text-primary font-mono">
              {formatter.formatNumber(latestPoint.retention, {
                style: "percent",
                maximumFractionDigits: 0,
              })}
            </div>
          </div>
        )}
      </div>

      {/* Chart */}
      <div className="h-28">
        <Line data={chartData} options={chartOptions} />
      </div>

      {/* Footer with legend and stats */}
      <div className="flex items-center justify-between text-[10px] font-mono text-text-muted">
        <div className="flex gap-4">
          <div className="flex items-center gap-1.5">
            <div
              className="w-4 h-0.5 rounded-full"
              style={{
                backgroundColor: chartColors.actual,
                boxShadow: `0 0 4px ${chartColors.actual}`,
              }}
            />
            <span>{t("learning:performance.memory.actual")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div
              className="w-4 h-0.5 rounded-full"
              style={{
                background: `repeating-linear-gradient(to right, ${chartColors.theoretical} 0, ${chartColors.theoretical} 3px, transparent 3px, transparent 5px)`,
              }}
            />
            <span>{t("learning:performance.memory.theoretical")}</span>
          </div>
        </div>
        <span>
          {t("learning:performance.memory.wordsAnalyzed", {
            count: data.total_words_analyzed,
            formattedCount: formatter.formatNumber(data.total_words_analyzed),
          })}
        </span>
      </div>
    </div>
  );
};

export default MemoryCurveChart;
