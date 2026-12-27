import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  statisticsLocalResource,
  StatisticsSnapshotExpiredError,
} from "../localData/features/statistics";
import { ApiError } from "@noquitlingo/api";
import { getLocalDataRuntime } from "../localData/runtime";
import { useLocalDataResource } from "./useLocalDataResource";
import { CacheReadError } from "../clientCache/errors";
import { LocalDataError, type LocalResource } from "../localData/contracts";
import { projectedRecord, readRecord } from "../localData/records";
import {
  getPerformanceWindowDays,
  type PerformanceGranularity,
} from "../utils/performanceGranularity";
import type { getStatisticsCalendar } from "./useStatisticsCalendar";
import { useLocalResourceModel } from "./useLocalSnapshotModel";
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
function useStatisticsResource(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
  continuePreparation?: () => boolean,
) {
  const { timezone, dateKey } = runtime.calendar;
  const resource = useMemo(() => {
    const owner = statisticsLocalResource({
      timezone,
      dateKey,
      days,
      granularity,
      continuePreparation,
    });
    const admissionId = `statistics:admission:${timezone}`;
    return {
      ...owner,
      async read(context) {
        if (await readRecord(context, "resource-snapshots", admissionId))
          throw new LocalDataError("restricted");
        return owner.read(context);
      },
      async isSynchronizationComplete(context) {
        const restriction = await readRecord(
          context,
          "resource-snapshots",
          admissionId,
        );
        if (restriction) {
          if (!context.refreshRequested) throw new LocalDataError("restricted");
          return false;
        }
        return owner.isSynchronizationComplete!(context);
      },
      async synchronize(context) {
        const restriction = await readRecord(
          context,
          "resource-snapshots",
          admissionId,
        );
        if (!context.refreshRequested && restriction)
          throw new LocalDataError("restricted");
        try {
          await owner.synchronize(context);
          if (restriction)
            await context.commit({
              origin: "remote",
              removals: [{ collection: "resource-snapshots", id: admissionId }],
            });
        } catch (error) {
          if (
            !(error instanceof StatisticsSnapshotExpiredError) &&
            error instanceof ApiError &&
            [403, 404].includes(error.status)
          ) {
            await context.commit({
              origin: "remote",
              upserts: [
                projectedRecord(
                  "resource-snapshots",
                  admissionId,
                  { restricted: true },
                  { parent: "statistics:admission" },
                ),
              ],
            });
          }
          throw error instanceof CacheReadError ||
            error instanceof LocalDataError
            ? error
            : new CacheReadError("unavailable");
        }
      },
    } satisfies LocalResource<
      NonNullable<Awaited<ReturnType<typeof owner.read>>["data"]>
    >;
  }, [timezone, dateKey, days, granularity, continuePreparation]);
  return resource;
}
function useStatistics(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
) {
  return useLocalResourceModel(
    runtime.cache,
    useStatisticsResource(days, granularity, runtime),
    true,
    runtime.queryClient,
  );
}

/** Observe the screen's own query, with the same publication and admission fences. */
function useWarmStatisticsRange(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
  continuePreparation?: () => boolean,
) {
  const local = getLocalDataRuntime(runtime.cache);
  if (!local) throw new Error("Local data unavailable");
  useLocalDataResource({
    runtime: local,
    resource: useStatisticsResource(
      days,
      granularity,
      runtime,
      continuePreparation,
    ),
    queryClient: runtime.queryClient,
    synchronize: continuePreparation ? "if-missing" : false,
  });
}

export function usePerformanceStatsWarmup(
  runtime: PerformanceReadRuntime,
  { prepareMissingReport = false }: { prepareMissingReport?: boolean } = {},
) {
  // Native commits already in flight must settle. Relinquish only the next
  // page when this warmup loses its opportunity; Stats itself never yields.
  const preparing = useRef(false);
  useLayoutEffect(() => {
    preparing.current = prepareMissingReport;
    return () => {
      preparing.current = false;
    };
  }, [prepareMissingReport]);
  const continuePreparation = useCallback(() => preparing.current, []);
  // Only a successful empty Day read may start first publication.
  useWarmStatisticsRange(
    getPerformanceWindowDays("day"),
    "day",
    runtime,
    prepareMissingReport ? continuePreparation : undefined,
  );
  useWarmStatisticsRange(365, "day", runtime);
}

/** Android pages mount on demand; restore their data ahead of the gesture. */
export function usePerformanceSwipeRangesWarmup(
  runtime: PerformanceReadRuntime,
) {
  useWarmStatisticsRange(getPerformanceWindowDays("week"), "week", runtime);
  useWarmStatisticsRange(getPerformanceWindowDays("month"), "month", runtime);
}

export function usePerformanceStats(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
) {
  const model = useStatistics(days, granularity, runtime);
  const refetchStats = model.actions.refresh,
    revalidateStats = model.actions.revalidate;
  const refreshOwners = useRef({ refetchStats, revalidateStats });
  useLayoutEffect(() => {
    refreshOwners.current = { refetchStats, revalidateStats };
  }, [refetchStats, revalidateStats]);
  // Focus subscriptions remain stable across window changes, while actions
  // call only the latest committed window (never values from a suspended render).
  const refetch = useCallback(
    () => Promise.all([refreshOwners.current.refetchStats()]),
    [],
  );
  const revalidate = useCallback(
    () => Promise.all([refreshOwners.current.revalidateStats()]),
    [],
  );
  return {
    stats: model.data.value?.totals,
    learningSummaries: model.data.value?.learningSummaries,
    activeDays: model.data.value?.activeDays ?? null,
    asOf: model.data.value?.asOf,
    coverage: model.data.coverage,
    isLoading: model.data.isLoading,
    isRefreshing: model.data.isRefreshing,
    error: model.data.error,
    showingSavedData: Boolean(
      model.data.value &&
      (model.data.error || model.data.coverage !== "complete"),
    ),
    refetch,
    revalidate,
  };
}
export function useStudyTimeDetail(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
) {
  const model = useStatistics(days, granularity, runtime);
  const refresh = model.actions.refresh;
  const revalidate = model.actions.revalidate;
  const refreshOwner = useRef({ refresh, revalidate });
  useLayoutEffect(() => {
    refreshOwner.current = { refresh, revalidate };
  }, [refresh, revalidate]);
  const refetch = useCallback(async (_options?: unknown) => {
    const result = await refreshOwner.current.refresh();
    return {
      data: result.data?.data?.detail,
      ...(result.isError ? { isError: true, error: result.error } : {}),
    };
  }, []);
  return {
    data: model.data.value?.detail,
    asOf: model.data.value?.asOf,
    coverage: model.data.coverage,
    error: model.data.error,
    isError: !!model.data.error,
    isLoading: model.data.isLoading,
    isFetching: model.data.isRefreshing,
    isPaused: false,
    refetch,
    revalidate: useCallback(async () => {
      const result = await refreshOwner.current.revalidate();
      return { data: result.data?.data?.detail };
    }, []),
  };
}

export const formatDuration = (minutes: number) => {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const h = Math.floor(minutes / 60),
    m = Math.round(minutes % 60);
  return `${h}h ${m}m`;
};
export const formatWordCount = (count: number) => {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  return `${Math.round(count / 1000)}k`;
};
