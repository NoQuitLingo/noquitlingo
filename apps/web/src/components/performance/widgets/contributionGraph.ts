import {
  buildLearningActivityScale,
  getLearningActivityLevel,
  toLearningActivityMinutes,
  type LearningActivityLevel,
} from "@noquitlingo/shared";

export interface DailyStudyItem {
  date: string;
  total: number;
}

export interface ContributionActivity {
  date: string;
  count: number;
  level: LearningActivityLevel;
}

interface ResponsiveBlockSizeInput {
  containerWidth: number;
  weekColumns: number;
  blockMargin?: number;
  minSize?: number;
  maxSize?: number;
}

const toDateKey = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const startOfDay = (date: Date): Date => {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
};

const addDays = (date: Date, days: number): Date => {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
};

const parseDateKey = (dateKey: string): Date => {
  const [year, month, day] = dateKey.split("-").map((part) => Number(part));
  return new Date(year, (month || 1) - 1, day || 1);
};

interface BuildContributionCalendarInput {
  dailyData: DailyStudyItem[];
  displayDays?: number;
  today?: Date;
}

export const buildContributionActivities = ({
  dailyData,
  displayDays = 365,
  today = new Date(),
}: BuildContributionCalendarInput): ContributionActivity[] => {
  const normalizedDisplayDays = Math.max(1, Math.floor(displayDays));
  const todayDate = startOfDay(today);
  const displayRangeStart = addDays(todayDate, -(normalizedDisplayDays - 1));

  const totalsByDate = new Map<string, number>();
  for (const entry of dailyData) {
    if (!entry?.date) continue;
    const total = Number.isFinite(entry.total) ? entry.total : 0;
    totalsByDate.set(entry.date, total);
  }

  const calendarDays: Array<{
    date: string;
    count: number;
    totalSeconds: number;
  }> = [];
  for (let i = 0; i < normalizedDisplayDays; i += 1) {
    const cursor = addDays(displayRangeStart, i);
    const key = toDateKey(cursor);
    const totalSeconds = totalsByDate.get(key) ?? 0;

    calendarDays.push({
      date: key,
      count: toLearningActivityMinutes(totalSeconds),
      totalSeconds,
    });
  }

  const scale = buildLearningActivityScale(
    calendarDays.map((day) => day.totalSeconds),
  );

  return calendarDays.map(({ date, count, totalSeconds }) => ({
    date,
    count,
    level: getLearningActivityLevel(totalSeconds, scale),
  }));
};

export const getWeekColumnCount = (
  activities: ContributionActivity[],
  weekStart: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1,
): number => {
  if (activities.length === 0) return 0;

  const firstDate = parseDateKey((activities[0] as ContributionActivity).date);
  const firstDayOfWeek = firstDate.getDay();
  const leftPaddingDays = (firstDayOfWeek - weekStart + 7) % 7;

  return Math.ceil((activities.length + leftPaddingDays) / 7);
};

export const getResponsiveBlockSize = ({
  containerWidth,
  weekColumns,
  blockMargin = 4,
  minSize = 7,
  maxSize = 12,
}: ResponsiveBlockSizeInput): number => {
  if (containerWidth <= 0 || weekColumns <= 0) return minSize;

  const availableWidth = containerWidth - (weekColumns - 1) * blockMargin;
  const computed = Math.floor(availableWidth / weekColumns);

  return Math.max(minSize, Math.min(maxSize, computed));
};
