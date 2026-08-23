import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { formatSeconds } from "@lumoralingo/shared";

import { getStudyTimeTooltipPosition } from "./studyTimeTooltipPosition";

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

const TOOLTIP_ROW_CLASS =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3";
const TOOLTIP_LABEL_CLASS = "min-w-0 whitespace-nowrap";
const TOOLTIP_VALUE_CLASS = "text-right tabular-nums";

const STUDY_TIME_SERIES: Array<{
  key: StudyTimeSeriesKey;
  label: string;
  className: string;
  textClassName: string;
  getSeconds: (day: DailyStudyItem) => number;
}> = [
  {
    key: "reading",
    label: "Reading",
    className: "bg-data-studyTime-reading",
    textClassName: "text-data-studyTime-reading",
    getSeconds: (day) => day.reading,
  },
  {
    key: "sentence",
    label: "Sentence",
    className: "bg-data-studyTime-sentence",
    textClassName: "text-data-studyTime-sentence",
    getSeconds: (day) => day.sentence_study,
  },
  {
    key: "visual",
    label: "Visual",
    className: "bg-data-studyTime-visual",
    textClassName: "text-data-studyTime-visual",
    getSeconds: (day) => day.visual_reading || 0,
  },
  {
    key: "youtube",
    label: "YouTube",
    className: "bg-data-studyTime-youtube",
    textClassName: "text-data-studyTime-youtube",
    getSeconds: (day) => day.youtube ?? 0,
  },
  {
    key: "voice",
    label: "Voice",
    className: "bg-data-studyTime-voice",
    textClassName: "text-data-studyTime-voice",
    getSeconds: (day) => day.voice,
  },
  {
    key: "review",
    label: "Review",
    className: "bg-data-studyTime-review",
    textClassName: "text-data-studyTime-review",
    getSeconds: (day) => day.review || 0,
  },
  {
    key: "podcastNormal",
    label: "Podcast Normal",
    className: "bg-data-studyTime-podcast",
    textClassName: "text-data-studyTime-podcast",
    getSeconds: getPodcastNormalSeconds,
  },
  {
    key: "podcastIntensive",
    label: "Podcast Intensive",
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
}) => (
  <div
    aria-hidden="true"
    className="hidden md:block fixed z-[9999] -translate-x-1/2 pointer-events-none"
    style={{ left: position.left, top: position.top }}
  >
    <div className="bg-surface-card backdrop-blur-xl border border-border text-text-primary text-[10px] p-3 rounded-xl shadow-soft min-w-[176px]">
      <div className="font-bold text-action-primary-bg mb-2 border-b border-border pb-1 text-center font-mono tracking-wider">
        {day.label || day.date}
      </div>
      <div className="space-y-1.5 font-mono">
        <div className={`${TOOLTIP_ROW_CLASS} text-text-primary font-bold`}>
          <span className={TOOLTIP_LABEL_CLASS}>TOTAL</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {formatSeconds(day.total)}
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
            <span className={TOOLTIP_LABEL_CLASS}>{series.label}</span>
            <span className={TOOLTIP_VALUE_CLASS}>
              {formatSeconds(series.getSeconds(day))}
            </span>
          </div>
        ))}
      </div>
    </div>
  </div>
);

const StudyTimeChart = ({ dailyData }: StudyTimeChartProps) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [activeBarIndex, setActiveBarIndex] = useState<number | null>(null);
  const [hoverTooltip, setHoverTooltip] =
    useState<StudyTimeTooltipState | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<Set<StudyTimeSeriesKey>>(
    () => new Set(),
  );

  const maxTime = Math.max(...(dailyData || []).map((d) => d.total), 1);
  const minChartWidth = Math.max(320, (dailyData || []).length * 10);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const frame = window.requestAnimationFrame(() => {
      if (container.scrollWidth <= container.clientWidth) {
        container.scrollLeft = 0;
        return;
      }
      container.scrollLeft = container.scrollWidth;
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [dailyData.length]);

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

  if (!dailyData || dailyData.length === 0) {
    return (
      <div className="text-text-muted font-mono text-sm italic">
        {">>"} NO_DATA_AVAILABLE
      </div>
    );
  }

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

  return (
    <div className="space-y-6">
      <div className="relative pl-10">
        <div className="pointer-events-none absolute left-0 top-0 text-[10px] font-mono text-text-muted">
          {formatSeconds(maxTime)}
        </div>
        <div className="pointer-events-none absolute left-0 bottom-0 text-[10px] font-mono text-text-muted">
          0m
        </div>

        <div
          ref={scrollContainerRef}
          className="no-scrollbar overflow-x-auto overscroll-x-contain pb-1"
          onScroll={() => setHoverTooltip(null)}
        >
          <div
            className="relative h-40 min-w-full overflow-x-clip border-l border-b border-border flex items-end gap-1 px-2"
            style={{ width: `${minChartWidth}px` }}
          >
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
                  aria-label={`View study details for ${d.label || d.date}`}
                >
                  {/* Stacked Bar */}
                  <div
                    className={`relative z-10 w-full flex flex-col justify-end overflow-hidden rounded-t-sm ${activeBarIndex === i ? "ring-2 ring-action-primary-bg/60" : ""}`}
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
        {hoverDay && hoverTooltip && typeof document !== "undefined"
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

      {activeDay ? (
        <div className="md:hidden border-t border-border/70 pt-3 text-[11px]">
          <div className="mb-2 flex items-center justify-between font-mono">
            <span className="font-bold tracking-wider text-text-primary">
              {activeDay.label || activeDay.date}
            </span>
            <span className="font-bold text-text-primary">
              TOTAL {formatSeconds(activeDay.total)}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono">
            {STUDY_TIME_SERIES.filter(
              (series) => !hiddenSeries.has(series.key),
            ).map((series) => (
              <div
                key={series.key}
                className={`flex items-center justify-between ${series.textClassName}`}
              >
                <span>{series.label}</span>
                <span>{formatSeconds(series.getSeconds(activeDay))}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Legend */}
      <div className="flex flex-wrap gap-4 text-xs font-mono">
        {STUDY_TIME_SERIES.map((series) => {
          const hidden = hiddenSeries.has(series.key);
          return (
            <button
              key={series.key}
              type="button"
              onClick={() => toggleSeries(series.key)}
              aria-label={`${hidden ? "Show" : "Hide"} ${series.label}`}
              aria-pressed={hidden}
              className={`flex items-center gap-2 rounded-sm transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg/60 ${hidden ? "opacity-45" : "opacity-100"}`}
            >
              <div className={`w-3 h-3 ${series.className}`} />
              <span className="text-text-muted uppercase tracking-wide">
                {series.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default StudyTimeChart;
