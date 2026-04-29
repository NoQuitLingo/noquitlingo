export type PerformanceGranularity = "day" | "week" | "month";

export interface PerformanceGranularityOption {
  value: PerformanceGranularity;
  label: string;
  windowDays: number;
  windowLabel: string;
}

export const PERFORMANCE_GRANULARITY_OPTIONS: PerformanceGranularityOption[] = [
  { value: "day", label: "Day", windowDays: 30, windowLabel: "30 days" },
  { value: "week", label: "Week", windowDays: 84, windowLabel: "12 weeks" },
  { value: "month", label: "Month", windowDays: 365, windowLabel: "12 months" },
];

export const getPerformanceWindowDays = (
  granularity: PerformanceGranularity,
): number =>
  PERFORMANCE_GRANULARITY_OPTIONS.find(
    (option) => option.value === granularity,
  )?.windowDays ?? 30;

export const getPerformanceWindowLabel = (
  granularity: PerformanceGranularity,
): string =>
  PERFORMANCE_GRANULARITY_OPTIONS.find(
    (option) => option.value === granularity,
  )?.windowLabel ?? "30 days";
