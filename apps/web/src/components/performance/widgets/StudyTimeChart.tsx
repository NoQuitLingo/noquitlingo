import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";

import { getStudyTimeTooltipPosition } from "./studyTimeTooltipPosition";

interface DailyStudyItem {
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

const getPodcastNormalSeconds = (day: DailyStudyItem) =>
  day.podcast_normal ?? day.podcast ?? 0;

const getPodcastIntensiveSeconds = (day: DailyStudyItem) =>
  day.podcast_intensive ?? 0;

const TOOLTIP_ROW_CLASS =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3";
const TOOLTIP_LABEL_CLASS = "min-w-0 whitespace-nowrap";
const TOOLTIP_VALUE_CLASS = "text-right tabular-nums";

const StudyTimeTooltip = ({
  day,
  position,
}: {
  day: DailyStudyItem;
  position: StudyTimeTooltipState;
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
            {Math.round(day.total / 60)}m
          </span>
        </div>
        <div className="h-px bg-border w-full" />
        <div className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-reading`}>
          <span className={TOOLTIP_LABEL_CLASS}>Reading</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round(day.reading / 60)}m
          </span>
        </div>
        <div className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-sentence`}>
          <span className={TOOLTIP_LABEL_CLASS}>Sentence</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round(day.sentence_study / 60)}m
          </span>
        </div>
        <div className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-visual`}>
          <span className={TOOLTIP_LABEL_CLASS}>Visual</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round((day.visual_reading || 0) / 60)}m
          </span>
        </div>
        <div className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-voice`}>
          <span className={TOOLTIP_LABEL_CLASS}>Voice</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round(day.voice / 60)}m
          </span>
        </div>
        <div className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-review`}>
          <span className={TOOLTIP_LABEL_CLASS}>Review</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round((day.review || 0) / 60)}m
          </span>
        </div>
        <div className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-podcast`}>
          <span className={TOOLTIP_LABEL_CLASS}>Podcast Normal</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round(getPodcastNormalSeconds(day) / 60)}m
          </span>
        </div>
        <div
          className={`${TOOLTIP_ROW_CLASS} text-data-studyTime-podcastIntensive`}
        >
          <span className={TOOLTIP_LABEL_CLASS}>Podcast Intensive</span>
          <span className={TOOLTIP_VALUE_CLASS}>
            {Math.round(getPodcastIntensiveSeconds(day) / 60)}m
          </span>
        </div>
      </div>
    </div>
  </div>
);

const StudyTimeChart = ({ dailyData }: StudyTimeChartProps) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [activeBarIndex, setActiveBarIndex] = useState<number | null>(null);
  const [hoverTooltip, setHoverTooltip] =
    useState<StudyTimeTooltipState | null>(null);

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

  return (
    <div className="space-y-6">
      <div className="relative pl-10">
        <div className="pointer-events-none absolute left-0 top-0 text-[10px] font-mono text-text-muted">
          {Math.round(maxTime / 60)}m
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
                    <div
                      className="w-full bg-data-studyTime-reading"
                      style={{ height: `${(d.reading / safeTotal) * 100}%` }}
                    ></div>
                    <div
                      className="w-full bg-data-studyTime-sentence"
                      style={{
                        height: `${(d.sentence_study / safeTotal) * 100}%`,
                      }}
                    ></div>
                    <div
                      className="w-full bg-data-studyTime-visual"
                      style={{
                        height: `${((d.visual_reading || 0) / safeTotal) * 100}%`,
                      }}
                    ></div>
                    <div
                      className="w-full bg-data-studyTime-voice"
                      style={{ height: `${(d.voice / safeTotal) * 100}%` }}
                    ></div>
                    <div
                      className="w-full bg-data-studyTime-review"
                      style={{
                        height: `${((d.review || 0) / safeTotal) * 100}%`,
                      }}
                    ></div>
                    <div
                      className="w-full bg-data-studyTime-podcast"
                      style={{
                        height: `${(getPodcastNormalSeconds(d) / safeTotal) * 100}%`,
                      }}
                    ></div>
                    <div
                      className="w-full bg-data-studyTime-podcastIntensive"
                      style={{
                        height: `${(getPodcastIntensiveSeconds(d) / safeTotal) * 100}%`,
                      }}
                    ></div>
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
              <StudyTimeTooltip day={hoverDay} position={hoverTooltip} />,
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
              TOTAL {Math.round(activeDay.total / 60)}m
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono">
            <div className="flex items-center justify-between text-data-studyTime-reading">
              <span>Reading</span>
              <span>{Math.round(activeDay.reading / 60)}m</span>
            </div>
            <div className="flex items-center justify-between text-data-studyTime-sentence">
              <span>Sentence</span>
              <span>{Math.round(activeDay.sentence_study / 60)}m</span>
            </div>
            <div className="flex items-center justify-between text-data-studyTime-visual">
              <span>Visual</span>
              <span>{Math.round((activeDay.visual_reading || 0) / 60)}m</span>
            </div>
            <div className="flex items-center justify-between text-data-studyTime-voice">
              <span>Voice</span>
              <span>{Math.round(activeDay.voice / 60)}m</span>
            </div>
            <div className="flex items-center justify-between text-data-studyTime-review">
              <span>Review</span>
              <span>{Math.round((activeDay.review || 0) / 60)}m</span>
            </div>
            <div className="flex items-center justify-between text-data-studyTime-podcast">
              <span>Podcast Normal</span>
              <span>{Math.round(getPodcastNormalSeconds(activeDay) / 60)}m</span>
            </div>
            <div className="flex items-center justify-between text-data-studyTime-podcastIntensive">
              <span>Podcast Intensive</span>
              <span>
                {Math.round(getPodcastIntensiveSeconds(activeDay) / 60)}m
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {/* Legend */}
      <div className="flex flex-wrap gap-4 text-xs font-mono">
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-reading"></div>
          <span className="text-text-muted uppercase tracking-wide">
            Reading
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-sentence"></div>
          <span className="text-text-muted uppercase tracking-wide">
            Sentence
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-visual"></div>
          <span className="text-text-muted uppercase tracking-wide">
            Visual
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-voice"></div>
          <span className="text-text-muted uppercase tracking-wide">Voice</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-review"></div>
          <span className="text-text-muted uppercase tracking-wide">
            Review
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-podcast"></div>
          <span className="text-text-muted uppercase tracking-wide">
            Podcast Normal
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 bg-data-studyTime-podcastIntensive"></div>
          <span className="text-text-muted uppercase tracking-wide">
            Podcast Intensive
          </span>
        </div>
      </div>
    </div>
  );
};

export default StudyTimeChart;
