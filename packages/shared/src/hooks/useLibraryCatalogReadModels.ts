import { useCallback, useEffect, useMemo } from "react";
import {
  authService,
  subscribeContentUploadBatchCompletions,
} from "@lumoralingo/api";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  audiobookLibraryResource,
  comicLibraryResource,
  comicLibraryStateResource,
} from "../clientCache/resources/libraryCatalog";
import { useClientReadQuery } from "./useClientReadQuery";
import { useCacheAdmission } from "./useCacheAdmission";

/** Upload queues suppress per-file invalidations. Refresh only this mounted
 * shelf's authoritative core after its own account's batch actually settles. */
export function useContentUploadShelfRefresh(
  cache: ClientReadCache,
  refresh: () => Promise<unknown>,
) {
  const admission = useCacheAdmission(cache);
  useEffect(() => {
    const ownerScope = authService.getSessionScope();
    const isCurrent = authService.captureRuntimeGuard();
    return subscribeContentUploadBatchCompletions((event) => {
      if (
        !ownerScope ||
        event.scope !== ownerScope ||
        !isCurrent() ||
        cache.getAdmission() !== admission
      )
        return;
      // A refresh failure cannot turn a successful upload into a failed upload.
      void refresh().catch(() => undefined);
    });
  }, [admission, cache, refresh]);
}

interface Options {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  queryClient?: QueryClient;
}
export function useAudiobookLibraryReadModel(options: Options) {
  const core = useClientReadQuery({
    ...options,
    resource: audiobookLibraryResource(options.request, options.locale),
    queryKey: ["audiobook-library", "core"],
  });
  useContentUploadShelfRefresh(options.cache, core.refetch);
  return {
    data: {
      books: core.data?.items ?? [],
      hasContent: Boolean(core.data),
      isLoading: core.isLoading,
      isRefreshing: core.isFetching,
      failure: core.error,
    },
    actions: { refresh: core.refetch },
  };
}

export function useComicLibraryReadModel(options: Options) {
  const core = useClientReadQuery({
    ...options,
    resource: comicLibraryResource(options.request, options.locale),
    queryKey: ["comic-library", "core"],
  });
  const state = useClientReadQuery({
    ...options,
    resource: comicLibraryStateResource(options.request, options.locale),
    queryKey: ["comic-library", "state"],
  });
  const items = useMemo(() => {
    const states = new Map(
      state.data?.items.map((row) => [row.source_id, row]),
    );
    return (core.data?.items ?? []).map((item) => ({
      ...item,
      progress: states.get(item.source_id)?.progress ?? null,
      // Unknown preview must not be advertised as "new" or "start". Opening
      // remains safe: the reader independently resolves current revision/resume.
      progressKnown: states.has(item.source_id),
    }));
  }, [core.data, state.data]);
  const refresh = useCallback(
    () => Promise.all([core.refetch(), state.refetch()]),
    [core.refetch, state.refetch],
  );
  useContentUploadShelfRefresh(options.cache, refresh);
  return {
    data: {
      items,
      hasContent: Boolean(core.data),
      isLoading: core.isLoading,
      isRefreshing: core.isFetching || state.isFetching,
      failure: core.error ?? state.error,
      hasState: Boolean(state.data),
    },
    actions: { refresh },
  };
}
