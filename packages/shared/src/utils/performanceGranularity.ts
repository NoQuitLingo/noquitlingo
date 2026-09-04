export type PerformanceGranularity = "day" | "week" | "month";

export interface PerformanceGranularityOption {
  value: PerformanceGranularity;
  windowDays: number;
}

/** Locale-neutral reporting options. Presentation labels belong at the UI boundary. */
export const PERFORMANCE_GRANULARITY_OPTIONS: PerformanceGranularityOption[] = [
  { value: "day", windowDays: 30 },
  { value: "week", windowDays: 84 },
  { value: "month", windowDays: 365 },
];

export const getPerformanceWindowDays = (
  granularity: PerformanceGranularity,
): number =>
  PERFORMANCE_GRANULARITY_OPTIONS.find((option) => option.value === granularity)
    ?.windowDays ?? 30;
