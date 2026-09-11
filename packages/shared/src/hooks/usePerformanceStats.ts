import { useCallback } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  performanceTotalsResource,
  performanceProfileResource,
  statisticsDetailResource,
} from "../clientCache/resources/statistics";
import type { PerformanceGranularity } from "../utils/performanceGranularity";
import type { getStatisticsCalendar } from "./useStatisticsCalendar";
import { useClientReadQuery } from "./useClientReadQuery";
export type {
  PerformanceData,
  ProfileData,
  StatisticsDetail,
} from "../clientCache/resources/statistics";

export interface PerformanceReadRuntime {
  cache: ClientReadCache;
  request: NavigationRequest;
  calendar: ReturnType<typeof getStatisticsCalendar>;
  locale: string;
  queryClient?: QueryClient;
}

export function usePerformanceStats(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
) {
  const query = useClientReadQuery({
    ...runtime,
    resource: performanceTotalsResource(runtime.request, {
      days,
      granularity,
      dateKey: runtime.calendar.utcDateKey,
    }),
    queryKey: ["performance", "totals"],
    retainDataOnInvalidate: true,
  });
  const profileQuery = useClientReadQuery({
    ...runtime,
    resource: performanceProfileResource(runtime.request),
    queryKey: ["performance", "profile"],
    retainDataOnInvalidate: true,
  });
  const refetchStats = query.refetch;
  const refetchProfile = profileQuery.refetch;
  const refetch = useCallback(
    () =>
      Promise.all([
        refetchStats({ cancelRefetch: false }),
        refetchProfile({ cancelRefetch: false }),
      ]),
    [refetchProfile, refetchStats],
  );
  return {
    stats: query.data,
    profile: profileQuery.data ?? null,
    // Restored totals are useful before the independent optional profile arrives.
    isLoading: !query.data && query.isLoading,
    isRefreshing: query.isFetching || profileQuery.isFetching,
    error: query.error,
    profileError: profileQuery.error,
    showingSavedData: Boolean(
      (query.data && query.error) || (profileQuery.data && profileQuery.error),
    ),
    refetch,
  };
}

export function useStudyTimeDetail(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
) {
  return useClientReadQuery({
    ...runtime,
    resource: statisticsDetailResource(runtime.request, {
      days,
      granularity,
      timezone: runtime.calendar.timezone,
      dateKey: runtime.calendar.dateKey,
      locale: runtime.locale,
    }),
    queryKey: ["performance", "study-time"],
    retainDataOnInvalidate: true,
  });
}

// Utils
export const formatDuration = (minutes: number) => {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
};

export const formatWordCount = (count: number) => {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  return `${Math.round(count / 1000)}k`;
};
