import { useCallback, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { performanceProfileResource } from "../clientCache/resources/statistics";
import { statisticsLocalResource } from "../localData/features/statistics";
import type { PerformanceGranularity } from "../utils/performanceGranularity";
import type { getStatisticsCalendar } from "./useStatisticsCalendar";
import { useLocalResourceModel, useLocalSnapshotQuery } from "./useLocalSnapshotModel";
export type { PerformanceData, ProfileData, StatisticsDetail } from "../clientCache/resources/statistics";

export interface PerformanceReadRuntime {
  cache: ClientReadCache;
  request: NavigationRequest;
  calendar: ReturnType<typeof getStatisticsCalendar>;
  locale: string;
  queryClient?: QueryClient;
}
function useStatistics(days: number, granularity: PerformanceGranularity, runtime: PerformanceReadRuntime) {
  const { timezone, dateKey } = runtime.calendar;
  const resource = useMemo(() => statisticsLocalResource({ timezone, dateKey, days, granularity }), [timezone, dateKey, days, granularity]);
  return useLocalResourceModel(runtime.cache, resource, true, runtime.queryClient);
}
export function usePerformanceStats(days: number, granularity: PerformanceGranularity, runtime: PerformanceReadRuntime) {
  const model = useStatistics(days, granularity, runtime);
  const profileQuery = useLocalSnapshotQuery({
    feature: "statistics", ...runtime, resource: performanceProfileResource(runtime.request),
  });
  const refetchStats = model.actions.refresh, refetchProfile = profileQuery.refetch;
  const refetch = useCallback(() => Promise.all([refetchStats(), refetchProfile()]), [refetchProfile, refetchStats]);
  return {
    stats: model.data.value?.totals, profile: profileQuery.data ?? null,
    asOf: model.data.value?.asOf, coverage: model.data.coverage,
    isLoading: model.data.isLoading,
    isRefreshing: model.data.isRefreshing || profileQuery.isFetching,
    error: model.data.error, profileError: profileQuery.error,
    showingSavedData: Boolean((model.data.value && (model.data.error || model.data.coverage !== "complete")) || (profileQuery.data && profileQuery.error)),
    refetch,
  };
}
export function useStudyTimeDetail(days: number, granularity: PerformanceGranularity, runtime: PerformanceReadRuntime) {
  const model = useStatistics(days, granularity, runtime);
  const refetch = useCallback(async (_options?: unknown) => {
    const result = await model.actions.refresh();
    return { data: result.data?.data?.detail };
  }, [model.actions.refresh]);
  return { data: model.data.value?.detail, asOf: model.data.value?.asOf, coverage: model.data.coverage,
    error: model.data.error, isError: !!model.data.error, isLoading: model.data.isLoading,
    isFetching: model.data.isRefreshing, isPaused: false, refetch, revalidate: refetch };
}

export const formatDuration = (minutes: number) => {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
};
export const formatWordCount = (count: number) => {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  return `${Math.round(count / 1000)}k`;
};
