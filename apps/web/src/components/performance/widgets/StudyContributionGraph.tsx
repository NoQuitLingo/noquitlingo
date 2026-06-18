import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityCalendar } from "react-activity-calendar";
import "react-activity-calendar/tooltips.css";
import {
  buildContributionActivities,
  getResponsiveBlockSize,
  getWeekColumnCount,
  type DailyStudyItem,
} from "./contributionGraph";

interface StudyContributionGraphProps {
  dailyData: DailyStudyItem[];
}

const ACTIVITY_THEME = {
  light: [
    "rgb(var(--color-surface-raised-rgb))",
    "rgb(var(--color-data-series-3-rgb) / 0.25)",
    "rgb(var(--color-data-series-3-rgb) / 0.45)",
    "rgb(var(--color-data-series-3-rgb) / 0.7)",
    "rgb(var(--color-data-series-3-rgb))",
  ],
  dark: [
    "rgb(var(--color-surface-inverse-rgb))",
    "rgb(var(--color-data-series-3-rgb) / 0.35)",
    "rgb(var(--color-data-series-3-rgb) / 0.55)",
    "rgb(var(--color-data-series-3-rgb) / 0.75)",
    "rgb(var(--color-data-series-3-rgb))",
  ],
};

const CALENDAR_END_PADDING_PX = 20;

const StudyContributionGraph = ({ dailyData }: StudyContributionGraphProps) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const updateWidth = () => {
      setContainerWidth(element.clientWidth);
    };

    updateWidth();

    const observer = new ResizeObserver(() => {
      updateWidth();
    });

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const activityData = buildContributionActivities({
    dailyData,
    displayDays: 365,
  });
  const weekColumns = useMemo(
    () => getWeekColumnCount(activityData, 0),
    [activityData],
  );

  const blockSize = getResponsiveBlockSize({
    containerWidth,
    weekColumns,
    blockMargin: 3,
    minSize: 8,
    maxSize: 17,
  });

  const autoScrollKey = `${activityData[0]?.date ?? "none"}-${activityData[activityData.length - 1]?.date ?? "none"}-${activityData.length}-${blockSize}`;

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      return;
    }

    let rafId = 0;
    const timeoutIds: number[] = [];

    const alignToLatest = (): boolean => {
      const maxScrollLeft = Math.max(
        0,
        scrollContainer.scrollWidth - scrollContainer.clientWidth,
      );
      if (maxScrollLeft <= 0) return false;
      scrollContainer.scrollLeft = maxScrollLeft;
      return Math.abs(scrollContainer.scrollLeft - maxScrollLeft) <= 1;
    };

    const scheduleAlign = (delayMs: number) => {
      const id = window.setTimeout(() => {
        rafId = window.requestAnimationFrame(() => {
          alignToLatest();
        });
      }, delayMs);
      timeoutIds.push(id);
    };

    alignToLatest();
    scheduleAlign(0);
    scheduleAlign(60);
    scheduleAlign(180);
    scheduleAlign(420);
    scheduleAlign(1000);
    scheduleAlign(2200);

    const observer = new ResizeObserver(() => {
      rafId = window.requestAnimationFrame(() => {
        alignToLatest();
      });
    });

    observer.observe(scrollContainer);
    const observedElements: Element[] = [
      ...Array.from(scrollContainer.children),
      ...Array.from(
        scrollContainer.querySelectorAll(
          ".react-activity-calendar, .react-activity-calendar svg",
        ),
      ),
    ];
    for (const element of observedElements) {
      observer.observe(element);
    }

    const mutationObserver = new MutationObserver(() => {
      rafId = window.requestAnimationFrame(() => {
        alignToLatest();
      });
    });
    mutationObserver.observe(scrollContainer, {
      subtree: true,
      childList: true,
      attributes: true,
    });

    return () => {
      observer.disconnect();
      mutationObserver.disconnect();
      timeoutIds.forEach((id) => window.clearTimeout(id));
      window.cancelAnimationFrame(rafId);
    };
  }, [autoScrollKey]);

  return (
    <div className="space-y-3">
      <div ref={containerRef} className="w-full">
        <div
          ref={scrollContainerRef}
          className="no-scrollbar w-full overflow-x-auto overscroll-x-contain pb-1"
        >
          <div
            className="w-max min-w-full"
            style={{ paddingRight: CALENDAR_END_PADDING_PX }}
          >
            <ActivityCalendar
              data={activityData}
              blockSize={blockSize}
              blockMargin={3}
              blockRadius={2}
              weekStart={0}
              showMonthLabels
              showWeekdayLabels={["mon", "wed", "fri"]}
              showTotalCount={false}
              labels={{
                legend: { less: "Less", more: "More" },
              }}
              colorScheme="light"
              fontSize={13}
              className="text-text-muted"
              theme={ACTIVITY_THEME}
              tooltips={{
                activity: {
                  text: (activity) =>
                    `${activity.date} - ${activity.count} min`,
                },
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default StudyContributionGraph;
