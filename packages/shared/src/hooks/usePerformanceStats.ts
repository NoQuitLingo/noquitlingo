import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { performanceProfileResource } from "../clientCache/resources/statistics";
import {
  statisticsLocalResource,
  StatisticsSnapshotExpiredError,
  STATISTICS_FOCUS_REFRESH_MS,
} from "../localData/features/statistics";
import { ApiError } from "@lumoralingo/api";
import { getLocalDataRuntime } from "../localData/runtime";
import { snapshotLocalResource } from "../localData/snapshot";
import { useLocalDataResource } from "./useLocalDataResource";
import { CacheReadError } from "../clientCache/errors";
import { LocalDataError, type LocalResource } from "../localData/contracts";
import { projectedRecord, readRecord } from "../localData/records";
import type { PerformanceGranularity } from "../utils/performanceGranularity";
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
) {
  const { timezone, dateKey } = runtime.calendar;
  const resource = useMemo(() => {
    const owner = statisticsLocalResource({
      timezone,
      dateKey,
      days,
      granularity,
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
  }, [timezone, dateKey, days, granularity]);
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

function statisticsProfileLocalResource(request: NavigationRequest) {
  const source = snapshotLocalResource(
    "statistics",
    performanceProfileResource(request),
  );
  return {
    ...source,
    refreshMs: 0,
    async synchronize(context) {
      const saved = await context.checkpoint(source.id);
      const age = Date.now() - (saved?.synchronizedAt ?? 0);
      if (
        !context.refreshRequested &&
        saved?.coverage === "complete" &&
        age >= 0 &&
        age < STATISTICS_FOCUS_REFRESH_MS &&
        (await source.read(context)).complete
      )
        return;
      await source.synchronize(context);
    },
  } satisfies typeof source;
}

/** Restore the initial screen's exact Query identities from durable records.
 * This has no transport/preparation side effects and no screen rendering. The
 * observers keep activity, publication and denial changes current while idle. */
export function usePerformanceStatsWarmup(runtime: PerformanceReadRuntime) {
  const local = getLocalDataRuntime(runtime.cache);
  if (!local) throw new Error("Local data unavailable");
  const selected = useStatisticsResource(30, "day", runtime);
  const annual = useStatisticsResource(365, "day", runtime);
  const profile = useMemo(
    () => statisticsProfileLocalResource(runtime.request),
    [runtime.request],
  );
  const options = {
    runtime: local,
    queryClient: runtime.queryClient,
    synchronize: false,
  };
  useLocalDataResource({ ...options, resource: selected });
  useLocalDataResource({ ...options, resource: annual });
  useLocalDataResource({ ...options, resource: profile });
}

export function usePerformanceStats(
  days: number,
  granularity: PerformanceGranularity,
  runtime: PerformanceReadRuntime,
) {
  const model = useStatistics(days, granularity, runtime);
  const profileResource = useMemo(
    () => statisticsProfileLocalResource(runtime.request),
    [runtime.request],
  );
  const profile = useLocalResourceModel(
    runtime.cache,
    profileResource,
    true,
    runtime.queryClient,
  );
  const profileQuery = {
    data: profile.data.value,
    error: profile.data.error,
    isLoading: profile.data.isLoading,
    isFetching: profile.data.isRefreshing,
  };
  const refetchStats = model.actions.refresh,
    refetchProfile = profile.actions.refresh,
    revalidateStats = model.actions.revalidate,
    revalidateProfile = profile.actions.revalidate;
  const refreshOwners = useRef({
    refetchStats,
    refetchProfile,
    revalidateStats,
    revalidateProfile,
  });
  useLayoutEffect(() => {
    refreshOwners.current = {
      refetchStats,
      refetchProfile,
      revalidateStats,
      revalidateProfile,
    };
  }, [refetchStats, refetchProfile, revalidateStats, revalidateProfile]);
  // Focus subscriptions remain stable across window changes, while actions
  // call only the latest committed window (never values from a suspended render).
  const refetch = useCallback(
    () =>
      Promise.all([
        refreshOwners.current.refetchStats(),
        refreshOwners.current.refetchProfile(),
      ]),
    [],
  );
  const revalidate = useCallback(
    () =>
      Promise.all([
        refreshOwners.current.revalidateStats(),
        refreshOwners.current.revalidateProfile(),
      ]),
    [],
  );
  return {
    stats: model.data.value?.totals,
    profile: profileQuery.data ?? null,
    asOf: model.data.value?.asOf,
    coverage: model.data.coverage,
    isLoading: model.data.isLoading,
    isProfileLoading: profileQuery.isLoading,
    isRefreshing: model.data.isRefreshing || profileQuery.isFetching,
    error: model.data.error,
    profileError: profileQuery.error,
    showingSavedData: Boolean(
      (model.data.value &&
        (model.data.error || model.data.coverage !== "complete")) ||
      (profileQuery.data && profileQuery.error),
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
