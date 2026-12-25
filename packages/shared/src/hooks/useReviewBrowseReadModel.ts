import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  getLocalPodcastClipAccess,
  reviewWorkspacePath,
  subscribeApiMutations,
  type ReviewWorkspaceTask,
  type ReviewWorkspaceScope,
  type ReviewWorkspaceView,
} from "@noquitlingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  loadedReviewRows,
  reviewWorkspaceResource,
} from "../localData/features/reviewWorkspace";
import { useLocalResourceModel } from "./useLocalSnapshotModel";
import { useCacheAdmission } from "./useCacheAdmission";
import { getLocalDataRuntime, readLocalResource } from "../localData/runtime";
import { LocalDataError } from "../localData/contracts";

/** Podcast IDs stay numeric. A Reading target UUID must never be coerced into
 * a clip selection, including at shared cross-category navigation boundaries. */
export function getPodcastReviewClipId(
  task: ReviewWorkspaceTask | null | undefined,
): number | null {
  const id = task?.item_id;
  return task?.kind === "podcast_clip" &&
    typeof id === "number" &&
    Number.isSafeInteger(id) &&
    id > 0
    ? id
    : null;
}

/** Resolve against all matching tasks, independently of the visible browse page. */
export async function resolveReviewWorkspaceTask(
  cache: ClientReadCache,
  scope: ReviewWorkspaceScope,
  options: {
    request?: NavigationRequest;
    excludeUnits?: ReadonlySet<string>;
    excludeTasks?: ReadonlySet<string>;
    refresh?: boolean;
  } = {},
): Promise<ReviewWorkspaceTask | null> {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new LocalDataError("missing");
  const clips =
    scope.category === "podcast" ? getLocalPodcastClipAccess() : undefined;
  const pending = new Set<number>();
  if (clips) {
    for (const queue of ["due", "new"] as const) {
      const session = await clips.resume(queue);
      for (const item of session?.items ?? [])
        if (item.status === "pending") pending.add(item.clip.id);
    }
  }
  let first: ReviewWorkspaceTask | undefined;
  for (let size = 100; ; size += 100) {
    const resource = reviewWorkspaceResource(
      options.request,
      "tasks",
      scope,
      size,
      100,
    );
    if (runtime.canSynchronize())
      await runtime.synchronize(resource, options.refresh);
    const page = await readLocalResource(runtime, resource, {
      localOnly: true,
    });
    const eligible = page.items.filter(
      (item) =>
        item.eligible &&
        (scope.category === "podcast"
          ? getPodcastReviewClipId(item) !== null
          : item.kind === "reading_target") &&
        !options.excludeUnits?.has(item.unit_id) &&
        !options.excludeTasks?.has(item.key),
    );
    first ??= eligible[0];
    const retained = eligible.find((item) => {
      const id = getPodcastReviewClipId(item);
      return id !== null && pending.has(id);
    });
    if (retained) return retained;
    if (first && !pending.size) return first;
    if (!page.hasMore) return first ?? null;
    if (page.items.length < size) throw new LocalDataError("missing");
  }
}

/** Restore the two category landing pages from committed local data only. */
export function useReviewBrowseWarmup({
  cache,
  queryClient,
  browseView = "units",
  readingBrowseView = browseView,
}: {
  cache: ClientReadCache;
  queryClient?: QueryClient;
  browseView?: "units" | "books";
  readingBrowseView?: "units" | "books";
}) {
  const options = { cache, queryClient, active: "warmup" as const };
  const readingSources = useReviewBrowseReadModel({
    ...options,
    view: "sources",
    scope: { category: "reading" },
  });
  useReviewBrowseReadModel({
    ...options,
    view: readingBrowseView,
    scope: { category: "reading" },
  });
  useReviewBrowseReadModel({
    ...options,
    view: "sources",
    scope: { category: "podcast" },
  });
  useReviewBrowseReadModel({
    ...options,
    view: browseView,
    scope: { category: "podcast" },
  });
  return readingSources.data.value;
}

