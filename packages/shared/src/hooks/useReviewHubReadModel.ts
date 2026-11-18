import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { fetchConditionalCacheJson } from "../clientCache/conditionalJson";
import { CacheReadError } from "../clientCache/errors";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  projectReviewSyncStatus,
  REVIEW_PREVIEW_PATHS,
  type ReviewSyncStatus,
} from "../clientCache/resources/reviewPreview";
import { resolveReviewPreviewLaunch } from "../utils/resolveReviewPreviewLaunch";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";
import { useLocalResourceModel } from "./useLocalSnapshotModel";
import { useLocalDataResource } from "./useLocalDataResource";
import { getLocalDataRuntime } from "../localData/runtime";
import { LocalDataError } from "../localData/contracts";
import {
  sentenceReviewHubResource,
  readingReviewHubResource,
  podcastReviewHubResource,
} from "../localData/features/reviewHub";

function admittedProjection<T>(data: {
  value: T | undefined;
  error: Error | null;
}) {
  return data.error instanceof LocalDataError &&
    ["restricted", "conflict", "retired"].includes(data.error.code)
    ? undefined
    : data.value;
}

interface ReviewHubRuntime {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  queryClient?: QueryClient;
}
function useReviewHubResources(request: NavigationRequest, locale: string) {
  return useMemo(
    () => ({
      sentence: sentenceReviewHubResource(request, locale),
      reading: readingReviewHubResource(request, locale),
      podcast: podcastReviewHubResource(request, locale),
    }),
    [request, locale],
  );
}

/** Observe saved display projections only. No inventory HTTP, material
 * preparation or launch authority is acquired before visiting Review. */
export function useReviewHubWarmup({
  cache,
  request,
  locale,
  queryClient,
}: ReviewHubRuntime) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const resources = useReviewHubResources(request, locale);
  const options = { runtime, queryClient, synchronize: false };
  useLocalDataResource({ ...options, resource: resources.sentence });
  useLocalDataResource({ ...options, resource: resources.reading });
  useLocalDataResource({ ...options, resource: resources.podcast });
}

/** Three display-only previews plus independently live upload inventory.
 * Cold start has four bounded reads, never a Promise.all barrier before display. */
