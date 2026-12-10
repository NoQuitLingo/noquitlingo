import {
  memo,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { type LocaleFormatter, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";

import { getStudyTimeTooltipPosition } from "./studyTimeTooltipPosition";
import { StatsChartReveal } from "../StatsChartReveal";

interface DailyStudyItem {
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

/**
 * Daily Study Time Bar Chart
 * Uses shared study-time chart tokens consumed by web and mobile.
 */

interface StudyTimeChartProps {
  dailyData: DailyStudyItem[];
  emptyMessage?: string;
  visitKey?: string;
  active?: boolean;
}

interface StudyTimeTooltipState {
  index: number;
  left: number;
  top: number;
}

type StudyTimeSeriesKey =
  | "reading"
  | "sentence"
  | "visual"
  | "youtube"
  | "voice"
  | "review"
  | "podcastNormal"
  | "podcastIntensive";

const getPodcastNormalSeconds = (day: DailyStudyItem) =>
  day.podcast_normal ?? day.podcast ?? 0;

const getPodcastIntensiveSeconds = (day: DailyStudyItem) =>
  day.podcast_intensive ?? 0;

const formatStudyDuration = (
  formatter: LocaleFormatter,
  seconds: number,
): string =>
  formatter.formatDuration(Math.max(0, seconds), {
    maxUnits: 2,
    unitDisplay: "narrow",
    smallestUnit: "minute",
  });

const formatStudyPeriod = (
  formatter: LocaleFormatter,
  entry: Pick<DailyStudyItem, "date" | "label" | "period_start" | "period_end">,
): string => {
  if (entry.label && !/^\d{4}-\d{2}(?:-\d{2})?$/.test(entry.label)) {
    return entry.label;
  }

  if (/^\d{4}-\d{2}$/.test(entry.label ?? "")) {
    return (
      formatter.formatCalendarDate(`${entry.label}-01`, {
        year: "numeric",
        month: "short",
      }) ||
      entry.label ||
      entry.date
    );
  }

  const start = entry.period_start ?? entry.date;
  if (entry.period_end && entry.period_end !== start) {
    const startLabel = formatter.formatCalendarDate(start, {
      month: "short",
      day: "numeric",
    });
    const endLabel = formatter.formatCalendarDate(entry.period_end, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    if (startLabel && endLabel) return `${startLabel} – ${endLabel}`;
  }

  return (
    formatter.formatCalendarDate(entry.date, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }) ||
    entry.label ||
    entry.date
  );
};

const TOOLTIP_ROW_CLASS =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3";
const TOOLTIP_LABEL_CLASS = "min-w-0 whitespace-nowrap";
const TOOLTIP_VALUE_CLASS = "text-right tabular-nums";

const STUDY_TIME_SERIES: Array<{
  key: StudyTimeSeriesKey;
  labelKey: MessageKey;
  className: string;
  textClassName: string;
  getSeconds: (day: DailyStudyItem) => number;
}> = [
  {
    key: "reading",
    labelKey: "learning:performance.series.reading",
    className: "bg-data-studyTime-reading",
    textClassName: "text-data-studyTime-reading",
    getSeconds: (day) => day.reading,
  },
  {
    key: "sentence",
    labelKey: "learning:performance.series.sentence",
    className: "bg-data-studyTime-sentence",
    textClassName: "text-data-studyTime-sentence",
    getSeconds: (day) => day.sentence_study,
  },
  {
    key: "visual",
    labelKey: "learning:performance.series.visual",
    className: "bg-data-studyTime-visual",
    textClassName: "text-data-studyTime-visual",
    getSeconds: (day) => day.visual_reading || 0,
  },
  {
    key: "youtube",
    labelKey: "learning:performance.series.youtube",
    className: "bg-data-studyTime-youtube",
    textClassName: "text-data-studyTime-youtube",
    getSeconds: (day) => day.youtube ?? 0,
  },
  {
    key: "voice",
    labelKey: "learning:performance.series.voice",
    className: "bg-data-studyTime-voice",
    textClassName: "text-data-studyTime-voice",
    getSeconds: (day) => day.voice,
  },
  {
    key: "review",
    labelKey: "learning:performance.series.review",
    className: "bg-data-studyTime-review",
    textClassName: "text-data-studyTime-review",
    getSeconds: (day) => day.review || 0,
  },
  {
    key: "podcastNormal",
    labelKey: "learning:performance.series.podcastNormal",
    className: "bg-data-studyTime-podcast",
    textClassName: "text-data-studyTime-podcast",
    getSeconds: getPodcastNormalSeconds,
  },
  {
    key: "podcastIntensive",
    labelKey: "learning:performance.series.podcastIntensive",
    className: "bg-data-studyTime-podcastIntensive",
    textClassName: "text-data-studyTime-podcastIntensive",
    getSeconds: getPodcastIntensiveSeconds,
  },
];

const StudyTimeTooltip = ({
  day,
  position,
  hiddenSeries,
}: {
  day: DailyStudyItem;
  position: StudyTimeTooltipState;
  hiddenSeries: Set<StudyTimeSeriesKey>;
}) => {
  const { formatter, t } = useI18n();

  return (
    <div
      aria-hidden="true"
      className="hidden md:block fixed z-[9999] -translate-x-1/2 pointer-events-none"
      style={{ left: position.left, top: position.top }}
    >
      <div className="bg-surface-card backdrop-blur-xl border border-border text-text-primary text-[10px] p-3 rounded-xl shadow-soft min-w-[176px]">
        <div className="font-bold text-action-primary-bg mb-2 border-b border-border pb-1 text-center font-mono tracking-wider">
          {formatStudyPeriod(formatter, day)}
        </div>
        <div className="space-y-1.5 font-mono">
          <div className={`${TOOLTIP_ROW_CLASS} text-text-primary font-bold`}>
            <span className={TOOLTIP_LABEL_CLASS}>
              {t("learning:performance.chart.totalLabel")}
            </span>
            <span className={TOOLTIP_VALUE_CLASS}>
              {formatStudyDuration(formatter, day.total)}
            </span>
          </div>
          <div className="h-px bg-border w-full" />
          {STUDY_TIME_SERIES.filter(
            (series) => !hiddenSeries.has(series.key),
          ).map((series) => (
            <div
              key={series.key}
              className={`${TOOLTIP_ROW_CLASS} ${series.textClassName}`}
            >
              <span className={TOOLTIP_LABEL_CLASS}>{t(series.labelKey)}</span>
              <span className={TOOLTIP_VALUE_CLASS}>
                {formatStudyDuration(formatter, series.getSeconds(day))}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const StudyTimeChart = ({
  dailyData,
  emptyMessage,
  visitKey,
  active = true,
}: StudyTimeChartProps) => {
  const { formatter, t } = useI18n();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollAlignment = useRef<{
    visitKey?: string;
    alignedOffset: number;
    userMoved: boolean;
  } | null>(null);
  const [activeBarIndex, setActiveBarIndex] = useState<number | null>(null);
  const [hoverTooltip, setHoverTooltip] =
    useState<StudyTimeTooltipState | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<Set<StudyTimeSeriesKey>>(
    () => new Set(),
  );

  const hasData = dailyData.length > 0;
  const zeroDuration = formatStudyDuration(formatter, 0);
  const maxTime = Math.max(...dailyData.map((d) => d.total), 1);
  const minChartWidth = Math.max(320, dailyData.length * 10);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    if (
      !scrollAlignment.current ||
      scrollAlignment.current.visitKey !== visitKey
    ) {
      scrollAlignment.current = {
        visitKey,
        alignedOffset: container.scrollLeft,
        userMoved: false,
      };
    }
    const alignment = scrollAlignment.current;
    const frame = window.requestAnimationFrame(() => {
      if (alignment.userMoved) return;
      const end = Math.max(0, container.scrollWidth - container.clientWidth);
      container.scrollLeft =
        getComputedStyle(container).direction === "rtl" ? -end : end;
      // The scroll event from this assignment is not user movement.
      alignment.alignedOffset = container.scrollLeft;
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [dailyData.length, visitKey]);

  useEffect(() => {
    if (!dailyData || dailyData.length === 0) {
      setActiveBarIndex(null);
      setHoverTooltip(null);
      return;
    }

    setHoverTooltip(null);
    setActiveBarIndex((prevIndex) => {
      if (prevIndex === null) return dailyData.length - 1;
      return prevIndex >= dailyData.length ? dailyData.length - 1 : prevIndex;
    });
  }, [dailyData]);

  useEffect(() => {
    if (!active) setHoverTooltip(null);
  }, [active]);

  const activeDay =
    activeBarIndex !== null && activeBarIndex < dailyData.length
      ? dailyData[activeBarIndex]
      : null;
  const hoverDay =
    hoverTooltip !== null && hoverTooltip.index < dailyData.length
      ? dailyData[hoverTooltip.index]
      : null;

  const showHoverTooltip = (
    index: number,
    event: MouseEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>,
  ) => {
    if (typeof window === "undefined") return;

    const rect = event.currentTarget.getBoundingClientRect();
    setHoverTooltip({
      index,
      ...getStudyTimeTooltipPosition({
        triggerRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width,
        },
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }),
    });
  };

  const toggleSeries = (key: StudyTimeSeriesKey) => {
    setHiddenSeries((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const plot = (
    <div className="grid grid-cols-[max-content_minmax(0,1fr)] gap-2">
      <div className="flex h-40 flex-col justify-between whitespace-nowrap font-mono text-[10px] text-text-muted tabular-nums">
        <span>{hasData ? formatStudyDuration(formatter, maxTime) : null}</span>
        <span>{zeroDuration}</span>
      </div>

      <StatsChartReveal visitKey={hasData ? visitKey : undefined}>
        <div
          ref={scrollContainerRef}
          className="no-scrollbar overflow-x-auto overscroll-x-contain pb-1"
          onScroll={(event) => {
            const alignment = scrollAlignment.current;
            if (
              alignment &&
              alignment.visitKey === visitKey &&
              event.currentTarget.scrollLeft !== alignment.alignedOffset
            )
              alignment.userMoved = true;
            setHoverTooltip(null);
          }}
        >
          <div
            className="relative flex h-40 min-w-full items-end gap-1 overflow-x-clip border-b border-s border-border px-2"
            style={hasData ? { width: `${minChartWidth}px` } : undefined}
          >
            {!hasData ? (
              <p className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-text-secondary">
                {emptyMessage ?? t("learning:performance.chart.noData")}
              </p>
            ) : null}
            {/* Bars */}
            {dailyData.map((d, i) => {
              const safeTotal = d.total > 0 ? d.total : 1;
              const barHeight =
                d.total > 0 ? Math.max((d.total / maxTime) * 100, 2) : 0;

              return (
                <button
                  key={i}
                  type="button"
                  className="flex-1 group/bar relative isolate flex flex-col justify-end hover:z-50 focus:outline-none"
                  style={{ height: "100%" }}
                  onMouseEnter={(event) => showHoverTooltip(i, event)}
                  onFocus={(event) => showHoverTooltip(i, event)}
                  onMouseLeave={() => setHoverTooltip(null)}
                  onBlur={() => setHoverTooltip(null)}
                  onClick={() => setActiveBarIndex(i)}
                  aria-label={t("learning:performance.chart.viewDetails", {
                    period: formatStudyPeriod(formatter, d),
                  })}
                >
                  {/* Match Mobile's bar width without shrinking the hit area. */}
                  <div
                    className={`relative z-10 w-full max-w-[32px] self-center flex flex-col justify-end overflow-hidden rounded-t-sm ${activeBarIndex === i ? "ring-2 ring-action-primary-bg/60" : ""}`}
                    style={{ height: `${barHeight}%` }}
                  >
                    {STUDY_TIME_SERIES.map((series) => (
                      <div
                        key={series.key}
                        className={`w-full ${series.className}`}
                        style={{
                          height: hiddenSeries.has(series.key)
                            ? "0%"
                            : `${(series.getSeconds(d) / safeTotal) * 100}%`,
                        }}
                      />
                    ))}
                  </div>

                  {/* Hover Highlight Overlay */}
                  <div className="absolute inset-0 z-20 bg-surface-card/40 opacity-0 group-hover/bar:opacity-100 transition-opacity pointer-events-none rounded-t-sm" />
                </button>
              );
            })}
          </div>
        </div>
      </StatsChartReveal>
      {active && hoverDay && hoverTooltip && typeof document !== "undefined"
        ? createPortal(
            <StudyTimeTooltip
              day={hoverDay}
              position={hoverTooltip}
              hiddenSeries={hiddenSeries}
            />,
            document.body,
          )
        : null}
    </div>
  );

  return (
    <div className="space-y-6">
      {plot}

      {activeDay ? (
        <div className="md:hidden border-t border-border/70 pt-3 text-[11px]">
          <div className={`mb-2 ${TOOLTIP_ROW_CLASS} font-mono`}>
            <span className="min-w-0 break-words font-bold tracking-wider text-text-primary">
              {formatStudyPeriod(formatter, activeDay)}
            </span>
            <span className="whitespace-nowrap text-end font-bold text-text-primary">
              {t("learning:performance.chart.total", {
                duration: formatStudyDuration(formatter, activeDay.total),
              })}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-x-4 gap-y-1 font-mono min-[480px]:grid-cols-2">
            {STUDY_TIME_SERIES.filter(
              (series) => !hiddenSeries.has(series.key),
            ).map((series) => (
              <div
                key={series.key}
                className={`${TOOLTIP_ROW_CLASS} min-w-0 ${series.textClassName}`}
              >
                <span className="min-w-0 break-words">
                  {t(
                    series.key === "podcastIntensive"
                      ? "learning:performance.series.podcastIntensiveShort"
                      : series.labelKey,
                  )}
                </span>
                <span className="whitespace-nowrap text-end tabular-nums">
                  {formatStudyDuration(formatter, series.getSeconds(activeDay))}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Legend */}
      <div className="flex flex-wrap gap-4 text-xs font-mono">
        {STUDY_TIME_SERIES.map((series) => {
          const label = t(series.labelKey);
          const legendItem = (
            <>
              <span
                className={`w-3 h-3 shrink-0 ${series.className}`}
                aria-hidden="true"
              />
              <span className="text-text-muted uppercase tracking-wide">
                {label}
              </span>
            </>
          );

          if (!hasData) {
            return (
              <span key={series.key} className="flex items-center gap-2">
                {legendItem}
                <span className="tabular-nums text-text-muted">
                  {zeroDuration}
                </span>
              </span>
            );
          }

          const hidden = hiddenSeries.has(series.key);
          return (
            <button
              key={series.key}
              type="button"
              onClick={() => toggleSeries(series.key)}
              aria-label={t(
                hidden
                  ? "learning:performance.chart.showSeries"
                  : "learning:performance.chart.hideSeries",
                { series: label },
              )}
              aria-pressed={hidden}
              className={`flex items-center gap-2 rounded-sm transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/60 ${hidden ? "opacity-45" : "opacity-100"}`}
            >
              {legendItem}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default memo(StudyTimeChart);
