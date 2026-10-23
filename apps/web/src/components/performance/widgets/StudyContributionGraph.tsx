import {
  cloneElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActivityCalendar } from "react-activity-calendar";
import { useI18n } from "@lumoralingo/i18n/react";
import { ContributionCalendarDetails } from "./ContributionCalendarDetails";
import { StatsChartReveal } from "../StatsChartReveal";
import {
  buildContributionActivities,
  getResponsiveBlockSize,
  getWeekColumnCount,
  type DailyStudyItem,
} from "./contributionGraph";

interface StudyContributionGraphProps {
  dailyData: DailyStudyItem[];
  visitKey?: string;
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
const WEEKDAY_LABELS = ["mon", "wed", "fri"] as const;

const StudyContributionGraph = ({
  dailyData,
  visitKey,
}: StudyContributionGraphProps) => {
  const { formatter, t } = useI18n();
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

  const activityData = useMemo(
    () =>
      buildContributionActivities({
        dailyData,
        displayDays: 365,
      }),
    [dailyData],
  );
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
  const calendarLabels = useMemo(
    () => ({
      months: Array.from({ length: 12 }, (_, month) =>
        formatter.formatCalendarDate(
          `2024-${String(month + 1).padStart(2, "0")}-01`,
          { month: "short" },
        ),
      ),
      weekdays: [
        "2023-01-01",
        "2023-01-02",
        "2023-01-03",
        "2023-01-04",
        "2023-01-05",
        "2023-01-06",
        "2023-01-07",
      ].map((date) => formatter.formatCalendarDate(date, { weekday: "short" })),
    }),
    [formatter],
  );

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) {
      return;
    }

    let rafId = 0;
    let userInteracted = false;
    const timeoutIds: number[] = [];
    const stopAutoAlign = () => {
      userInteracted = true;
      timeoutIds.forEach((id) => window.clearTimeout(id));
      window.cancelAnimationFrame(rafId);
    };
    scrollContainer.addEventListener("pointerdown", stopAutoAlign);
    scrollContainer.addEventListener("keydown", stopAutoAlign);
    scrollContainer.addEventListener("wheel", stopAutoAlign, { passive: true });

    const alignToLatest = (): boolean => {
      if (userInteracted) return false;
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
      // Tooltip descriptions and roving focus must not scroll back to today.
      attributeFilter: ["width", "height", "viewBox"],
    });

    return () => {
      observer.disconnect();
      mutationObserver.disconnect();
      scrollContainer.removeEventListener("pointerdown", stopAutoAlign);
      scrollContainer.removeEventListener("keydown", stopAutoAlign);
      scrollContainer.removeEventListener("wheel", stopAutoAlign);
      stopAutoAlign();
    };
  }, [autoScrollKey]);

  const lastDate = activityData[activityData.length - 1]?.date;
  const dateLabels = useMemo(
    () =>
      new Map(
        activityData.map(({ date }) => [
          date,
          formatter.formatCalendarDate(date),
        ]),
      ),
    [activityData, formatter],
  );
  const renderBlock = useCallback<
    NonNullable<React.ComponentProps<typeof ActivityCalendar>["renderBlock"]>
  >(
    (block, activity) =>
      cloneElement(block, {
        role: "button",
        tabIndex: activity.date === lastDate ? 0 : -1,
        "aria-label": dateLabels.get(activity.date),
        className:
          "cursor-pointer outline-none focus-visible:stroke-text-primary focus-visible:stroke-2",
      }),
    [dateLabels, lastDate],
  );
  // Detail interaction lives outside this element. Hover/focus changes must not
  // rebuild the year's SVG, labels, and calendar effects.
  const calendar = useMemo(
    () => (
      <ActivityCalendar
        data={activityData}
        blockSize={blockSize}
        blockMargin={3}
        blockRadius={2}
        weekStart={0}
        showMonthLabels
        showWeekdayLabels={[...WEEKDAY_LABELS]}
        showColorLegend={false}
        showTotalCount={false}
        colorScheme="light"
        fontSize={13}
        className="text-text-muted"
        theme={ACTIVITY_THEME}
        labels={calendarLabels}
        renderBlock={renderBlock}
      />
    ),
    [activityData, blockSize, calendarLabels, renderBlock],
  );

  return (
    <div className="space-y-3">
      <div ref={containerRef} className="w-full">
        <StatsChartReveal visitKey={visitKey} cells="rect[data-date]">
          <div
            ref={scrollContainerRef}
            className="no-scrollbar w-full overflow-x-auto overscroll-x-contain pb-1"
          >
            <div
              className="w-max min-w-full"
              style={{ paddingRight: CALENDAR_END_PADDING_PX }}
            >
              <ContributionCalendarDetails activities={activityData}>
                {calendar}
              </ContributionCalendarDetails>
            </div>
          </div>
        </StatsChartReveal>
      </div>
      <div className="flex flex-col items-end gap-2 text-[11px] font-mono text-text-muted sm:flex-row sm:items-center sm:justify-end">
        <span>{t("learning:performance.heatmap.comparedActiveDays")}</span>
        <div
          className="flex items-center justify-end gap-1.5"
          aria-label={t("learning:performance.heatmap.intensity")}
        >
          <span>{t("learning:performance.heatmap.less")}</span>
          {ACTIVITY_THEME.light.map((color, level) => (
            <span
              key={`legend-${level}`}
              aria-hidden="true"
              className="h-3 w-3 rounded-sm border border-border-subtle"
              style={{ backgroundColor: color }}
            />
          ))}
          <span>{t("learning:performance.heatmap.more")}</span>
        </div>
      </div>
    </div>
  );
};

export default memo(StudyContributionGraph);