export function useReviewHubReadModel({
  cache,
  request,
  locale,
  queryClient,
  enabled = true,
  active = true,
  podcastEnabled = true,
}: ReviewHubRuntime & {
  enabled?: boolean;
  /** Pause automatic remote work without withdrawing retained local previews. */
  active?: boolean;
  podcastEnabled?: boolean;
}) {
  const client = useQueryClient(queryClient);
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const ownerKey = JSON.stringify([scope, epoch]);
  const resources = useReviewHubResources(request, locale);
  const sentence = useLocalResourceModel(
    cache,
    resources.sentence,
    enabled,
    client,
    { synchronize: active },
  );
  const reading = useLocalResourceModel(
    cache,
    resources.reading,
    enabled,
    client,
    { synchronize: active },
  );
  const podcast = useLocalResourceModel(
    cache,
    resources.podcast,
    enabled && podcastEnabled,
    client,
    { synchronize: active },
  );
  const deniedRef = useRef<string | null>(null);
  const [deniedOwner, setDeniedOwner] = useState<string | null>(null);
  const live = useQuery<ReviewSyncStatus>(
    {
      queryKey: ["review-hub-live-sync", scope, epoch],
      meta: clientReadQueryMeta(scope, "review-preview"),
      enabled: Boolean(
        enabled &&
        active &&
        podcastEnabled &&
        scope &&
        deniedOwner !== ownerKey,
      ),
      retry: false,
      staleTime: 0,
      gcTime: 0,
      refetchInterval: (query) =>
        !query.state.error && (query.state.data?.pendingSyncCount ?? 0) > 0
          ? 4_000
          : false,
      queryFn: async ({ signal }) => {
        try {
          const result = await fetchConditionalCacheJson({
            signal,
            validators: {},
            request: (init) => request(REVIEW_PREVIEW_PATHS.podcast, init),
            project: projectReviewSyncStatus,
          });
          if (result.status !== "modified")
            throw new CacheReadError("invalid-response");
          return result.data;
        } catch (error) {
          if (
            scope &&
            error instanceof CacheReadError &&
            (error.code === "unauthorized" ||
              error.code === "forbidden" ||
              error.code === "not-found")
          )
            await cache.invalidateScope(scope, ["review-preview"], error.code);
          throw error;
        }
      },
    },
    client,
  );
  useEffect(() => {
    deniedRef.current = null;
    setDeniedOwner(null);
    previousSync.current = null;
  }, [admission]);
  useEffect(() => {
    return cache.subscribe((change) => {
      if (
        !scope ||
        change.scope !== scope ||
        change.kind === "scope" ||
        (change.domains && !change.domains.includes("review-preview"))
      )
        return;
      const filters = {
        queryKey: ["review-hub-live-sync", scope, epoch],
        exact: true,
      };
      if (change.kind === "denied") {
        deniedRef.current = ownerKey;
        setDeniedOwner(ownerKey);
        void client.cancelQueries(filters, { revert: false });
      } else if (
        deniedRef.current !== ownerKey &&
        enabled &&
        active &&
        podcastEnabled
      ) {
        if (change.mode === "refresh") {
          void client.cancelQueries(filters, { revert: false });
          void client.invalidateQueries(filters);
        } else void client.resetQueries(filters);
      }
    });
  }, [cache, client, scope, epoch, ownerKey, enabled, active, podcastEnabled]);
  const previousSync = useRef<{ scope: string | null; key: string } | null>(
    null,
  );
  const refreshPodcast = podcast.actions.refresh;
  const revalidatePodcast = podcast.actions.revalidate;
  useEffect(() => {
    if (
      !enabled ||
      !active ||
      !podcastEnabled ||
      !scope ||
      cache.getAdmission() !== admission ||
      !live.data ||
      live.error ||
      !live.isFetchedAfterMount ||
      deniedOwner === ownerKey
    )
      return;
    const key = JSON.stringify(live.data);
    if (
      previousSync.current?.scope === scope &&
      previousSync.current.key !== key
    )
      void revalidatePodcast();
    previousSync.current = { scope, key };
  }, [
    cache,
    scope,
    live.data,
    live.error,
    live.isFetchedAfterMount,
    deniedOwner,
    ownerKey,
    admission,
    revalidatePodcast,
    enabled,
    active,
    podcastEnabled,
  ]);
  const refreshSentence = sentence.actions.refresh,
    refreshReading = reading.actions.refresh,
    refreshLive = live.refetch;
  const retry = useCallback(() => {
    deniedRef.current = null;
    setDeniedOwner(null);
    return Promise.all([
      refreshSentence(),
      refreshReading(),
      ...(podcastEnabled
        ? [refreshPodcast(), refreshLive({ cancelRefetch: false })]
        : []),
    ]);
  }, [
    refreshSentence,
    refreshReading,
    refreshPodcast,
    refreshLive,
    podcastEnabled,
  ]);
  const resolveLaunch = useCallback(
    (mode: "reading" | "podcast", signal?: AbortSignal) =>
      resolveReviewPreviewLaunch({ cache, request, locale, mode, signal }),
    [cache, request, locale],
  );
  const sync =
    podcastEnabled &&
    scope &&
    deniedOwner !== ownerKey &&
    live.isFetchedAfterMount &&
    !live.error
      ? live.data
      : undefined;
  const sentenceValue = admittedProjection(sentence.data);
  const readingValue = admittedProjection(reading.data);
  const podcastValue = admittedProjection(podcast.data);
  const hasData = Boolean(
    sentenceValue || readingValue || (podcastEnabled && podcastValue),
  );
  // Live inventory is independent of saved preview restoration. A fast network
  // failure cannot declare the selected mode unavailable before its local read.
  // Authoritative denials and genuine local read failures remain observable.
  const liveDenied =
    live.error instanceof CacheReadError &&
    ["unauthorized", "forbidden", "not-found"].includes(live.error.code);
  const errors = {
    sentence: sentence.data.error,
    reading: reading.data.error,
    podcast: podcastEnabled
      ? podcast.data.error ||
        (!podcast.data.isLoading || liveDenied ? live.error : null)
      : null,
  };
  const error = errors.sentence || errors.reading || errors.podcast || null;
  return {
    data: {
      scope,
      sentence: sentenceValue,
      reading: readingValue,
      podcast: podcastEnabled ? podcastValue : undefined,
      sync,
      hasData,
      error,
      errors,
      complete: Boolean(
        sentenceValue &&
        readingValue &&
        (!podcastEnabled || (podcastValue && sync)),
      ),
      loading:
        !hasData &&
        (sentence.data.isLoading ||
          reading.data.isLoading ||
          (podcastEnabled && podcast.data.isLoading)),
      refreshing:
        sentence.data.isRefreshing ||
        reading.data.isRefreshing ||
        (podcastEnabled && (podcast.data.isRefreshing || live.isFetching)),
      // Every displayed value was reread from committed local state and is
      // as-of only, including normalized prepared queue overlays.
      savedPreview: hasData,
    },
    actions: { retry, resolveLaunch },
  };
}
