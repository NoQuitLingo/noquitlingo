import { useCallback, useEffect, useMemo, useRef } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import { fetchConditionalCacheJson } from "../clientCache/conditionalJson";
import type { CacheResource } from "../clientCache/types";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { useClientReadQuery } from "./useClientReadQuery";
import { clientReadQueryMeta } from "./clientReadQueryLifecycle";

interface VisualDocumentDirectory {
  metadata: { document_revision: string; page_count: number };
}

/** Directory first. Resume is a live, exact-revision read, never a persisted
 * part of the manifest. Consumers must not save a preview's default page while
 * resume is unavailable, or reapply the resume cursor after user navigation. */
export function useVisualDocumentReadModel<T extends VisualDocumentDirectory>({
  cache,
  request,
  sourceType,
  resource,
  sourceId,
  queryClient,
  enabled = true,
}: {
  cache: ClientReadCache;
  sourceType: "pdf" | "comic";
  resource: CacheResource<T>;
  request: NavigationRequest;
  sourceId: string;
  queryClient?: QueryClient;
  enabled?: boolean;
}) {
  const client = useQueryClient(queryClient);
  const manifest = useClientReadQuery({
    cache,
    queryClient: client,
    resource,
    queryKey: [`${sourceType}-manifest`],
    enabled: enabled && Boolean(sourceId),
  });
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const revision = manifest.data?.metadata.document_revision;
  const pageCount = manifest.data?.metadata.page_count;
  const progressKey = [
    `${sourceType}-live-resume`,
    scope,
    epoch,
    sourceId,
    revision,
  ];
  const confirmationEpoch = useRef(0);
  const progress = useQuery<{
    pageIndex: number;
    completed: boolean;
    confirmationEpoch: number;
  }>(
    {
      queryKey: progressKey,
      meta: clientReadQueryMeta(scope, "visual-content"),
      enabled: Boolean(enabled && scope && revision),
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
      structuralSharing: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      queryFn: async ({ signal }) => {
        const startedEpoch = confirmationEpoch.current;
        try {
          const result = await fetchConditionalCacheJson({
            signal,
            validators: {},
            request: (init) =>
              request(
                `/api/content/progress?${new URLSearchParams({ source_type: sourceType, source_id: sourceId, document_revision: revision! })}`,
                init,
              ),
            project: (input) => {
              const value = input as {
                source_id?: unknown;
                source_type?: unknown;
                document_revision?: unknown;
                is_completed?: unknown;
                anchor?: { kind?: unknown; index?: unknown } | null;
              } | null;
              if (
                !value ||
                value.source_id !== sourceId ||
                value.source_type !== sourceType ||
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
              return {
                pageIndex: index,
                completed: value.is_completed === true,
              };
            },
          });
          if (result.status !== "modified")
            throw new CacheReadError("invalid-response");
          return { ...result.data, confirmationEpoch: startedEpoch };
        } catch (error) {
          if (
            scope &&
            error instanceof CacheReadError &&
            ["unauthorized", "forbidden", "not-found"].includes(error.code)
          )
            await cache.invalidateScope(
              scope,
              ["visual-content", "ocr-result"],
              error.code as "unauthorized" | "forbidden" | "not-found",
            );
          throw error;
        }
      },
    },
    client,
  );
  const resume = useMemo(
    () =>
      manifest.data &&
      progress.data?.confirmationEpoch === confirmationEpoch.current &&
      progress.isFetchedAfterMount &&
      !progress.error &&
      progress.data
        ? { pageIndex: progress.data.pageIndex }
        : undefined,
    [
      manifest.data,
      progress.data,
      progress.error,
      progress.isFetchedAfterMount,
    ],
  );
  const owner = useMemo(
    () => ({ revoked: false }),
    [admission, sourceId, revision, progress.data],
  );
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const livePermission = useRef(false);
  livePermission.current = Boolean(enabled && resume);
  const canWrite = useCallback(
    () =>
      Boolean(
        resume &&
        livePermission.current &&
        progress.data?.confirmationEpoch === confirmationEpoch.current &&
        !owner.revoked &&
        owner === currentOwner.current &&
        scope &&
        cache.getAdmission() === admission,
      ),
    [admission, cache, owner, resume, scope, progress.data],
  );
  const markRevisionChanged = useCallback(() => {
    owner.revoked = true;
    confirmationEpoch.current += 1;
    void client.cancelQueries(
      {
        queryKey: [
          `${sourceType}-live-resume`,
          scope,
          epoch,
          sourceId,
          revision,
        ],
        exact: true,
      },
      { revert: false },
    );
  }, [client, owner, revision, scope, epoch, sourceId, sourceType]);
  const keyRef = useRef(progressKey);
  keyRef.current = progressKey;
  useEffect(
    () =>
      cache.subscribe((change) => {
        if (change.kind === "scope") {
          currentOwner.current.revoked = true;
          return;
        }
        if (
          !scope ||
          change.scope !== scope ||
          (change.domains && !change.domains.includes("visual-content"))
        )
          return;
        currentOwner.current.revoked = true;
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
      if (scope)
        await cache.invalidateScope(
          scope,
          ["visual-content", "ocr-result"],
          reason,
        );
    },
    [cache, scope],
  );
  return {
    data: {
      scope,
      manifest: manifest.data,
      resume,
      completed: resume ? progress.data?.completed : undefined,
      error: manifest.error,
      progressError: progress.error,
      revisionChanged:
        progress.error instanceof CacheReadError &&
        progress.error.code === "revision-changed",
      loading: manifest.isLoading,
      refreshing: manifest.isFetching,
      savedPreview:
        manifest.cacheResult?.source === "disk" ||
        Boolean(manifest.cacheResult?.refreshFailed),
      identity: JSON.stringify([scope, epoch, sourceId, revision]),
    },
    actions: { retry, denyAccess, canWrite, markRevisionChanged },
  };
}