/** Shared state only. Router, list virtualization, focus and gestures are platform-owned. */
export function useReviewBrowseReadModel<V extends ReviewWorkspaceView>({
  cache,
  request,
  queryClient,
  view,
  scope,
  enabled = true,
  active: mode = true,
  pageSize = view === "sources"
    ? 8
    : view === "units" || view === "books"
      ? 6
      : 40,
}: {
  cache: ClientReadCache;
  request?: NavigationRequest;
  queryClient?: QueryClient;
  view: V;
  scope: ReviewWorkspaceScope;
  enabled?: boolean;
  active?: boolean | "warmup";
  pageSize?: number;
}) {
  const active = mode === true;
  const owner = useId();
  const admission = useCacheAdmission(cache);
  const scopeKey = reviewWorkspacePath(view, scope, null, pageSize);
  const identity = JSON.stringify([scopeKey, admission.scope, admission.epoch]);
  const [window, setWindow] = useState({ identity, size: pageSize });
  const windowSize = window.identity === identity ? window.size : pageSize;
  const resource = useMemo(
    () => reviewWorkspaceResource(request, view, scope, windowSize, pageSize),
    // scopeKey includes all meaningful request values in the resource identity.
    [request, view, scopeKey, windowSize, pageSize],
  );
  const model = useLocalResourceModel(cache, resource, enabled, queryClient, {
    synchronize: active,
    viewOwner: mode === "warmup" ? undefined : owner,
    // Keep admitted rows while a larger window is read. Semantic selections
    // get a different resource ID; account/epoch fences remain in the hook.
    continuityKey: resource.id,
  });
  const [clipRefresh, setClipRefresh] = useState<string | null>(null);
  const { revalidate } = model.actions;
  useEffect(() => {
    if (!enabled || !active || scope.category !== "podcast" || !admission.scope)
      return;
    const runtime = getLocalDataRuntime(cache);
    if (!runtime) return;
    let disposed = false;
    let latestUpload = 0;
    const unsubscribe = subscribeApiMutations((event) => {
      if (
        event.scope !== admission.scope ||
        cache.getAdmission() !== admission ||
        event.method !== "PUT" ||
        !/^\/api\/podcast-review\/clips\/\d+\/asset$/.test(event.path)
      )
        return;
      const upload = ++latestUpload;
      setClipRefresh(identity);
      // The asset acknowledgement follows durable capture and Clip creation.
      // Refresh the visible scope after the other mutation subscribers mark it due.
      void Promise.resolve()
        .then(async () => {
          if (
            disposed ||
            cache.getAdmission() !== admission ||
            upload !== latestUpload
          )
            return;
          runtime.requestResourceRefresh(resource);
          await revalidate();
        })
        .catch(() => undefined)
        .finally(() => {
          if (!disposed && upload === latestUpload) setClipRefresh(null);
        });
    });
    return () => {
      disposed = true;
      unsubscribe();
      setClipRefresh(null);
    };
  }, [
    active,
    admission,
    cache,
    enabled,
    identity,
    resource,
    revalidate,
    scope.category,
  ]);
  const page = model.data.value;
  const pagePending = Boolean(
    page?.hasMore && loadedReviewRows(page) < windowSize,
  );
  const missingCountProof =
    page?.eligibleCountReady === false ? page.countSignature : undefined;
  useEffect(() => {
    if (enabled && active && missingCountProof !== undefined)
      void model.actions.revalidate().catch(() => undefined);
  }, [enabled, active, missingCountProof, model.actions.revalidate]);
  const loadMore = useCallback(() => {
    if (
      !active ||
      !page?.hasMore ||
      model.data.isRefreshing ||
      loadedReviewRows(page) < windowSize
    )
      return;
    setWindow((previous) =>
      previous.identity === identity && previous.size > windowSize
        ? previous
        : { identity, size: windowSize + pageSize },
    );
  }, [active, page, model.data.isRefreshing, windowSize, pageSize, identity]);
  const reset = useCallback(
    () => setWindow({ identity, size: pageSize }),
    [identity, pageSize],
  );
  return {
    data: {
      ...model.data,
      items: page?.items ?? [],
      isRefreshingClip: active && clipRefresh === identity,
      totalCount: page?.total_count,
      entryCount: page?.entry_count,
      eligibleTaskCount:
        page?.eligibleCountReady === false
          ? undefined
          : page?.eligible_task_count,
      eligibleCountReady: page?.eligibleCountReady !== false,
      initials: page?.initials ?? {},
      hasMore: page?.hasMore ?? false,
      // A remote refresh can finish before the expanded local read is visible.
      isLoadingMore:
        active &&
        windowSize > pageSize &&
        pagePending &&
        !model.data.isDeferred &&
        !model.data.error,
      paginationError: pagePending ? model.data.error : undefined,
      version: page?.version,
    },
    actions: { ...model.actions, loadMore, reset },
  };
}
