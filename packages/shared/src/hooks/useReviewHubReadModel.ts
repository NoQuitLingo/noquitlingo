import { useCallback, useEffect, useRef, useState } from "react";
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
  sentenceReviewPreviewResource,
  readingReviewPreviewResource,
  podcastReviewPreviewResource,
  projectReviewSyncStatus,
  REVIEW_PREVIEW_PATHS,
  type ReviewSyncStatus,
} from "../clientCache/resources/reviewPreview";
import { resolveReviewPreviewLaunch } from "../utils/resolveReviewPreviewLaunch";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";
import { useClientReadQuery } from "./useClientReadQuery";

/** Three display-only previews plus independently live upload inventory.
 * Cold start has four bounded reads, never a Promise.all barrier before display. */
export function useReviewHubReadModel({
  cache,
  request,
  locale,
  queryClient,
  enabled = true,
  podcastEnabled = true,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  queryClient?: QueryClient;
  enabled?: boolean;
  podcastEnabled?: boolean;
}) {
  const client = useQueryClient(queryClient);
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const ownerKey = JSON.stringify([scope, epoch]);
  const sentence = useClientReadQuery({
    cache,
    queryClient: client,
    enabled,
    resource: sentenceReviewPreviewResource(request, locale),
    queryKey: ["review-hub", "sentence"],
  });
  const reading = useClientReadQuery({
    cache,
    queryClient: client,
    enabled,
    resource: readingReviewPreviewResource(request, locale),
    queryKey: ["review-hub", "reading"],
  });
  const podcast = useClientReadQuery({
    cache,
    queryClient: client,
    enabled: enabled && podcastEnabled,
    resource: podcastReviewPreviewResource(request, locale),
    queryKey: ["review-hub", "podcast"],
  });
  const deniedRef = useRef<string | null>(null);
  const [deniedOwner, setDeniedOwner] = useState<string | null>(null);
  const live = useQuery<ReviewSyncStatus>(
    {
      queryKey: ["review-hub-live-sync", scope, epoch],
      meta: clientReadQueryMeta(scope, "review-preview"),
      enabled: Boolean(
        enabled && podcastEnabled && scope && deniedOwner !== ownerKey,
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
      } else if (deniedRef.current !== ownerKey && enabled && podcastEnabled) {
        if (change.mode === "refresh") {
          void client.cancelQueries(filters, { revert: false });
          void client.invalidateQueries(filters);
        } else void client.resetQueries(filters);
      }
    });
  }, [cache, client, scope, epoch, ownerKey, enabled, podcastEnabled]);
  const previousSync = useRef<{ scope: string | null; key: string } | null>(
    null,
  );
  const refreshPodcast = podcast.refetch;
  useEffect(() => {
    if (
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
      void refreshPodcast({ cancelRefetch: false });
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
    refreshPodcast,
  ]);
  const refreshSentence = sentence.refetch,
    refreshReading = reading.refetch,
    refreshLive = live.refetch;
  const retry = useCallback(() => {
    deniedRef.current = null;
    setDeniedOwner(null);
    return Promise.all([
      refreshSentence({ cancelRefetch: false }),
      refreshReading({ cancelRefetch: false }),
      ...(podcastEnabled
        ? [
            refreshPodcast({ cancelRefetch: false }),
            refreshLive({ cancelRefetch: false }),
          ]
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
  const hasData = Boolean(
    sentence.data || reading.data || (podcastEnabled && podcast.data),
  );
  const error =
    sentence.error ||
    reading.error ||
    (podcastEnabled && (podcast.error || live.error)) ||
    null;
  return {
    data: {
      scope,
      sentence: sentence.data,
      reading: reading.data,
      podcast: podcastEnabled ? podcast.data : undefined,
      sync,
      hasData,
      error,
      complete: Boolean(
        sentence.data &&
        reading.data &&
        (!podcastEnabled || (podcast.data && sync)),
      ),
      loading:
        !hasData &&
        (sentence.isLoading ||
          reading.isLoading ||
          (podcastEnabled && podcast.isLoading)),
      refreshing:
        sentence.isFetching ||
        reading.isFetching ||
        (podcastEnabled && (podcast.isFetching || live.isFetching)),
      savedPreview: [
        sentence,
        reading,
        ...(podcastEnabled ? [podcast] : []),
      ].some(
        (query) =>
          query.cacheResult?.source === "disk" ||
          query.cacheResult?.refreshFailed,
      ),
    },
    actions: { retry, resolveLaunch },
  };
}
