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
  light: ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"],
  dark: ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"],
};

const StudyContributionGraph = ({ dailyData }: StudyContributionGraphProps) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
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
    maxSize: 15,
  });

  return (
    <div className="space-y-3">
      <div ref={containerRef} className="w-full">
        <div className="w-full overflow-x-auto pb-1">
          <div className="flex min-w-full justify-center">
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
