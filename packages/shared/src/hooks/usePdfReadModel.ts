import { useCallback, useEffect, useRef } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import { fetchConditionalCacheJson } from "../clientCache/conditionalJson";
import { pdfManifestResource } from "../clientCache/resources/pdfManifest";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { useClientReadQuery } from "./useClientReadQuery";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";

/** Directory first. Resume is a live, exact-revision read, never a persisted
 * part of the manifest. Consumers must not save a preview's default page while
 * resume is unavailable, or reapply the resume cursor after user navigation. */
export function usePdfReadModel({
  cache,
  request,
  sourceId,
  locale,
  queryClient,
  enabled = true,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  sourceId: string;
  locale: string;
  queryClient?: QueryClient;
  enabled?: boolean;
}) {
  const client = useQueryClient(queryClient);
  const manifest = useClientReadQuery({
    cache,
    queryClient: client,
    resource: pdfManifestResource(request, sourceId, locale),
    queryKey: ["pdf-manifest"],
    enabled: enabled && Boolean(sourceId),
  });
  const scope = cache.getScope();
  const revision = manifest.data?.metadata.document_revision;
  const pageCount = manifest.data?.metadata.page_count;
  const progressKey = ["pdf-live-resume", scope, sourceId, revision];
  const progress = useQuery<{ pageIndex: number }>(
    {
      queryKey: progressKey,
      meta: clientReadQueryMeta(scope, "visual-content"),
      enabled: Boolean(enabled && scope && revision),
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      queryFn: async ({ signal }) => {
        try {
          const result = await fetchConditionalCacheJson({
            signal,
            validators: {},
            request: (init) =>
              request(
                `/api/content/progress?${new URLSearchParams({ source_type: "pdf", source_id: sourceId, document_revision: revision! })}`,
                init,
              ),
            project: (input) => {
              const value = input as {
                source_id?: unknown;
                source_type?: unknown;
                document_revision?: unknown;
                anchor?: { kind?: unknown; index?: unknown } | null;
              } | null;
              if (
                !value ||
                value.source_id !== sourceId ||
                value.source_type !== "pdf" ||
                value.document_revision !== revision
              )
                throw new CacheReadError("invalid-response");
              const anchor = value.anchor;
              const index = anchor == null ? 0 : anchor.index;
              if (
                (anchor != null && anchor.kind !== "page") ||
                typeof index !== "number" ||
                !Number.isSafeInteger(index) ||
                index < 0 ||
                index >= (pageCount ?? 0)
              )
                throw new CacheReadError("invalid-response");
              return { pageIndex: index };
            },
          });
          if (result.status !== "modified")
            throw new CacheReadError("invalid-response");
          return result.data;
        } catch (error) {
          if (
            scope &&
            error instanceof CacheReadError &&
            ["unauthorized", "forbidden", "not-found"].includes(error.code)
          )
            await cache.invalidateScope(
              scope,
              ["visual-content"],
              error.code as "unauthorized" | "forbidden" | "not-found",
            );
          throw error;
        }
      },
    },
    client,
  );
  const keyRef = useRef(progressKey);
  keyRef.current = progressKey;
  useEffect(
    () =>
      cache.subscribe((change) => {
        if (
          !scope ||
          change.kind === "scope" ||
          change.scope !== scope ||
          (change.domains && !change.domains.includes("visual-content"))
        )
          return;
        void client.cancelQueries(
          { queryKey: keyRef.current, exact: true },
          { revert: false },
        );
        // A new manifest observation will establish the next live-resume identity.
        client.removeQueries({ queryKey: keyRef.current, exact: true });
      }),
    [cache, client, scope],
  );
  const refreshManifest = manifest.refetch;
  const refreshProgress = progress.refetch;
  const retry = useCallback(
    () =>
      Promise.all([
        refreshManifest({ cancelRefetch: false }),
        ...(revision ? [refreshProgress({ cancelRefetch: false })] : []),
      ]),
    [refreshManifest, refreshProgress, revision],
  );
  const denyAccess = useCallback(
    async (reason: "unauthorized" | "forbidden" | "not-found") => {
      if (scope) await cache.invalidateScope(scope, ["visual-content"], reason);
    },
    [cache, scope],
  );
  return {
    data: {
      scope,
      manifest: manifest.data,
      resume:
        manifest.data && progress.isFetchedAfterMount && !progress.error
          ? progress.data
          : undefined,
      error: manifest.error,
      progressError: progress.error,
      loading: manifest.isLoading,
      refreshing: manifest.isFetching,
      savedPreview:
        manifest.cacheResult?.source === "disk" ||
        Boolean(manifest.cacheResult?.refreshFailed),
      identity: JSON.stringify([scope, sourceId, revision]),
    },
    actions: { retry, denyAccess },
  };
}
